/**
 * Ported from the Replit app's server/mcp.integration.test.ts (node:test → vitest).
 * Real Postgres (the migrated `projects` schema of the test database) plus the app's real middleware and
 * routes: project/item CRUD, pickup-location rules, comments, feature gates, CSV/Excel import and export,
 * document and manual files, through ProTech OS. No scheduler, external integration or workflow runs.
 *
 * How the original's two call paths map onto ProTech OS:
 *  - invoke(...) (routeOperation as the app admin) → the same route over HTTP as a signed-in ProTech OS
 *    Project Manager (Projects manage = the app's admin), e.g. PATCH /api/projects/items/:id. Uploads and
 *    binary results, which the original pushed through routeOperation's multipart/binary path, go through
 *    the projects_* tools that use that path (import_csv, import_excel, upload_project_document,
 *    upload_manual, export_project_csv/excel). HTTP errors are checked by status and message instead of
 *    the adapter's "HTTP nnn" text; the adapter's text is still checked on every tool call that fails.
 *  - client.callTool(name) on the app's MCP server → projects_<name> on the ProTech OS /mcp endpoint with
 *    a bot token (Project Manager user, projects:read + projects:write).
 *
 * Dropped from the original, and why:
 *  - The opt-in flag (MCP_TEST_DATABASE_URL / RUN_MCP_DB_TESTS) and the throwaway `mcp_test_*` schema
 *    cloned from public, with its current_schema() check: the suite runs by default on the test database;
 *    resetDb() empties the `projects` schema first.
 *  - The app's MCP credential store (mcp_credentials: token_hash/prefix columns, createCredential,
 *    validCredential, expiry and revocation, ensureMcpSchema) and GET /api/admin/mcp/credentials (403 for a
 *    user, no token or hash in the listing): ProTech OS bot tokens replace them (tests/server/platform.test.ts).
 *  - The user-admin safeguards (PATCH /api/admin/users/:id/role|status, DELETE /api/admin/users/:id, last
 *    admin / own account rules): users are ProTech OS users, managed in Admin → Users; the app's routes
 *    answer 404 (tests/server/projects-module.test.ts).
 *  - The in-memory replacement of the Replit cloud bucket and PRIVATE_OBJECT_DIR: in ProTech OS the
 *    bucket is the shim over ProTech OS private storage (local files under LOCAL_FILES_DIR in tests), so
 *    the real storage is used and nothing leaves the machine.
 *  - mcp_audit checks: replaced by the ProTech OS audit log. "delete_item tool_completed = success" becomes
 *    "the successful projects_delete_item call is in the audit log"; "credential_created" has no
 *    counterpart (no app credentials).
 */
import { afterAll, beforeAll, describe, it } from "vitest";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import * as XLSX from "xlsx";
import { and, eq, inArray } from "drizzle-orm";
import { createUser, db, loggedIn, resetDb } from "../helpers";
import { auditLog } from "@shared/schema";
import { dropdownOptions, items } from "@shared/schema/projects";
import { resetProjectsApp } from "../../../server/projects";
import { setFeatureRequested } from "../../../server/projects/feature-settings";
import { storage } from "../../../server/projects/storage";
import { botTokens, callTool, listTools, removeEmptyUploadDirs } from "./bot-tools";

const localFiles: string[] = [];
const b64 = (data: Buffer | string) => Buffer.from(data).toString("base64");

beforeAll(async () => {
  await resetDb();
  resetProjectsApp();
});

afterAll(async () => {
  await Promise.all(localFiles.map(file => fs.rm(file, { force: true })));
  await removeEmptyUploadDirs();
});

describe("real Postgres, real application routes and projects_* tools", () => {
  let token = "";

  it("application CRUD, pickup rules, feature gates, import/export and files", async () => {
    await createUser({ email: "mcp-admin@example.com", role: "project_manager", name: "MCP Admin" });
    const pm = await loggedIn("mcp-admin@example.com");
    const { mint } = await botTokens("MCP Bot");
    token = await mint(["projects:read", "projects:write"]);
    // The sub-app starts (and seeds) on the first Projects request; switch features off after that.
    assert.equal((await pm.get("/api/projects/dropdown-options")).status, 200);
    for (const feature of ["calendar_sync", "dtools", "package_sync", "manual_matching", "ai_manual_matching", "ai_checklist"] as const) {
      await setFeatureRequested(feature, false);
    }

    const discovery = await listTools(token);
    assert.ok(discovery.some(tool => tool.name === "projects_upload_project_document"));

    const projectRes = await pm.post("/api/projects/projects").send({ name: "MCP isolated project", notes: "Route verification" });
    assert.equal(projectRes.status, 201, JSON.stringify(projectRes.body));
    const project = projectRes.body;
    const itemRes = await pm.post(`/api/projects/projects/${project.id}/items`).send({ itemName: "Fixture equipment", qtyRequired: 2, costPerUnit: "12.50" });
    assert.equal(itemRes.status, 201, JSON.stringify(itemRes.body));
    const item = itemRes.body;
    const sdkRead = await callTool(token, "get_item", { id: item.id });
    assert.ok(!sdkRead.isError, sdkRead.text);
    assert.equal(sdkRead.json.itemName, "Fixture equipment");
    const edited = await pm.patch(`/api/projects/items/${item.id}`).send({ qtyRequired: 3, costPerUnit: "12.50" });
    assert.equal(edited.body.qtyRequired, 3);

    // Pickup fields are locked to the active pickup_location options.
    await db.delete(dropdownOptions).where(eq(dropdownOptions.type, "pickup_location"));
    await db.insert(dropdownOptions).values([
      { type: "pickup_location", value: "Staples", sortOrder: 1, isActive: true },
      { type: "pickup_location", value: "Locker", sortOrder: 2, isActive: true },
      { type: "pickup_location", value: "On-site", sortOrder: 3, isActive: true },
      { type: "pickup_location", value: "Home Depot", sortOrder: 4, isActive: true },
      { type: "pickup_location", value: "Retired Spot", sortOrder: 5, isActive: false },
    ]);
    const pickupItem = (await pm.post(`/api/projects/projects/${project.id}/items`).send({ itemName: "Pickup fixture", pickupLocation1: " home depot ", pickupLocation2: "ON-SITE" })).body;
    assert.equal(pickupItem.pickupLocation1, "Home Depot");
    assert.equal(pickupItem.pickupLocation2, "On-site");
    const badPickup = await pm.post(`/api/projects/projects/${project.id}/items`).send({ itemName: "Bad pickup", pickupLocation1: "Warehouse" });
    assert.equal(badPickup.status, 400);
    assert.match(badPickup.body.message, /^Pickup Location 1 "Warehouse" is not an allowed pickup location\. Allowed options: Staples, Locker, On-site, Home Depot\./);
    const retired = await pm.patch(`/api/projects/items/${pickupItem.id}`).send({ pickupLocation2: "Retired Spot" });
    assert.equal(retired.status, 400);
    assert.match(retired.body.message, /Pickup Location 2 "Retired Spot"/);
    const mcpRejected = await callTool(token, "update_item", { id: pickupItem.id, body: { pickupLocation1: "Garage" } });
    assert.ok(mcpRejected.isError);
    assert.match(mcpRejected.text, /Application operation rejected \(HTTP 400\): Pickup Location 1 "Garage".*Allowed options: Staples, Locker, On-site, Home Depot/);
    // Legacy nonstandard stored values stay editable when unchanged; clearing is allowed.
    await db.update(items).set({ pickupLocation1: "Warehouse" }).where(eq(items.id, pickupItem.id));
    const resaved = (await pm.patch(`/api/projects/items/${pickupItem.id}`).send({ pickupLocation1: "WAREHOUSE", qtyRequired: 4 })).body;
    assert.equal(resaved.pickupLocation1, "Warehouse");
    assert.equal(resaved.qtyRequired, 4);
    const cleared = (await pm.patch(`/api/projects/items/${pickupItem.id}`).send({ pickupLocation1: "" })).body;
    assert.equal(cleared.pickupLocation1, "");
    // Couriered auto-fill uses the official spelling and only fills an empty Pickup 1.
    const couriered = (await pm.patch(`/api/projects/items/${pickupItem.id}`).send({ lastUpdatedStatus1: "Couriered" })).body;
    assert.equal(couriered.pickupLocation1, "On-site");
    await pm.patch(`/api/projects/items/${pickupItem.id}`).send({ lastUpdatedStatus1: "Ordered", pickupLocation1: "Staples" });
    const keptPickup = (await pm.patch(`/api/projects/items/${pickupItem.id}`).send({ lastUpdatedStatus1: "Couriered" })).body;
    assert.equal(keptPickup.pickupLocation1, "Staples");
    const createdCouriered = (await pm.post(`/api/projects/projects/${project.id}/items`).send({ itemName: "Couriered fixture", lastUpdatedStatus1: "Couriered" })).body;
    assert.equal(createdCouriered.pickupLocation1, "On-site");

    // delete_item answers with an empty 204: the MCP tool must report success.
    const deleted = await callTool(token, "delete_item", { id: createdCouriered.id, body: {}, confirm: `delete_item:${createdCouriered.id}` });
    assert.ok(!deleted.isError, deleted.text);
    assert.deepEqual(deleted.json, { success: true });
    assert.equal((await db.select().from(items).where(eq(items.id, createdCouriered.id))).length, 0);
    const deleteAudit = await db.select().from(auditLog).where(and(eq(auditLog.module, "projects"), eq(auditLog.action, "tool.projects_delete_item")));
    assert.equal(deleteAudit.length, 1);
    await pm.post(`/api/projects/items/${item.id}/comments`).send({ content: "Integration test comment" });
    const comments = (await pm.get(`/api/projects/items/${item.id}/comments`)).body;
    assert.ok(comments.some((comment: any) => comment.content === "Integration test comment"));
    assert.equal((await pm.post(`/api/projects/projects/${project.id}/technician-checklist/generate`).send({ force: false })).status, 403);
    assert.equal((await pm.post(`/api/projects/projects/${project.id}/sync-calendar`).send({})).status, 403);
    const csv = await callTool(token, "export_project_csv", { id: project.id });
    assert.ok(!csv.isError, csv.text);
    assert.ok(Buffer.from(csv.json.data, "base64").toString("utf8").includes("Fixture equipment"));
    const excel = await callTool(token, "export_project_excel", { id: project.id });
    assert.ok(!excel.isError, excel.text);
    const workbook = XLSX.read(Buffer.from(excel.json.data, "base64"), { type: "buffer" });
    assert.equal(workbook.SheetNames.length, 1);
    await setFeatureRequested("exports", false);
    const blockedExport = await callTool(token, "export_project_csv", { id: project.id });
    assert.ok(blockedExport.isError);
    assert.equal((await pm.get(`/api/projects/projects/${project.id}/export/csv`)).status, 403);
    await setFeatureRequested("exports", true);
    const imported = await callTool(token, "import_csv", {
      body: { projectName: "CSV isolated import" }, confirm: "import_csv:all",
      file: { fileName: "import.csv", data: b64("Item Name,Qty Required,Cost Per Unit,Pickup Location 1,Pickup Location 2\nCSV fixture,2,4.00,Warehouse,on-site\n") },
    });
    assert.ok(!imported.isError, imported.text);
    assert.equal(imported.json.success, true);
    assert.equal(imported.json.projectsCreated, 1);
    assert.equal(imported.json.itemsCreated, 1);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["Item Name", "Qty Required", "Pickup Location 1", "Pickup Location 2"], ["Excel fixture", 2, "home depot", "Garage"]]), "Excel fixture project");
    const importedExcel = await callTool(token, "import_excel", {
      body: {}, confirm: "import_excel:all",
      file: { fileName: "import.xlsx", data: (XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer).toString("base64") },
    });
    assert.ok(!importedExcel.isError, importedExcel.text);
    assert.equal(importedExcel.json.projectsCreated, 1);
    assert.equal(importedExcel.json.itemsCreated, 1);
    // Unknown imported pickup values become empty; known ones use the official spelling.
    const importedPickups = await db.select({ itemName: items.itemName, pickupLocation1: items.pickupLocation1, pickupLocation2: items.pickupLocation2 })
      .from(items).where(inArray(items.itemName, ["CSV fixture", "Excel fixture"])).orderBy(items.itemName);
    assert.deepEqual(importedPickups, [
      { itemName: "CSV fixture", pickupLocation1: "", pickupLocation2: "On-site" },
      { itemName: "Excel fixture", pickupLocation1: "Home Depot", pickupLocation2: "" },
    ]);

    // Real multer, file services, routes and Postgres, on ProTech OS private storage.
    const pdf = Buffer.from("%PDF-1.4\n% isolated test PDF\n");
    const document = await callTool(token, "upload_project_document", { id: project.id, body: { category: "Other" }, file: { fileName: "test.pdf", data: pdf.toString("base64") } });
    assert.ok(!document.isError, document.text);
    assert.equal(document.json.fileName, "test.pdf");
    const docDownload = await callTool(token, "download_project_document", { id: document.json.id });
    assert.ok(!docDownload.isError, docDownload.text);
    assert.equal(Buffer.from(docDownload.json.data, "base64").toString(), pdf.toString());
    const manual = await callTool(token, "upload_manual", { body: { name: "Test manual" }, file: { fileName: "manual.pdf", data: pdf.toString("base64") } });
    assert.ok(!manual.isError, manual.text);
    // projects_download_manual is checked in its own test below (port bug: route not registered).
    const zip = await callTool(token, "download_manual_zip", {});
    assert.ok(!zip.isError, zip.text);
    assert.equal(Buffer.from(zip.json.data, "base64").readUInt32LE(0), 0x04034b50);
    const localName = `mcp-integration-${randomUUID()}.pdf`;
    const localFile = path.resolve("uploads/manuals", localName);
    localFiles.push(localFile);
    await fs.mkdir(path.dirname(localFile), { recursive: true });
    await fs.writeFile(localFile, pdf);
    const legacy = await storage.createProductManual({ name: "Legacy fixture", fileName: localName, fileUrl: `/uploads/manuals/${localName}`, fileSize: pdf.length });
    const migration = await callTool(token, "migrate_manuals_to_cloud", { body: {}, confirm: "migrate_manuals_to_cloud:all" });
    assert.ok(!migration.isError, migration.text);
    assert.equal(migration.json.migrated, 1);
    assert.ok((await storage.getProductManual(legacy.id))?.fileUrl.startsWith("/os-manuals/manuals/"));
    await setFeatureRequested("manual_uploads", false);
    const blockedUpload = await callTool(token, "upload_manual", { body: { name: "Blocked" }, file: { fileName: "manual.pdf", data: pdf.toString("base64") } });
    assert.ok(blockedUpload.isError);
    assert.match(blockedUpload.text, /HTTP 403/);
    await setFeatureRequested("manual_uploads", true);
    assert.equal((await pm.delete(`/api/projects/project-documents/${document.json.id}`)).status < 300, true);
    assert.equal((await pm.delete(`/api/projects/manuals/${manual.json.id}`)).status < 300, true);
    assert.equal((await pm.delete(`/api/projects/items/${item.id}`)).status < 300, true);
    assert.equal((await pm.delete(`/api/projects/projects/${project.id}`)).status < 300, true);
  });

  // The original's manualDownload check. (The route was missing in the first port: the app's own registerMcp()
  // registered it; server/projects/index.ts now does.)
  it("projects_download_manual returns the uploaded manual", async () => {
    const pdf = Buffer.from("%PDF-1.4\n% isolated test PDF\n");
    const manual = await callTool(token, "upload_manual", { body: { name: "Download manual" }, file: { fileName: "manual.pdf", data: pdf.toString("base64") } });
    assert.ok(!manual.isError, manual.text);
    const manualDownload = await callTool(token, "download_manual", { id: manual.json.id });
    assert.ok(!manualDownload.isError, manualDownload.text);
    assert.equal(Buffer.from(manualDownload.json.data, "base64").toString(), pdf.toString());
  });
});
