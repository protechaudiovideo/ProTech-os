import { canSeeProjectPrices } from "../../../server/projects/item-prices";
/**
 * WiFi Details: visibility rule, list/detail mapping, MCP schemas and output,
 * log redaction and exports. In-memory fixtures only; no database writes.
 * Every password below is an obviously fake test value.
 */
import { test, describe, it, beforeAll as before, afterAll as after, beforeEach, afterEach } from "vitest";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import * as XLSX from "xlsx";
import { shouldShowNewNetwork, redactWifiSecrets, WIFI_FIELDS } from "@shared/projects/project-wifi";
import { mapProjectDetailRow, mapProjectListRow } from "../../../server/projects/project-row-mapping";
import { projectRouteFixtures } from "../../../server/projects/test-utils/project-route-fixtures";

process.env.DATABASE_URL ||= "postgresql://unused:unused@127.0.0.1:1/unused";
const { MCP_PROJECT_CREATE_SCHEMA, MCP_PROJECT_UPDATE_SCHEMA, safeOutput, withProjectDetailFields } = await import("../../../server/projects/mcp-tools");

const FAKE_CURRENT = "TEST-PW-123";
const FAKE_NEW = "TEST-PW-456";

const row = {
  id: "fixture-wifi", name: "WiFi fixture", status: "Active",
  wifi_current_name: "Fixture-Net", wifi_current_password: FAKE_CURRENT,
  wifi_change_requested: true, wifi_new_name: "Fixture-Net-New", wifi_new_password: FAKE_NEW,
};

test("visibility rule: New network shows only when change requested or new values exist", () => {
  assert.equal(shouldShowNewNetwork(null), false);
  assert.equal(shouldShowNewNetwork({}), false);
  assert.equal(shouldShowNewNetwork({ wifiChangeRequested: false, wifiNewName: null, wifiNewPassword: "  " }), false);
  assert.equal(shouldShowNewNetwork({ wifiChangeRequested: true }), true);
  assert.equal(shouldShowNewNetwork({ wifiNewName: "Fixture-Net-New" }), true);
  assert.equal(shouldShowNewNetwork({ wifiNewPassword: FAKE_NEW }), true);
  // Current-network values alone never reveal the New network section.
  assert.equal(shouldShowNewNetwork({ wifiCurrentName: "x", wifiCurrentPassword: FAKE_CURRENT }), false);
});

test("list mapping and MCP list exclude passwords; detail mapping and get_project include them", () => {
  const listed = mapProjectListRow(row);
  assert.equal("wifiCurrentPassword" in listed, false);
  assert.equal("wifiNewPassword" in listed, false);
  assert.equal("wifiCurrentName" in listed, false);
  assert.equal(listed.wifiChangeRequested, true);

  const detail = mapProjectDetailRow(row);
  assert.equal(detail.wifiCurrentName, "Fixture-Net");
  assert.equal(detail.wifiCurrentPassword, FAKE_CURRENT);
  assert.equal(detail.wifiChangeRequested, true);
  assert.equal(detail.wifiNewName, "Fixture-Net-New");
  assert.equal(detail.wifiNewPassword, FAKE_NEW);
  const empty = mapProjectDetailRow({ id: "x", name: "x", wifi_change_requested: null });
  for (const key of ["wifiCurrentName", "wifiCurrentPassword", "wifiNewName", "wifiNewPassword"] as const) assert.equal(empty[key], null);
  assert.equal(empty.wifiChangeRequested, false);

  // Even if a full row (with passwords) ever reached the MCP list projection,
  // the safe-field allowlist drops both password keys.
  const listOut = safeOutput([detail]) as any[];
  assert.equal(listOut[0].displayProjectName, row.name);
  assert.equal("scope_items" in listOut[0], false);
  assert.equal(JSON.stringify(listOut).includes("TEST-PW"), false);
  assert.equal(JSON.stringify(withProjectDetailFields("list_projects", [detail], { data: listOut })).includes("TEST-PW"), false);

  for (const tool of ["get_project", "create_project", "update_project"]) {
    const out = withProjectDetailFields(tool, detail, safeOutput(detail)) as Record<string, unknown>;
    for (const key of WIFI_FIELDS) assert.equal(out[key], (detail as any)[key], `${tool} ${key}`);
  }
  // Other tools never get the detail fields added back.
  assert.equal(JSON.stringify(withProjectDetailFields("list_items", detail, safeOutput(detail))).includes("TEST-PW"), false);
});

test("MCP update_project/create_project schemas accept WiFi fields, normalize blanks and stay strict", () => {
  const parsed = MCP_PROJECT_UPDATE_SCHEMA.parse({
    wifiCurrentName: "  Fixture-Net  ", wifiCurrentPassword: FAKE_CURRENT,
    wifiChangeRequested: true, wifiNewName: "", wifiNewPassword: null,
  });
  assert.equal(parsed.wifiCurrentName, "Fixture-Net");
  assert.equal(parsed.wifiCurrentPassword, FAKE_CURRENT);
  assert.equal(parsed.wifiChangeRequested, true);
  assert.equal(parsed.wifiNewName, null);
  assert.equal(parsed.wifiNewPassword, null);
  assert.equal(MCP_PROJECT_UPDATE_SCHEMA.safeParse({ wifiUnknown: "x" }).success, false);
  assert.equal(MCP_PROJECT_UPDATE_SCHEMA.safeParse({ wifiChangeRequested: "yes" }).success, false);
  assert.equal(MCP_PROJECT_UPDATE_SCHEMA.safeParse({ wifiNewName: "x".repeat(201) }).success, false);
  assert.equal(MCP_PROJECT_UPDATE_SCHEMA.safeParse({ wifiNewName: "x".repeat(200) }).success, true);
  assert.equal(MCP_PROJECT_CREATE_SCHEMA.safeParse({ name: "Fixture", wifiNewPassword: FAKE_NEW, wifiChangeRequested: false }).success, true);
  assert.equal(MCP_PROJECT_CREATE_SCHEMA.safeParse({ name: "Fixture", wifiChangeRequested: 1 }).success, false);
});

test("REST create/PATCH persist WiFi fields, normalize blanks, reject bad values, write no audit", async () => {
  const { handlers, auditLogs, writes } = projectRouteFixtures();
  async function invoke(method: string, path: string, body = {}, id?: string) {
    let status = 200;
    let data: any;
    const res: any = { status(code: number) { status = code; return res; }, json(value: any) { data = value; return res; } };
    await handlers.get(`${method} ${path}`)!({ body, params: { id }, user: { claims: { sub: "fixture-user" } } }, res);
    return { status, data };
  }
  const created = await invoke("post", "/api/projects", { name: "WiFi fixture", wifiCurrentName: "Fixture-Net", wifiCurrentPassword: FAKE_CURRENT });
  assert.equal(created.status, 201);
  assert.equal(created.data.wifiCurrentPassword, FAKE_CURRENT);
  assert.equal(created.data.wifiChangeRequested, false);
  assert.equal(created.data.wifiNewPassword, null);
  const id = created.data.id;
  const updated = await invoke("patch", "/api/projects/:id", { wifiChangeRequested: true, wifiNewName: " New-Net ", wifiNewPassword: FAKE_NEW, wifiCurrentName: "" }, id);
  assert.equal(updated.status, 200);
  assert.equal(updated.data.wifiChangeRequested, true);
  assert.equal(updated.data.wifiNewName, "New-Net");
  assert.equal(updated.data.wifiNewPassword, FAKE_NEW);
  assert.equal(updated.data.wifiCurrentName, null);
  assert.equal(updated.data.wifiCurrentPassword, FAKE_CURRENT);
  assert.deepEqual(Object.keys(writes.at(-1)!.data).sort(), ["wifiChangeRequested", "wifiCurrentName", "wifiNewName", "wifiNewPassword"]);
  for (const body of [{ wifiChangeRequested: "true" }, { wifiNewPassword: "x".repeat(201) }, { wifiCurrentName: 12 }]) {
    assert.equal((await invoke("patch", "/api/projects/:id", body, id)).status, 400);
    assert.equal((await invoke("post", "/api/projects", { name: "Bad", ...body })).status, 400);
  }
  assert.equal(auditLogs.length, 0);
});

test("dev request-log redaction is recursive, including arrays, and leaves other fields alone", () => {
  const body = {
    id: "p", wifiCurrentName: "Fixture-Net", wifiCurrentPassword: FAKE_CURRENT, wifiNewPassword: null,
    nested: { project: { wifiNewPassword: FAKE_NEW } },
    list: [{ wifiCurrentPassword: FAKE_CURRENT }, [{ wifiNewPassword: FAKE_NEW }], "text", 3],
  };
  const out = redactWifiSecrets(body);
  const text = JSON.stringify(out);
  assert.equal(text.includes("TEST-PW"), false);
  assert.equal(out.wifiCurrentPassword, "[redacted]");
  assert.equal(out.wifiNewPassword, null);
  assert.equal(out.nested.project.wifiNewPassword, "[redacted]");
  assert.equal((out.list[0] as any).wifiCurrentPassword, "[redacted]");
  assert.equal((out.list[1] as any)[0].wifiNewPassword, "[redacted]");
  assert.equal(out.wifiCurrentName, "Fixture-Net");
  assert.equal(body.wifiCurrentPassword, FAKE_CURRENT, "input is not mutated");
  // ProTech OS: the Replit request logger (which redacted WiFi secrets from captured bodies) is not carried
  // over, and the ProTech OS bridge never logs response bodies at all.
  const index = fs.readFileSync(new URL("../../../server/projects/index.ts", import.meta.url), "utf8");
  assert.equal(/capturedJsonResponse|res\.json = /.test(index), false);
});

test("CSV and Excel exports contain no WiFi fields", async () => {
  const text = fs.readFileSync(new URL("../../../server/projects/routes.ts", import.meta.url), "utf8");
  const source = ts.createSourceFile("routes.ts", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const handlers = new Map<string, any>();
  const project = { ...mapProjectDetailRow(row), name: "WiFi fixture" };
  const context = {
    XLSX, console, canSeeProjectPrices,
    storage: {
      async getProject() { return project; },
      async getItemsByProject() { return [{ group: "NETWORK", itemName: "Fixture router", qtyRequired: 1, comments: "fixture" }]; },
    },
  };
  (function visit(node: ts.Node) {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.expression.getText(source) === "app") {
      const first = node.arguments[0];
      if (first && ts.isStringLiteral(first) && first.text.startsWith("/api/projects/:id/export/")) {
        const callback = node.arguments[node.arguments.length - 1];
        const compiled = ts.transpileModule(`(${callback.getText(source)})`, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
        handlers.set(first.text, vm.runInNewContext(compiled, context));
      }
    }
    ts.forEachChild(node, visit);
  })(source);
  assert.equal(handlers.size, 2);
  for (const [path, handler] of handlers) {
    let sent: any;
    const res: any = { setHeader() {}, status() { return res; }, json(v: any) { sent = v; }, send(v: any) { sent = v; } };
    await handler({ params: { id: "fixture-wifi" } }, res);
    const content = path.endsWith("csv") ? String(sent) : XLSX.utils.sheet_to_csv(XLSX.read(sent).Sheets[XLSX.read(sent).SheetNames[0]]);
    assert.ok(content.includes("Fixture router"), `${path} produced the item row`);
    for (const value of [FAKE_CURRENT, FAKE_NEW, "Fixture-Net", "wifi", "WiFi"]) assert.equal(content.includes(value), false, `${path} leaked ${value.startsWith("TEST") ? "a password" : value}`);
  }
  // The client-side CSV export is items-only as well.
  const detail = fs.readFileSync(new URL("../../../client/src/pages/projects-app/pages/project-detail.tsx", import.meta.url), "utf8");
  const start = detail.indexOf("const exportToCSV = () => {");
  const body = detail.slice(start, detail.indexOf("\n  };", start));
  assert.ok(start > 0);
  assert.equal(/wifi/i.test(body), false);
});
