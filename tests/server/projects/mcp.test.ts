/**
 * Ported from the Replit app's server/mcp.test.ts (node:test → vitest).
 * The app's MCP tool contract — scopes, destructive confirmation, contact / CompanyCam / site-address
 * fields, list redaction and file validation — now as projects_<name> tools on the
 * ProTech OS /mcp endpoint with bot tokens, against the real routes and the test database. The route
 * adapter, safe projection and file-validation unit tests are kept as they were.
 *
 * Dropped or changed from the original, and why:
 *  - The app's own MCP server and transport (registerMcp, StreamableHTTPClientTransport against a local
 *    listener) with an in-memory SQL boundary (pool.query and authStorage.getUser patched) and inert route
 *    fixtures (test-utils/project-route-fixtures): the tools now run on ProTech OS's endpoint against the
 *    real routes and the test database (resetDb() first). So "writes === 0/1" becomes "the project still
 *    exists / is gone", and list_projects is checked on two real projects instead of a fixture response
 *    (its exact deepEqual to { id, name, wifiChangeRequested } becomes: those values are there and no
 *    contact, WiFi, password or creator field is).
 *  - Transport internals of the old server: 401 without/with an invalid bearer (also for oversize and
 *    wrong-content-type bodies), 405 + Allow: POST on GET, 403 for a foreign Origin, 400 for broken/empty
 *    JSON, 415 for text/plain, 413 above 8 MiB, the 60-requests-per-window 429 rate limit. ProTech OS's
 *    /mcp endpoint has its own transport (tests/server/platform.test.ts).
 *  - Credential lifecycle of the app's mcp_credentials store (hash stored instead of token, revocation,
 *    expiry, inactive owner → 401): replaced by ProTech OS bot tokens.
 *  - "listTools returns MCP_TOOL_MANIFEST.length + 3 for a read credential": ProTech OS lists only the tools
 *    a token may call, so the full count is checked for a read+write token and the read-only list is
 *    checked to hold the read tools only.
 *  - list_admin_users / set_user_status (field projection and confirmation): the four user-admin tools are
 *    dropped; users are ProTech OS users.
 *  - mcp_audit: "no token, project id or e-mail in the audit" and "a rejected call is audited". The ProTech OS
 *    audit log records each successful write tool call with its (secret-redacted) arguments and does not
 *    log rejected calls; kept: no token in the audit log, and the successful call is there.
 *  - The ProTech OS write scope covers the app's separate write/delete/settings scopes, so the original's
 *    "Contact test" (read+write) and "Control test" (all four) credentials are one read+write token here.
 */
import { afterAll, beforeAll, describe, it } from "vitest";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import request from "supertest";
import express from "express4";
import multer from "multer";
import { eq, like } from "drizzle-orm";
import { db, resetDb } from "../helpers";
import { auditLog } from "@shared/schema";
import { items, projects } from "@shared/schema/projects";
import { resetProjectsApp } from "../../../server/projects";
import { MCP_TOOL_MANIFEST, safeOutput } from "../../../server/projects/mcp-tools";
import { routeOperation, MCP_FILE_LIMIT } from "../../../server/projects/mcp-route-adapter";
import { validatedUpload, manualLocation } from "../../../server/projects/mcp-files";
import { appBodyParsers } from "../../../server/projects/body-parsers";
import { botTokens, callTool, listTools, removeEmptyUploadDirs } from "./bot-tools";

const owner = (userId: string) => ({ userId });

describe("projects_* tools on the ProTech OS MCP endpoint", () => {
  let read = "";
  let full = "";

  beforeAll(async () => {
    await resetDb();
    resetProjectsApp();
    const { mint } = await botTokens("MCP Security Test");
    read = await mint(["projects:read"]);
    full = await mint(["projects:read", "projects:write"]);
  });

  afterAll(removeEmptyUploadDirs);

  it("lists exactly the tools each token may call, once each", async () => {
    // Reference, journal and conduit tools register outside the route manifest.
    // Handoff and queue require Purchasing as well as the Projects scopes below.
    const reference = [
      "projects_conduit_calculate", "projects_conduit_projects", "projects_conduit_get",
      "projects_get_app_overview", "projects_list_features", "projects_get_data_model",
      "projects_list_project_notes", "projects_note_voice_status",
      "projects_list_field_reports", "projects_get_field_report", "projects_field_report_destinations",
    ];
    const edits = ["projects_conduit_save", "projects_create_project_note", "projects_create_field_report", "projects_update_field_report"];
    const tools = async (token: string) =>
      (await listTools(token)).map(t => t.name).filter(name => name.startsWith("projects_")).sort();
    const manifest = (readOnly: boolean) => MCP_TOOL_MANIFEST
      .filter(t => !readOnly || t.method === "GET").map(t => `projects_${t.name}`);
    const documentTool = (await listTools(read)).find(t => t.name === "projects_download_project_document");
    assert.match(documentTool?.description ?? "", /Proposals are restricted to OS admins/);
    const all = await tools(full);
    assert.deepEqual(all, [...manifest(false), ...reference, ...edits, "projects_quality_examples"].sort());
    assert.equal(new Set(all).size, all.length);
    assert.deepEqual(await tools(read), [...manifest(true), ...reference, "projects_quality_examples"].sort());
    const examples = await callTool(read, "quality_examples");
    assert.equal(examples.isError, false, examples.text);
    assert.equal(examples.json.published, false);
    const { mint } = await botTokens("Field role", "technician");
    const field = await mint(["projects:read"]);
    assert.deepEqual(await tools(field), [...manifest(true), ...reference].sort());
    assert.equal((await callTool(field, "quality_examples")).isError, true);
  });

  it("contact, CompanyCam and site-address fields; no D-Tools scope lock (D-51); scope denial and validation", async () => {
    const contact = { clientName: "Fixture Contact", clientPhone: "+1 202 555 0101", clientEmail: "fixture@example.invalid" };
    const createdContact = await callTool(full, "create_project", { body: { name: "Fixture", ...contact } });
    assert.ok(!createdContact.isError, createdContact.text);
    const contactProject = createdContact.json;
    for (const [key, value] of Object.entries(contact)) assert.equal(contactProject[key], value);
    const returnedContact = (await callTool(full, "get_project", { id: contactProject.id })).json;
    for (const [key, value] of Object.entries(contact)) assert.equal(returnedContact[key], value);
    assert.equal("client_name" in returnedContact, false);
    const changed = (await callTool(full, "update_project", { id: contactProject.id, body: { clientPhone: "555-0102", clientEmail: "updated@example.invalid" } })).json;
    assert.equal(changed.clientName, contact.clientName);
    assert.equal(changed.clientPhone, "555-0102");
    assert.equal(changed.clientEmail, "updated@example.invalid");
    const cleared = (await callTool(full, "update_project", { id: contactProject.id, body: { clientName: null, clientPhone: null, clientEmail: null } })).json;
    for (const key of Object.keys(contact)) assert.equal(cleared[key], null);
    const optional = (await callTool(full, "create_project", { body: { name: "Optional fixture" } })).json;
    for (const key of Object.keys(contact)) assert.equal(optional[key], null);
    // CompanyCam link: Grok sets it on create/update; it is returned and can be cleared.
    const camUrl = "https://app.companycam.com/projects/12345";
    const camCreated = (await callTool(full, "create_project", { body: { name: "Cam fixture", companyCamUrl: camUrl } })).json;
    assert.equal(camCreated.companyCamUrl, camUrl);
    const camSet = (await callTool(full, "update_project", { id: contactProject.id, body: { companyCamUrl: ` ${camUrl} ` } })).json;
    assert.equal(camSet.companyCamUrl, camUrl);
    const camRead = (await callTool(full, "get_project", { id: contactProject.id })).json;
    assert.equal(camRead.companyCamUrl, camUrl);
    for (const badUrl of ["http://app.companycam.com/projects/1", "https://evil.example/companycam.com", "javascript:alert(1)", "not a url"]) {
      const bad = await callTool(full, "update_project", { id: contactProject.id, body: { companyCamUrl: badUrl } });
      assert.equal(bad.isError, true, badUrl);
    }
    const camCleared = (await callTool(full, "update_project", { id: contactProject.id, body: { companyCamUrl: "" } })).json;
    assert.equal(camCleared.companyCamUrl, null);
    // Site address: returned by the single-project tools (never by list_projects).
    const siteCreated = (await callTool(full, "create_project", { body: { name: "Site fixture", siteAddress: "1 Fixture Way" } })).json;
    assert.equal(siteCreated.siteAddress, "1 Fixture Way");
    const siteRead = (await callTool(full, "get_project", { id: siteCreated.id })).json;
    assert.equal(siteRead.siteAddress, "1 Fixture Way");
    const siteUpdated = (await callTool(full, "update_project", { id: siteCreated.id, body: { siteAddress: "2 Fixture Way" } })).json;
    assert.equal(siteUpdated.siteAddress, "2 Fixture Way");
    assert.equal((await callTool(full, "get_project", { id: siteCreated.id })).json.siteAddress, "2 Fixture Way");
    const siteNone = (await callTool(full, "get_project", { id: contactProject.id })).json;
    assert.equal("siteAddress" in siteNone, true);
    assert.equal(siteNone.siteAddress, null);
    const tools = await listTools(full);
    assert.ok(JSON.stringify(tools.find(t => t.name === "projects_update_project")?.inputSchema).includes("companyCamUrl"));
    // D-51: no D-Tools scope lock; update_project changes an imported project's scope too. The D-Tools tools are gone.
    const [linked] = await db.insert(projects).values({ name: "Linked", dtoolsProjectId: "dt-9", scopeOfWork: "From D-Tools", status: "Active" }).returning();
    const linkedScope = await callTool(full, "update_project", { id: linked!.id, body: { scopeOfWork: "Grok rewrite" } });
    assert.ok(!linkedScope.isError, linkedScope.text);
    assert.equal((await db.select().from(projects).where(eq(projects.id, linked!.id)))[0]!.scopeOfWork, "Grok rewrite");
    const freeScope = await callTool(full, "update_project", { id: contactProject.id, body: { scopeOfWork: "Hand written" } });
    assert.equal(freeScope.json.scopeOfWork, "Hand written");
    assert.deepEqual(tools.filter(t => /dtools/.test(t.name)).map(t => t.name), []);
    const deniedContact = await callTool(read, "update_project", { id: contactProject.id, body: { clientPhone: "555-0100" } });
    assert.equal(deniedContact.isError, true);
    for (const [key, max] of [["clientName", 255], ["clientPhone", 50], ["clientEmail", 255]] as const) {
      for (const toolName of ["create_project", "update_project"]) {
        const bad = await callTool(full, toolName, toolName === "create_project"
          ? { body: { name: "Invalid fixture", [key]: "x".repeat(max + 1) } }
          : { id: contactProject.id, body: { [key]: 12 } });
        assert.equal(bad.isError, true);
      }
    }
    assert.equal((await db.select().from(projects).where(like(projects.name, "Invalid fixture%"))).length, 0);
  });

  it("list redaction, pagination bounds, destructive confirmation, spoofing and document files", async () => {
    await db.delete(projects);
    const [first] = await db.insert(projects).values({
      name: "Test project", clientEmail: "private@example.invalid", siteAddress: "1 Fixture Way",
      wifiCurrentPassword: "TEST-PW-123", wifiNewPassword: "TEST-PW-456", wifiChangeRequested: true,
    }).returning();
    const [second] = await db.insert(projects).values({ name: "Second project" }).returning();
    const page = (await callTool(read, "list_projects", { limit: 1 }));
    assert.ok(!page.isError, page.text);
    assert.equal(page.json.data.length, 1); assert.equal(page.json.total, 2);
    const fullList = (await callTool(read, "list_projects", { limit: 50 })).json;
    assert.equal(fullList.data.length, 2);
    const listed = fullList.data.find((row: any) => row.id === first!.id);
    assert.equal(listed.name, "Test project");
    assert.equal(listed.wifiChangeRequested, true);
    for (const row of fullList.data) {
      for (const key of ["siteAddress", "wifiCurrentPassword", "wifiNewPassword", "wifiCurrentName", "wifiNewName", "clientEmail", "clientPhone", "clientName", "createdById", "password"]) {
        assert.equal(key in row, false, `list_projects leaked ${key}`);
      }
    }
    assert.equal(JSON.stringify(fullList).includes("TEST-PW"), false);
    assert.equal(JSON.stringify(fullList).includes("private@example.invalid"), false);
    const stillTwo = async () => (await db.select().from(projects)).length;
    assert.equal((await callTool(read, "delete_project", { id: first!.id, body: {}, confirm: `delete_project:${first!.id}` })).isError, true);
    assert.equal((await callTool(read, "list_projects", { limit: 101 })).isError, true);
    assert.equal(await stillTwo(), 2);
    assert.equal((await callTool(full, "delete_project", { id: first!.id, body: {}, confirm: "delete_project:wrong" })).isError, true);
    assert.equal(await stillTwo(), 2);
    const removed = await callTool(full, "delete_project", { id: first!.id, body: {}, confirm: `delete_project:${first!.id}` });
    assert.ok(!removed.isError, removed.text);
    assert.equal(await stillTwo(), 1);
    assert.equal((await callTool(full, "create_project", { body: { name: "Project", createdById: "spoof" } })).isError, true);
    assert.equal((await db.select().from(projects).where(eq(projects.name, "Project"))).length, 0);

    const uploaded = await callTool(full, "upload_project_document", { id: second!.id, body: { category: "Other" }, file: { fileName: "notes.txt", data: Buffer.from("Test document").toString("base64") } });
    assert.ok(!uploaded.isError, uploaded.text);
    const document = await callTool(read, "download_project_document", { id: uploaded.json.id });
    assert.ok(!document.isError, document.text);
    assert.match(document.json.mimeType, /^text\/plain/);
    assert.equal(Buffer.from(document.json.data, "base64").toString(), "Test document");
    assert.equal((await callTool(full, "upload_project_document", { id: second!.id, body: { category: "Other" }, file: { fileName: "../secret.txt", data: "YQ==" } })).isError, true);
    const large = await callTool(full, "upload_project_document", { id: second!.id, body: { category: "Other" }, file: { fileName: "document.txt", data: Buffer.alloc(150000, "a").toString("base64") } });
    assert.ok(!large.isError, large.text);

    // ProTech OS audit log: successful write tools are recorded; bearer tokens never are.
    const audits = await db.select().from(auditLog).where(eq(auditLog.module, "projects"));
    assert.ok(audits.some(a => a.action === "tool.projects_delete_project"));
    const auditText = JSON.stringify(audits);
    assert.ok(!auditText.includes(read) && !auditText.includes(full));
  });

  it("reports estimates across pages and sections, with writes limited to project editors", async () => {
    const tools = await listTools(full);
    assert.match(JSON.stringify(tools.find(t => t.name === "projects_list_project_items")?.inputSchema), /laborGroupBy/);
    assert.match(JSON.stringify(tools.find(t => t.name === "projects_create_item")?.inputSchema), /installHoursPerUnit/);
    const project = await callTool(full, "create_project", { body: { name: "Labor estimates" } });
    assert.ok(!project.isError, project.text);
    const projectId = project.json.id;
    const body = { itemName: "AP", system: "Network", location: "Office", qtyRequired: 2,
      installHoursPerUnit: 1.5, programmingHoursPerUnit: 0.25 };
    const created = await callTool(full, "create_item", { projectId, body });
    assert.ok(!created.isError, created.text);
    const id = created.json.id;
    await db.update(items).set({ qtyInstalled: 1 }).where(eq(items.id, id));
    const second = await callTool(full, "create_item", { projectId, body: { ...body, location: "Hall" } });
    assert.ok(!second.isError, second.text);
    const detail = await callTool(read, "get_item", { id });
    assert.equal(detail.json.programmingHoursPerUnit, 0.25);
    assert.equal(detail.json.labor.installed.totalHours, 1.75);
    assert.equal(detail.json.labor.planned.installHours, 3);
    assert.equal(detail.json.labor.planned.programmingHours, 0.5);
    assert.equal(detail.json.labor.planned.totalHours, 3.5);
    const page = await callTool(read, "list_project_items", { projectId, limit: 1 });
    assert.equal(page.json.data.length, 1);
    assert.equal(page.json.data[0].labor.planned.installHours, 3);
    assert.equal(page.json.projectLabor.installed.totalHours, 1.75);
    assert.equal(page.json.projectLabor.planned.totalHours, 7);
    const rooms = await callTool(read, "list_project_items", { projectId, laborGroupBy: "locationSystem" });
    assert.equal(rooms.json.total, 2);
    assert.equal(rooms.json.data[0].labor.planned.programmingHours, 0.5);
    const systems = await callTool(read, "list_project_items", { projectId, laborGroupBy: "system" });
    assert.equal(systems.json.total, 1);
    assert.equal(systems.json.data[0].labor.planned.totalHours, 7);
    const update = { id, body: { installHoursPerUnit: null, programmingHoursPerUnit: 0, prewireHoursPerUnit: 5 } };
    assert.equal((await callTool(read, "update_item", update)).isError, true);
    assert.equal((await callTool(full, "update_item", { id, body: { installHoursPerUnit: -1 } })).isError, true);
    const edited = await callTool(full, "update_item", update);
    assert.ok(!edited.isError, edited.text);
    const saved = await callTool(read, "get_item", { id });
    assert.equal(saved.json.installHoursPerUnit, null);
    assert.equal(saved.json.programmingHoursPerUnit, 0);
    assert.equal(saved.json.prewireHoursPerUnit, 5);
    assert.equal(saved.json.labor.planned.prewireHours, 10);
    assert.equal(saved.json.labor.installed.prewireHours, 5);
    const totals = await callTool(read, "list_project_items", { projectId, laborGroupBy: "system" });
    assert.equal(totals.json.projectLabor.planned.totalHours, 13.5);
    assert.equal(totals.json.data[0].labor.planned.prewireHours, 10);
    const audits = await db.select().from(auditLog).where(eq(auditLog.module, "projects"));
    assert.ok(audits.some(a => a.action === "tool.projects_update_item"));
  });
});

describe("route adapter, safe projection and file validation", () => {
  it("route adapter preserves middleware denial and never selects arbitrary routes", async () => {
    const app = express();
    let executed = false;
    app.post("/allowed/:id", (_req, res) => { res.status(403).json({ message: "Feature disabled" }); }, (_req, res) => {
      executed = true; res.json({ success: true });
    });
    assert.throws(() => routeOperation(app, "POST", "/not-allowed"));
    await assert.rejects(routeOperation(app, "POST", "/allowed/:id")(owner("owner"), { id: "target" }, {}), /HTTP 403/);
    assert.equal(executed, false);
  });

  it("safe field projection removes authentication, contact and storage fields recursively", () => {
    assert.deepEqual(safeOutput({ id: "one", items: [{ id: "two", token: "private", password: "private", fileUrl: "private", userId: "private" }], secret: "private", clientPhone: "private" }),
      { id: "one", items: [{ id: "two" }] });
  });

  it("bounded multipart adapter executes real multer and captures binary streams", async () => {
    const app = express();
    app.post("/upload", multer({ storage: multer.memoryStorage(), limits: { fileSize: MCP_FILE_LIMIT } }).single("file") as any, (req: any, res: any) => {
      res.json({ name: req.file?.originalname, content: req.file?.buffer.toString(), category: req.body.category });
    });
    const upload = validatedUpload("document", { fileName: "notes.txt", data: Buffer.from("document contents").toString("base64") });
    assert.deepEqual(await routeOperation(app, "POST", "/upload")(owner("admin"), {}, { category: "Other" }, {}, upload), { name: "notes.txt", content: "document contents", category: "Other" });
    app.get("/stream", (_req, res) => { res.setHeader("Content-Type", "application/pdf"); Readable.from([Buffer.from("%PDF-test")]).pipe(res); });
    const result: any = await routeOperation(app, "GET", "/stream")(owner("admin"), {}, {}, {}, undefined, true);
    assert.equal(Buffer.from(result.data, "base64").toString(), "%PDF-test");
    app.get("/oversize", (_req, res) => { Readable.from([Buffer.alloc(MCP_FILE_LIMIT), Buffer.alloc(1)]).pipe(res); });
    await assert.rejects(routeOperation(app, "GET", "/oversize")(owner("admin"), {}, {}, {}, undefined, true), /Result too large/);
  });

  it("the app's own JSON parser still enforces its default 100 KiB cap", async () => {
    const app = express();
    app.use(...appBodyParsers);
    app.post("/api/parser-limit", (_req, res) => { res.json({ ok: true }); });
    const res = await request(app).post("/api/parser-limit").set("Content-Type", "application/json").send(JSON.stringify({ data: "x".repeat(101 * 1024) }));
    assert.equal(res.status, 413);
  });

  it("file validation rejects traversal and malformed data (the CSV / Excel import kinds went with cut list A10)", () => {
    assert.throws(() => validatedUpload("document", { fileName: "../secret.txt", data: "YQ==" }));
    assert.throws(() => validatedUpload("document", { fileName: "secret.env", data: "YQ==" }));
    assert.throws(() => validatedUpload("manual", { fileName: "fake.pdf", data: Buffer.from("not a PDF").toString("base64") }));
    assert.throws(() => validatedUpload("document", { fileName: "file.txt", data: "YQ==junk" }));
    assert.throws(() => validatedUpload("document", { fileName: "file.txt", data: Buffer.alloc(MCP_FILE_LIMIT + 1).toString("base64") }));
    assert.throws(() => manualLocation("/uploads/manuals/../../.env"));
    assert.throws(() => manualLocation("/os-manuals/manuals/../../private"));
    assert.throws(() => manualLocation("/etc/passwd"));
    assert.deepEqual(manualLocation("https://example.invalid/manual.pdf"), { link: true });
  });
});
