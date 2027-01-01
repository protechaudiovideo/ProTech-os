import { distinctProjectLabels } from '@shared/project-display';
import { mapProjectDetailRow, mapProjectListRow, mappedProjectName } from '../../../server/projects/project-row-mapping';
import { test, describe, it, beforeAll as before, afterAll as after, beforeEach, afterEach } from "vitest";
import assert from "node:assert/strict";
import { projectRouteFixtures } from "../../../server/projects/test-utils/project-route-fixtures";

test("actual project create/get/update callbacks preserve the three existing contact fields", async () => {
  const { handlers } = projectRouteFixtures();
  async function invoke(method: string, path: string, body = {}, id?: string) {
    let status = 200;
    let data: any;
    const res: any = { status(code: number) { status = code; return res; }, json(value: any) { data = value; return res; } };
    await handlers.get(`${method} ${path}`)!({ body, params: { id }, user: { claims: { sub: "fixture-user" } } }, res);
    return { status, data };
  }
  const contact = { clientName: "Fixture Contact", clientPhone: "+1 (202) 555-0101 ext 5", clientEmail: "fixture@example.invalid" };
  const created = await invoke("post", "/api/projects", { name: "Fixture project", ...contact, notes: "unchanged" });
  assert.equal(created.status, 201);
  for (const [key, value] of Object.entries(contact)) assert.equal(created.data[key], value);
  const id = created.data.id;
  const read = await invoke("get", "/api/projects/:id", {}, id);
  for (const [key, value] of Object.entries(contact)) assert.equal(read.data[key], value);
  const updated = await invoke("patch", "/api/projects/:id", { clientPhone: "555-0102", clientEmail: "new@example.invalid" }, id);
  assert.equal(updated.data.clientName, contact.clientName);
  assert.equal(updated.data.clientPhone, "555-0102");
  assert.equal(updated.data.clientEmail, "new@example.invalid");
  assert.equal(updated.data.notes, "unchanged");
  assert.equal(updated.data.status, "Active");
  const cleared = await invoke("patch", "/api/projects/:id", { clientName: null, clientPhone: null, clientEmail: null }, id);
  for (const key of Object.keys(contact)) assert.equal(cleared.data[key], null);
  const optional = await invoke("post", "/api/projects", { name: "No contact fixture" });
  for (const key of Object.keys(contact)) assert.equal(optional.data[key], null);
  for (const [key, max] of [["clientName", 255], ["clientPhone", 50], ["clientEmail", 255]] as const) {
    for (const value of [12, "x".repeat(max + 1)]) {
      assert.equal((await invoke("post", "/api/projects", { name: "Invalid fixture", [key]: value })).status, 400);
      assert.equal((await invoke("patch", "/api/projects/:id", { [key]: value }, id)).status, 400);
    }
  }
  assert.equal((await invoke("patch", "/api/projects/:id", { clientPhone: "valid" }, "missing")).status, 404);
});

test('dashboard names keep commercial contacts separate from the business and leave project records intact', () => {
  const base = { name: 'AV upgrade', client_name: 'Bistro' };
  const client = { kind: 'commercial', company: 'Bistro', contact: 'Alex Lee' };
  const linked = mapProjectListRow({ ...base, linked_client: client });
  assert.equal(linked.displayClientName, 'Alex Lee');
  assert.equal(linked.commercialName, 'Bistro');
  assert.equal(linked.clientName, 'Bistro');
  assert.equal(linked.name, 'AV upgrade');
  assert.equal(mapProjectListRow(base).commercialName, null);
  const home = mapProjectListRow({ linked_client: { ...client, kind: 'residential', display: 'Taylor' } });
  assert.equal(home.displayClientName, 'Taylor');
  assert.equal(home.commercialName, null);
  const stale = { core_project_id: 'id', client_name: 'Old name', site_address: '1 Previous St' };
  const resolved = mapProjectListRow({ ...stale, linked_client: { display: 'Current client', address: '9 Current St' } });
  assert.equal(resolved.displayClientName, 'Current client');
  assert.equal(resolved.displaySiteAddress, '9 Current St');
  assert.equal(resolved.siteAddress, '1 Previous St');
  assert.equal(mapProjectListRow(stale).displaySiteAddress, null);
});

test('display scopes keep explicit work first and suggest only known trades for number-only names', () => {
  const base = { name: 'Alex Morgan #P-89', client_name: 'Alex Morgan', scope_systems: ['Audio & Video', 'Lighting'] };
  assert.equal(mappedProjectName(base), 'Audio, video, & lighting installation');
  assert.equal(mappedProjectName({ ...base, name: 'Alex Morgan — Theater upgrade P-89' }), 'Theater upgrade');
  assert.equal(mappedProjectName({ ...base, linked_client: { jobName: 'Alex Morgan (Prewire)' } }), 'Prewire');
  const generic = { ...base, scope_systems: ['Sundries'] };
  const project = mapProjectListRow({ ...generic, scope_items: ['Outdoor speakers', 'Private item description'] });
  assert.equal(project.displayProjectName, 'Audio installation');
  assert.equal(project.name, base.name);
  assert.equal('scope_items' in project, false);
  assert.equal(mappedProjectName({ ...generic, project_date: '2026-10-10' }), 'Project · Oct 10, 2026');
});

test('field history maps its own relationship without becoming an active equipment list', () => {
  for (const map of [mapProjectListRow, mapProjectDetailRow]) {
    const field = map({ id: 'old', name: 'Field copy', history_of_id: 'plan', history_job_id: 'job' });
    assert.equal(field.historyOfId, 'plan');
    assert.equal(field.historyJobId, 'job');
    assert.equal(field.coreProjectId, null);
    assert.equal(map({ id: 'plan', name: 'Plan', core_project_id: 'job' }).historyOfId, null);
  }
});

test('colliding scopes remain distinct with same-day or missing dates and separate clients', () => {
  const label = 'Video installation';
  const labels = distinctProjectLabels([
    { id: 'second', label, group: 'a', createdAt: '2026-04-07T18:00:00Z' },
    { id: 'first', label, group: 'a', createdAt: '2026-04-07T12:00:00Z' },
    { id: 'other', label, group: 'b', createdAt: '2026-04-07T12:00:00Z' },
    { id: 'x', label, group: 'a' }, { id: 'y', label, group: 'a' },
  ]);
  assert.equal(labels.get('first'), 'Video installation · Apr 7, 2026 · Project 1');
  assert.equal(labels.get('second'), 'Video installation · Apr 7, 2026 · Project 2');
  assert.equal(labels.get('other'), label);
  assert.notEqual(labels.get('x'), labels.get('y'));
  assert.equal(mappedProjectName({ name: 'Site needs review', scope_items: ['Projection Screens'] }), label);
});
