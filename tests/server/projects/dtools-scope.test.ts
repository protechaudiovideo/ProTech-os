import { test, describe, it, beforeAll as before, afterAll as after, beforeEach, afterEach } from "vitest";
import assert from "node:assert/strict";
import fs from "node:fs";
import { formatDToolsScope, decodeHtmlEntities } from "@shared/projects/dtools-scope-format";
import { DTOOLS_SCOPE_LOCKED_MESSAGE, DTOOLS_NOT_LINKED_MESSAGE } from "@shared/projects/dtools-scope-rules";
import { stripHtml } from "../../../server/projects/dtools";
import { preservesScopeWording } from "../../../server/projects/scope-formatting";
import { projectRouteFixtures, type ProjectRouteFixtureOptions } from "../../../server/projects/test-utils/project-route-fixtures";

// Realistic D-Tools Cloud scope HTML (structure taken from real imports).
const DTOOLS_HTML = [
  "<h2>Scope of Work &ndash; Smith Residence</h2>",
  "<p>Audio, Video &amp; Network, 12 Main St, Philadelphia PA 19147</p>",
  "<h3>Project Overview</h3>",
  "<p>ProTech will install the client&#39;s new   network.&nbsp; All work is tested.</p>",
  "<p><strong>Network &amp; Wi-Fi</strong></p>",
  "<ul><li>Install <strong>three</strong> access points</li><li><p>Run Cat6 to the rack</p></li></ul>",
  "<ol><li>Test all drops</li><li>Label every port</li></ol>",
  "<div>Line one<br>Line two<br/><br/>After the break</div>",
  "<p><strong>Outcome</strong>The client gets 100&#x25; coverage &#8212; <em>guaranteed</em>.</p>",
].join("");

const EXPECTED = [
  "Scope of Work – Smith Residence",
  "",
  "Audio, Video & Network, 12 Main St, Philadelphia PA 19147",
  "",
  "Project Overview",
  "",
  "ProTech will install the client's new network. All work is tested.",
  "",
  "Network & Wi-Fi",
  "",
  "- Install three access points",
  "- Run Cat6 to the rack",
  "- Test all drops",
  "- Label every port",
  "",
  "Line one",
  "Line two",
  "",
  "After the break",
  "",
  "Outcome",
  "",
  "The client gets 100% coverage — guaranteed.",
].join("\n");

function words(text: string) {
  return text.replace(/^- /gm, "").split(/\s+/).filter(Boolean);
}

test("formatDToolsScope turns realistic D-Tools HTML into exact plain text", () => {
  assert.equal(formatDToolsScope(DTOOLS_HTML), EXPECTED);
});

test("formatDToolsScope output has no markdown or HTML and is idempotent", () => {
  const out = formatDToolsScope(DTOOLS_HTML)!;
  assert.doesNotMatch(out, /<[^>]+>/);
  assert.doesNotMatch(out, /\*\*|`|^#/m);
  assert.doesNotMatch(out, /&[a-z#0-9]+;/i);
  assert.doesNotMatch(out, /\n{3,}| +\n| {2,}/);
  assert.equal(formatDToolsScope(out), out);
  for (const sample of [
    "**Heading**\n\n\n* item one\n*   item two\n# Title\ntext   with   spaces   ",
    "Scope of Work – X\n1. Security Camera System\nInstall cameras.\n1. Outcome\nDone.",
  ]) {
    const once = formatDToolsScope(sample)!;
    assert.equal(formatDToolsScope(once), once);
    assert.doesNotMatch(once, /\*\*|`|^#/m);
  }
});

test("formatDToolsScope keeps every word, number and punctuation mark in order", () => {
  const out = formatDToolsScope(DTOOLS_HTML)!;
  const source = decodeHtmlEntities(DTOOLS_HTML.replace(/<[^>]+>/g, ""));
  // Same characters in the same order once whitespace and bullet markers are ignored.
  assert.equal(words(out).join(""), source.replace(/\s+/g, ""));
  assert.equal(preservesScopeWording(DTOOLS_HTML, out), true);
});

test("formatDToolsScope handles headings, entities, empty input and plain text", () => {
  assert.equal(formatDToolsScope(null), null);
  assert.equal(formatDToolsScope(""), null);
  assert.equal(formatDToolsScope("  <p>&nbsp;</p> "), null);
  assert.equal(formatDToolsScope("<h1>A</h1><h4>B</h4>text"), "A\n\nB\n\ntext");
  assert.equal(formatDToolsScope("Tom &amp; Jerry&#39;s &quot;den&quot; &lt;5&gt;"), "Tom & Jerry's \"den\" <5>");
  assert.equal(formatDToolsScope("Plain line one\nPlain line two"), "Plain line one\nPlain line two");
  // A label ending in ":" stays inline with its text.
  assert.equal(formatDToolsScope("<p><strong>Note:</strong> Bring ladder</p>"), "Note: Bring ladder");
  // stripHtml (used by the import) delegates to the same formatter.
  assert.equal(stripHtml(DTOOLS_HTML), EXPECTED);
});

async function setup(options: ProjectRouteFixtureOptions = {}) {
  const fixtures = projectRouteFixtures(options);
  async function invoke(method: string, path: string, body: unknown = {}, id?: string) {
    let status = 200;
    let data: any;
    const res: any = { status(code: number) { status = code; return res; }, json(value: any) { data = value; return res; } };
    await fixtures.handlers.get(`${method} ${path}`)!({ body, params: { id }, user: { id: "u1", firstName: "Test", lastName: "Admin" } }, res);
    return { status, data };
  }
  fixtures.records.set("linked", { id: "linked", name: "Linked", dtoolsProjectId: "dt-1", scopeOfWork: "Old made-up scope", notes: "keep", status: "Active" });
  fixtures.records.set("plain", { id: "plain", name: "Plain", dtoolsProjectId: null, scopeOfWork: "Hand written", status: "Active" });
  return { ...fixtures, invoke };
}

test("refresh writes only scopeOfWork from mocked D-Tools and records an audit entry", async () => {
  const f = await setup({ fetchDToolsProjectDetail: async (id) => ({ id, scopeOfWork: DTOOLS_HTML, items: [], name: "Changed in D-Tools" }) });
  const r = await f.invoke("post", "/api/projects/:id/refresh-scope-from-dtools", {}, "linked");
  assert.equal(r.status, 200);
  assert.deepEqual({ ...r.data, message: undefined }, { projectId: "linked", changed: true, oldLength: 17, newLength: EXPECTED.length, message: undefined });
  assert.deepEqual(f.writes, [{ op: "setProjectScopeOfWork", id: "linked", data: { scopeOfWork: EXPECTED } }]);
  assert.deepEqual(f.dtoolsCalls, ["dt-1"]);
  const row = f.records.get("linked")!;
  assert.equal(row.scopeOfWork, EXPECTED);
  assert.equal(row.name, "Linked");
  assert.equal(row.notes, "keep");
  assert.equal(f.auditLogs.length, 1);
  assert.equal(f.auditLogs[0].action, "scope_refresh_dtools");
  // Running it again is a no-op write-wise.
  const again = await f.invoke("post", "/api/projects/:id/refresh-scope-from-dtools", {}, "linked");
  assert.equal(again.data.changed, false);
  assert.equal(f.writes.length, 1);
});

test("refresh with an empty D-Tools scope leaves the stored scope unchanged", async () => {
  for (const empty of [null, "", "<p>&nbsp;</p>"]) {
    const f = await setup({ fetchDToolsProjectDetail: async (id) => ({ id, scopeOfWork: empty, items: [] }) });
    const r = await f.invoke("post", "/api/projects/:id/refresh-scope-from-dtools", {}, "linked");
    assert.equal(r.status, 200);
    assert.equal(r.data.changed, false);
    assert.match(r.data.message, /no scope of work/i);
    assert.equal(f.writes.length, 0);
    assert.equal(f.records.get("linked")!.scopeOfWork, "Old made-up scope");
  }
});

test("refresh on an unlinked project returns 400 and never calls D-Tools", async () => {
  const f = await setup({ fetchDToolsProjectDetail: async () => { throw new Error("must not be called"); } });
  const r = await f.invoke("post", "/api/projects/:id/refresh-scope-from-dtools", {}, "plain");
  assert.equal(r.status, 400);
  assert.equal(r.data.message, DTOOLS_NOT_LINKED_MESSAGE);
  assert.equal(f.dtoolsCalls.length, 0);
  assert.equal(f.writes.length, 0);
  assert.equal((await f.invoke("post", "/api/projects/:id/refresh-scope-from-dtools", {}, "missing")).status, 404);
});

test("PATCH blocks a changed scope on D-Tools projects but allows the same value and other fields", async () => {
  const f = await setup();
  const blocked = await f.invoke("patch", "/api/projects/:id", { scopeOfWork: "Freehand rewrite" }, "linked");
  assert.equal(blocked.status, 400);
  assert.equal(blocked.data.message, DTOOLS_SCOPE_LOCKED_MESSAGE);
  assert.equal(blocked.data.code, "dtools_scope_locked");
  assert.equal((await f.invoke("patch", "/api/projects/:id", { scopeOfWork: null }, "linked")).status, 400);
  assert.equal(f.writes.length, 0);
  assert.equal(f.records.get("linked")!.scopeOfWork, "Old made-up scope");

  const same = await f.invoke("patch", "/api/projects/:id", { scopeOfWork: "Old made-up scope", notes: "new note" }, "linked");
  assert.equal(same.status, 200);
  assert.equal(same.data.notes, "new note");
  assert.equal(same.data.scopeOfWork, "Old made-up scope");
  const other = await f.invoke("patch", "/api/projects/:id", { clientName: "Someone" }, "linked");
  assert.equal(other.status, 200);
  assert.equal(other.data.clientName, "Someone");

  const plain = await f.invoke("patch", "/api/projects/:id", { scopeOfWork: "Edited by hand" }, "plain");
  assert.equal(plain.status, 200);
  assert.equal(plain.data.scopeOfWork, "Edited by hand");
});

test("format-scope is deterministic and makes no AI call", async () => {
  const routes = fs.readFileSync(new URL("../../../server/projects/routes.ts", import.meta.url), "utf8");
  const start = routes.indexOf('app.post("/api/projects/:id/format-scope"');
  const body = routes.slice(start, routes.indexOf("app.post(", start + 10));
  assert.doesNotMatch(body, /openai|OpenAI|chat\.completions|AI_INTEGRATIONS/);
  // The handler runs in a context with no OpenAI client or network access.
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => { throw new Error("network call during format-scope"); }) as any;
  try {
    const f = await setup();
    const r = await f.invoke("post", "/api/projects/:id/format-scope", { scope: DTOOLS_HTML }, "plain");
    assert.equal(r.status, 200);
    assert.deepEqual(Object.keys(r.data), ["formatted"]);
    assert.equal(r.data.formatted, EXPECTED);
    assert.equal((await f.invoke("post", "/api/projects/:id/format-scope", { scope: "  " }, "plain")).status, 400);
  } finally {
    globalThis.fetch = realFetch;
  }
});
