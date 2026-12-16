import { test, describe, it, beforeAll as before, afterAll as after, beforeEach, afterEach } from "vitest";
import assert from "node:assert/strict";
import {
  fetchDToolsProjectDetail,
  fetchDToolsProjects,
} from "../../../server/projects/dtools";

test("enumerates every GetProjects page using totalProjects", async () => {
  const originalFetch = globalThis.fetch;
  const originalApiKey = process.env.DTOOLS_API_KEY;
  process.env.DTOOLS_API_KEY = "fixture-key";
  const calls: URL[] = [];
  globalThis.fetch = async (input: string | URL | Request) => {
    const requestUrl = new URL(String(input));
    const page = Number(requestUrl.searchParams.get("page"));
    calls.push(requestUrl);
    const rows = page === 1
      ? [{ id: "project-1" }, { id: "project-2" }]
      : [{ id: "project-3" }];
    return new Response(JSON.stringify({ projects: rows, totalProjects: 3 }), { status: 200 });
  };
  try {
    const projects = await fetchDToolsProjects();
    assert.deepEqual(projects.map(row => row.id), ["project-1", "project-2", "project-3"]);
    assert.deepEqual(calls.map(url => url.searchParams.get("page")), ["1", "2"]);
    assert.ok(calls.every(url => url.searchParams.get("includeTotalCount") === "true"));
    assert.ok(calls.every(url => url.searchParams.get("pageSize") === "100"));
  } finally {
    globalThis.fetch = originalFetch;
    if (originalApiKey === undefined) delete process.env.DTOOLS_API_KEY;
    else process.env.DTOOLS_API_KEY = originalApiKey;
  }
});

test("fails closed on malformed list and detail payloads", async () => {
  const originalFetch = globalThis.fetch;
  const originalApiKey = process.env.DTOOLS_API_KEY;
  process.env.DTOOLS_API_KEY = "fixture-key";
  try {
    globalThis.fetch = async () => new Response(JSON.stringify({ projects: null, totalProjects: 0 }), { status: 200 });
    await assert.rejects(fetchDToolsProjects(), /malformed projects array/);

    globalThis.fetch = async (input: string | URL | Request) => {
      const page = Number(new URL(String(input)).searchParams.get("page"));
      return new Response(JSON.stringify({
        projects: page === 1 ? [{ id: "project-1" }] : [],
        totalProjects: 2,
      }), { status: 200 });
    };
    await assert.rejects(fetchDToolsProjects(), /pagination ended/);

    globalThis.fetch = async () => new Response(JSON.stringify({
      id: "project-1",
      items: null,
    }), { status: 200 });
    await assert.rejects(fetchDToolsProjectDetail("project-1"), /no valid items array/);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalApiKey === undefined) delete process.env.DTOOLS_API_KEY;
    else process.env.DTOOLS_API_KEY = originalApiKey;
  }
});
