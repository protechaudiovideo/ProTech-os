/**
 * Ported from the Replit app's server/dtools-import.integration.test.ts (node:test → vitest).
 * Real-Postgres coverage for the automatic D-Tools importer (ProTech OS job `projects-dtools-import`) on
 * the real `projects` schema of the test database. The D-Tools HTTP API is fixture-backed: globalThis.fetch
 * is replaced for the whole file, so nothing reaches D-Tools or any other host. The database,
 * transactions, unique constraint, baseline and retry behaviour are real.
 *
 * Dropped from the original, and why:
 *  - The opt-in flag (DTOOLS_IMPORT_TEST_DATABASE_URL / RUN_DTOOLS_IMPORT_DB_TESTS) and the throwaway
 *    `dtools_test_*` schema with hand-written copies of the tables (createFixtureTables / DROP TABLE):
 *    the suite runs by default on the test database, whose `projects` schema comes from the migrations,
 *    and resetDb() replaces resetFixtures()' TRUNCATE.
 * Every assertion of the original is kept.
 */
import { afterAll, beforeAll, beforeEach, describe, it } from "vitest";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { db, resetDb } from "../helpers";
import { dtoolsImportBaseline, items, projects, productManuals } from "@shared/schema/projects";
import {
  ensureDToolsImportSchema,
  runDToolsImport,
  DTOOLS_IMPORT_SETTINGS_ID,
  DTOOLS_IMPORT_INTERVAL_MS,
} from "../../../server/projects/dtools-import";

process.env.DTOOLS_API_KEY ||= "integration-fixture-key";

const baseProject = {
  id: "baseline-project",
  clientId: "client-1",
  clientName: "Baseline Client",
  clientNumber: "C-1",
  name: "Baseline Project",
  number: "P-1",
  systemState: "Open",
  stageGroup: "In Progress",
  stage: "Ordering",
  priority: "Normal",
  price: 100,
  projectManager: "Manager",
  completedDate: null,
  createdDate: "2025-01-01T00:00:00.000Z",
  modifiedDate: "2025-01-01T00:00:00.000Z",
  isArchived: false,
};
const newProject = { ...baseProject, id: "new-project", name: "New Project", number: "P-2" };
const failedProject = { ...baseProject, id: "retry-project", name: "Retry Project", number: "P-3" };

const detailFor = (project: typeof newProject) => ({
  ...project,
  scopeOfWork: null,
  siteAddress: null,
  billingAddress: null,
  systems: [],
  locations: [],
  items: [{
    id: 1,
    catalogId: null,
    type: "Equipment",
    name: "Fixture Item",
    brand: "Fixture",
    model: "Model 1",
    partNumber: "FIX-1",
    shortDescription: "Fixture item",
    description: null,
    category: "Video>Displays",
    quantity: 1,
    msrp: 100,
    unitCost: 50,
    unitPrice: 75,
    discount: 0,
    supplier: "Supplier",
    locationId: null,
    systemId: null,
    isClientSupplied: false,
    orderStatus: null,
    installStatus: null,
    parentId: null,
    packageId: null,
  }],
});

const listResponse = (rows: any[]) => new Response(JSON.stringify({
  projects: rows,
  totalProjects: rows.length,
}), { status: 200, headers: { "Content-Type": "application/json" } });

let listRows: any[] = [];
let detailRows = new Map<string, Response>();
const originalFetch = globalThis.fetch;

const rows = async (query: ReturnType<typeof sql>) => (await db.execute(query)).rows as any[];
const makeDue = () => db.execute(sql`
  UPDATE projects.dtools_import_settings SET next_check_at = now() - interval '1 second' WHERE id = ${DTOOLS_IMPORT_SETTINGS_ID}`);

beforeAll(async () => {
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes("/Projects/GetProjects")) return listResponse(listRows);
    const match = url.match(/GetProject\?id=([^&]+)/);
    if (match) {
      return detailRows.get(match[1]!) || new Response("not found", { status: 404 });
    }
    return new Response("unexpected fixture URL", { status: 500 });
  }) as typeof fetch;
  await resetDb();
  await ensureDToolsImportSchema();
});

afterAll(() => {
  globalThis.fetch = originalFetch;
});

beforeEach(async () => {
  await resetDb();
  listRows = [];
  detailRows = new Map();
});

describe("D-Tools importer (Postgres, fixture D-Tools API)", () => {
  it("establishes baseline, atomically imports new project details, and skips baseline rows", async () => {
    listRows = [baseProject];
    const baseline = await runDToolsImport({ trigger: "automatic" });
    assert.equal(baseline.status, "succeeded");
    assert.equal(baseline.count, 0);

    listRows = [baseProject, newProject];
    await makeDue();
    await db.insert(productManuals).values({ name: "Fixture Model 1", fileName: "fixture.pdf", fileUrl: "/fixture.pdf" });
    detailRows.set(newProject.id, new Response(JSON.stringify(detailFor(newProject)), { status: 200 }));
    const imported = await runDToolsImport({ trigger: "automatic" });
    assert.equal(imported.status, "succeeded", JSON.stringify(imported));
    assert.equal(imported.count, 1);

    const projectRows = await db.select().from(projects);
    const itemRows = await db.select().from(items);
    const manualLinks = await rows(sql`SELECT * FROM projects.item_manuals`);
    const baselineRows = await db.select().from(dtoolsImportBaseline);
    assert.equal(projectRows.length, 1);
    assert.equal(projectRows[0]!.dtoolsProjectId, newProject.id);
    assert.equal(itemRows.length, 1);
    assert.equal(manualLinks.length, 1);
    assert.equal(baselineRows.length, 2);
  });

  it("sync now bypasses the timer and pause without re-enabling automation", async () => {
    listRows = [baseProject];
    await runDToolsImport({ trigger: "automatic" });
    await db.execute(sql`UPDATE projects.dtools_import_settings SET enabled = false`);
    listRows = [baseProject, newProject];
    detailRows.set(newProject.id, new Response(JSON.stringify(detailFor(newProject)), { status: 200 }));
    assert.equal((await runDToolsImport({ trigger: "automatic" })).status, "skipped");
    const result = await runDToolsImport({ trigger: "automatic", force: true });
    assert.equal(result.count, 1);
    const settings = await rows(sql`SELECT enabled FROM projects.dtools_import_settings`);
    assert.equal(settings[0].enabled, false);
    const history = await rows(sql`SELECT trigger FROM projects.dtools_import_runs WHERE id = ${result.runId}`);
    assert.equal(history[0].trigger, "manual");
  });

  it("imports a valid empty detail with zero items (no placeholders)", async () => {
    listRows = [baseProject];
    await runDToolsImport({ trigger: "automatic" });

    listRows = [baseProject, newProject];
    await makeDue();
    detailRows.set(
      newProject.id,
      new Response(JSON.stringify({ ...detailFor(newProject), items: [] }), { status: 200 }),
    );
    const imported = await runDToolsImport({ trigger: "automatic" });
    assert.equal(imported.status, "succeeded", JSON.stringify(imported));
    assert.equal((await rows(sql`SELECT * FROM projects.projects WHERE dtools_project_id = ${newProject.id}`)).length, 1);
    assert.equal((await rows(sql`SELECT * FROM projects.items`)).length, 0);
  });

  it("leaves no shell and retries failed detail retrieval on the next due check", async () => {
    listRows = [baseProject];
    await runDToolsImport({ trigger: "automatic" });

    listRows = [baseProject, failedProject];
    await makeDue();
    detailRows.set(failedProject.id, new Response("upstream failure", { status: 503 }));
    const failed = await runDToolsImport({ trigger: "automatic" });
    assert.equal(failed.status, "failed");
    assert.equal((await db.select().from(projects)).length, 0);
    assert.equal((await db.select().from(items)).length, 0);

    await makeDue();
    detailRows.set(failedProject.id, new Response(JSON.stringify(detailFor(failedProject)), { status: 200 }));
    const retried = await runDToolsImport({ trigger: "automatic" });
    assert.equal(retried.status, "succeeded");
    assert.equal(retried.count, 1);
    assert.equal((await db.select().from(projects)).length, 1);
    assert.equal((await db.select().from(items)).length, 1);
  });

  it("records successful manual IDs so deleting a local project does not resurrect it", async () => {
    listRows = [baseProject, newProject];
    detailRows.set(newProject.id, new Response(JSON.stringify(detailFor(newProject)), { status: 200 }));
    const manual = await runDToolsImport({
      trigger: "manual",
      dtoolsProjectIds: [newProject.id],
    });
    assert.equal(manual.status, "succeeded", JSON.stringify(manual));
    assert.equal(manual.count, 1);

    await db.execute(sql`DELETE FROM projects.projects WHERE dtools_project_id = ${newProject.id}`);
    const consumed = await db.select().from(dtoolsImportBaseline);
    assert.equal(consumed.find(row => row.dtoolsProjectId === newProject.id)?.importConsumed, true);

    // Manual rows must not suppress first automatic baseline creation.
    listRows = [baseProject, newProject];
    const firstAutomatic = await runDToolsImport({ trigger: "automatic" });
    assert.equal(firstAutomatic.status, "succeeded");
    assert.equal(firstAutomatic.baselineEstablished, true);
    await makeDue();
    const secondAutomatic = await runDToolsImport({ trigger: "automatic" });
    assert.equal(secondAutomatic.count, 0);
    assert.equal((await db.select().from(projects)).length, 0);
  });

  it("uses the database advisory lock and unique index for concurrent imports", async () => {
    listRows = [baseProject];
    await runDToolsImport({ trigger: "automatic" });
    listRows = [baseProject, newProject];
    detailRows.set(newProject.id, new Response(JSON.stringify(detailFor(newProject)), { status: 200 }));
    await makeDue();

    const results = await Promise.all([
      runDToolsImport({ trigger: "automatic" }),
      runDToolsImport({ trigger: "automatic" }),
    ]);
    assert.equal(results.filter(result => result.count === 1).length, 1);
    assert.equal((await db.select().from(projects)).length, 1);
    assert.equal(results.reduce((total, result) => total + result.count, 0), 1);
    assert.equal(DTOOLS_IMPORT_INTERVAL_MS, 12 * 60 * 60 * 1000);
  });
});
