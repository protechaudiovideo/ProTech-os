// SPN-050..054: a D-Tools import keys on the D-Tools project id and merges into the existing job (never a
// duplicate), with a stored difference report (missing / extra / changed, units vs rows) and a Reconciled flag.
// The D-Tools HTTP API is fixture-backed (globalThis.fetch is replaced); nothing reaches D-Tools.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { projects as coreProjects } from "@shared/schema";
import { dtoolsDiffReports, items, projects } from "@shared/schema/projects";
import { runDToolsImport } from "../../../server/projects/dtools-import";
import { compareDToolsLines, isProjectReconciled, planMerge, summarize } from "../../../server/projects/dtools-merge";
import { resetProjectsApp } from "../../../server/projects";
import { createUser, db, loggedIn, resetDb } from "../helpers";

process.env.DTOOLS_API_KEY ||= "merge-fixture-key";

const dtProject = {
  id: "dt-emil", clientId: "c-1", clientName: "Emil Smith", clientNumber: "C-1", name: "Emil kitchen", number: "P-68",
  systemState: "Open", stageGroup: "In Progress", stage: "Ordering", priority: "Normal", price: 100, projectManager: "Mike",
  completedDate: null, createdDate: "2026-11-01T00:00:00.000Z", modifiedDate: "2026-11-01T00:00:00.000Z", isArchived: false,
};
const line = (id: number, brand: string, model: string, quantity: number, partNumber = `${brand}-${model}`.toUpperCase()) => ({
  id, catalogId: null, type: "Equipment", name: `${brand} ${model}`, brand, model, partNumber, shortDescription: null, description: null,
  category: "Video>Mounts", quantity, msrp: 100, unitCost: 50, unitPrice: 75, discount: 0, supplier: "Snap One", locationId: null,
  systemId: null, isClientSupplied: false, orderStatus: null, installStatus: null, parentId: null, packageId: null,
});
let detailItems: any[] = [];
const originalFetch = globalThis.fetch;

beforeAll(() => {
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    if (url.includes("/Projects/GetProjects")) return json({ projects: [dtProject], totalProjects: 1 });
    if (url.includes("GetProject?id=")) return json({ ...dtProject, scopeOfWork: null, siteAddress: null, billingAddress: null, systems: [], locations: [], items: detailItems });
    if (url.includes("ChangeOrder")) return json([]);
    return new Response("unexpected fixture URL", { status: 500 });
  }) as typeof fetch;
});
afterAll(() => { globalThis.fetch = originalFetch; });
beforeEach(async () => {
  await resetDb();
  resetProjectsApp();
});

const projectItems = async (projectId: string) => db.select().from(items).where(eq(items.projectId, projectId));
const latest = async (projectId: string) => (await db.select().from(dtoolsDiffReports).where(eq(dtoolsDiffReports.projectId, projectId))).sort((a, b) => +b.createdAt - +a.createdAt)[0]!;

describe("D-Tools import merge and difference report", () => {
  it("compares by product so one line of 4 equals four rows of 1 (units vs rows)", () => {
    const local = [1, 2, 3, 4].map((n) => ({ id: `r${n}`, itemName: "Sanus VLT7", modelPartSku: "SANUS-VLT7", qtyRequired: 1, lastUpdatedStatus1: "Not Ordered" })) as any[];
    const lines = planMerge(compareDToolsLines([line(1, "Sanus", "VLT7", 4)] as any, local));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ kind: "same", dtools: { rows: 1, units: 4 }, local: { rows: 4, units: 4 } });
    expect(summarize(lines)).toMatchObject({ dtoolsRows: 1, localRows: 4, dtoolsUnits: 4, localUnits: 4, needsReview: 0 });
  });

  it("re-importing merges into the same project, adds missing lines, applies changes to untouched lines, never duplicates", async () => {
    await createUser({ email: "ben@example.com", role: "admin" });
    const ben = await loggedIn("ben@example.com");
    detailItems = [line(1, "Sanus", "VLT7", 2), line(2, "Samsung", "QN65", 1), line(3, "Triad", "Amp", 1)];
    const first = await runDToolsImport({ trigger: "manual", dtoolsProjectIds: [dtProject.id] });
    expect(first.count).toBe(1);
    const project = first.imported[0]!;
    expect(await projectItems(project.id)).toHaveLength(3);
    expect(await latest(project.id)).toMatchObject({ trigger: "import", needsReview: 0 });
    expect(await isProjectReconciled(project.id)).toBe(true);

    // A person orders the TV; D-Tools then changes: mounts 2 → 3, TV 1 → 2, the amp is removed, a sensor is added.
    const tv = (await projectItems(project.id)).find((i) => i.itemName === "Samsung QN65")!;
    await db.update(items).set({ lastUpdatedStatus1: "Ordered", qtyOrdered: 1 }).where(eq(items.id, tv.id));
    await db.insert(items).values({ projectId: project.id, itemName: "Bond Bridge", qtyRequired: 1 }); // added by hand
    detailItems = [line(1, "Sanus", "VLT7", 3), line(2, "Samsung", "QN65", 2), line(4, "Gate", "Sensor", 1)];

    const again = await ben.post("/api/projects/dtools/import").send({ dtoolsProjectIds: [dtProject.id] });
    expect(again.status, JSON.stringify(again.body)).toBe(201);
    expect(again.body.count).toBe(0);
    expect(again.body.merged).toHaveLength(1);
    expect(await db.select().from(projects)).toHaveLength(1);

    const rows = await projectItems(project.id);
    const by = (name: string) => rows.filter((r) => r.itemName === name);
    expect(by("Sanus VLT7")[0]!.qtyRequired).toBe(3); // untouched → updated
    expect(by("Samsung QN65")[0]!.qtyRequired).toBe(1); // ordered → left for review
    expect(by("Triad Amp")[0]!.qtyRequired).toBe(0); // removed in D-Tools, untouched → dropped (row kept)
    expect(by("Gate Sensor")).toHaveLength(1); // missing → added
    expect(by("Bond Bridge")[0]!.qtyRequired).toBe(1); // hand-made rows are never changed

    const report = await latest(project.id);
    expect(report.trigger).toBe("merge");
    expect(report.summary).toMatchObject({ missing: 1, changed: 2, extra: 2, added: 1, updated: 1, dropped: 1, needsReview: 2 });
    expect(report.reconciledAt).toBeNull();
    expect(await isProjectReconciled(project.id)).toBe(false);

    // Shown on the job; a bot cannot reconcile; a person can, and the same differences stay reconciled on the next merge.
    const shown = await ben.get(`/api/projects/projects/${project.id}/dtools-diff`);
    expect(shown.body).toMatchObject({ reconciled: false, report: { needsReview: 2 } });
    const ok = await ben.post(`/api/projects/projects/${project.id}/dtools-diff/reconcile`).send({});
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(await isProjectReconciled(project.id)).toBe(true);
    await ben.post("/api/projects/dtools/import").send({ dtoolsProjectIds: [dtProject.id] });
    expect(await projectItems(project.id)).toHaveLength(rows.length);
    expect(await isProjectReconciled(project.id)).toBe(true);

    // A line D-Tools adds is added by itself and keeps the list reconciled; a new difference on a line in
    // progress needs a person again.
    detailItems = [...detailItems, line(5, "Lutron", "Dimmer", 4)];
    await ben.post("/api/projects/dtools/import").send({ dtoolsProjectIds: [dtProject.id] });
    expect((await latest(project.id)).summary).toMatchObject({ added: 1, needsReview: 2 });
    expect(await isProjectReconciled(project.id)).toBe(true);
    detailItems = detailItems.map((d) => (d.id === 2 ? { ...d, quantity: 3 } : d));
    await ben.post("/api/projects/dtools/import").send({ dtoolsProjectIds: [dtProject.id] });
    expect(await isProjectReconciled(project.id)).toBe(false);
  });

  it("a materials list linked to the job by the spine takes the D-Tools lines instead of a new copy", async () => {
    const [job] = await db.insert(coreProjects).values({ name: "Emil kitchen", dtoolsId: dtProject.id }).returning();
    const [local] = await db.insert(projects).values({ name: "Emil (made by hand)", coreProjectId: job!.id }).returning();
    await db.insert(items).values({ projectId: local!.id, itemName: "Sanus VLT7", modelPartSku: "SANUS-VLT7", qtyRequired: 1 });
    detailItems = [line(1, "Sanus", "VLT7", 2)];
    const result = await runDToolsImport({ trigger: "manual", dtoolsProjectIds: [dtProject.id] });
    expect(result.count).toBe(0);
    expect(result.merged).toHaveLength(1);
    const all = await db.select().from(projects);
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ id: local!.id, dtoolsProjectId: dtProject.id, dtoolsProjectNumber: "P-68" });
    expect((await projectItems(local!.id))[0]!.qtyRequired).toBe(2);
  });

  it("a new import is attached to its job when the CRM already has the D-Tools project", async () => {
    const [job] = await db.insert(coreProjects).values({ name: "Emil kitchen", dtoolsId: dtProject.id }).returning();
    detailItems = [line(1, "Sanus", "VLT7", 1)];
    const result = await runDToolsImport({ trigger: "manual", dtoolsProjectIds: [dtProject.id] });
    expect(result.imported[0]!.coreProjectId).toBe(job!.id);
  });
});
