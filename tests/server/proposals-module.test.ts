// Proposals (Fieldline) inside ProTech OS: what the bridge adds on top of Fieldline's own tests
// (tests/server/proposals/*): ProTech OS sign-in and roles, the same-origin rule, CRM customer links,
// the customer timeline, uploaded images and the proposals_* tools on the one MCP endpoint.
import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { eq, sql } from 'drizzle-orm';
import { contacts, customers, matchReviews, properties, timelineEvents } from '@shared/schema';
import { setProposalsContext } from '../../server/proposals';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

beforeEach(async () => {
  await resetDb();
  setProposalsContext(undefined); // the cached tenant row was truncated
});

const saveClient = (a: Awaited<ReturnType<typeof loggedIn>>, revision: number, client: Record<string, string>) =>
  a.post('/api/proposals/workspace').send({ command: { type: 'client.save', client }, revision });

describe('Proposals module access', () => {
  it('follows the ProTech OS role levels', async () => {
    await createUser({ email: 'admin@example.com', role: 'admin' });
    await createUser({ email: 'pm@example.com', role: 'project_manager' }); // proposals: edit
    await createUser({ email: 'va@example.com', role: 'virtual_assistant' }); // proposals: view
    await createUser({ email: 'tech@example.com', role: 'technician' }); // proposals: none

    expect((await request(app).get('/api/proposals/workspace')).status).toBe(401);
    const tech = await loggedIn('tech@example.com');
    expect((await tech.get('/api/proposals/workspace')).status).toBe(403);

    const va = await loggedIn('va@example.com');
    const ws = await va.get('/api/proposals/workspace');
    expect(ws.status).toBe(200);
    expect(ws.body.company.name).toBe('ProTech Audio & Video');
    expect((await saveClient(va, ws.body.revision, { name: 'Viewer Client' })).status).toBe(403);

    const pm = await loggedIn('pm@example.com');
    const saved = await saveClient(pm, ws.body.revision, { name: 'Editor Client' });
    expect(saved.status).toBe(200);
    // Company settings need manage.
    const company = { name: 'ProTech Audio & Video', email: '', phone: '', address: '', logoUrl: '', accentColor: '', tagline: '', website: '' };
    const byPm = await pm.post('/api/proposals/workspace').send({ command: { type: 'company.save', company }, revision: saved.body.revision });
    expect(byPm.status).toBe(403);
    const admin = await loggedIn('admin@example.com');
    const byAdmin = await admin.post('/api/proposals/workspace').send({ command: { type: 'company.save', company: { ...company, tagline: 'Home technology' } }, revision: saved.body.revision });
    expect(byAdmin.status).toBe(200);

    const state = await pm.get('/api/proposals/auth/state');
    expect(state.body).toMatchObject({ authenticated: true });
    // One workspace: no setup or sign-up state (cut list A6).
    expect(state.body).not.toHaveProperty('setupRequired');
    expect(state.body).not.toHaveProperty('signupAllowed');
  });

  it('D-01: admins manage labor rates; the team manages payment options and service plans', async () => {
    await createUser({ email: 'admin@example.com', role: 'admin' });
    await createUser({ email: 'pm@example.com', role: 'project_manager' }); // proposals: edit
    const pm = await loggedIn('pm@example.com');
    const rev = async () => (await pm.get('/api/proposals/workspace')).body.revision;
    const save = (a: typeof pm, item: object, revision: number) => a.post('/api/proposals/workspace').send({ command: { type: 'library.save', item }, revision });
    expect((await save(pm, { kind: 'labor_rate', name: 'Standard', data: { rateCents: 29_500 } }, await rev())).status).toBe(403);
    expect((await save(pm, { kind: 'service_plan', name: 'Priority', data: { monthlyCents: 9_900, annualCents: 99_000 } }, await rev())).status).toBe(200);
    const admin = await loggedIn('admin@example.com');
    const made = await save(admin, { kind: 'labor_rate', name: 'Standard', data: { rateCents: 29_500 } }, await rev());
    expect(made.status).toBe(200);
    const retire = await pm.post('/api/proposals/workspace').send({ command: { type: 'library.retire', itemId: made.body.selectedId, kind: 'labor_rate', retired: true }, revision: await rev() });
    expect(retire.status).toBe(403);
  });

  it('refuses cross-origin writes before they reach Fieldline', async () => {
    await createUser({ email: 'pm@example.com', role: 'project_manager' });
    const pm = await loggedIn('pm@example.com');
    const ws = await pm.get('/api/proposals/workspace');
    const cross = await pm.raw.post('/api/proposals/workspace').set('Origin', 'https://evil.example').send({ command: { type: 'client.save', client: { name: 'X' } }, revision: ws.body.revision });
    expect(cross.status).toBe(403);
    for (const path of ['/api/proposals/payments', '/api/proposals/quickbooks/connect']) {
      expect((await pm.raw.post(path).set('Origin', 'https://evil.example').send({})).status).toBe(403);
    }
  });
});

describe('Proposals and the CRM', () => {
  it('links each client to a CRM customer: matched, created, or sent to the review list', async () => {
    await createUser({ email: 'pm@example.com', role: 'project_manager' });
    const [existing] = await db.insert(customers).values({ displayName: 'Jordan Smith', email: 'jordan@example.com' }).returning();
    await db.insert(customers).values([{ displayName: 'Twin A', phone: '267-555-0199' }, { displayName: 'Twin B', phone: '(267) 555-0199' }]);
    const pm = await loggedIn('pm@example.com');
    let rev = (await pm.get('/api/proposals/workspace')).body.revision;

    rev = (await saveClient(pm, rev, { name: 'Smith Residence', email: 'JORDAN@example.com' })).body.revision;
    rev = (await saveClient(pm, rev, { name: 'New Family', contact: 'Alex New', email: 'new@example.com', phone: '610-555-0101', address: '12 Oak Lane, Doylestown PA' })).body.revision;
    const last = await saveClient(pm, rev, { name: 'Twin Household', phone: '+1 267 555 0199' });
    expect(last.status).toBe(200);

    const { rows } = await db.execute<{ name: string; customer_id: string | null }>(
      // eslint-disable-next-line drizzle/enforce-delete-with-where
      (await import('drizzle-orm')).sql`select name, customer_id from proposals.clients order by name`,
    );
    const byName = Object.fromEntries(rows.map((r) => [r.name, r.customer_id]));
    expect(byName['Smith Residence']).toBe(existing!.id);

    const created = byName['New Family']!;
    const [c] = await db.select().from(customers).where(eq(customers.id, created));
    expect(c).toMatchObject({ displayName: 'New Family', email: 'new@example.com', source: 'proposals' });
    expect((await db.select().from(contacts).where(eq(contacts.customerId, created))).map((x) => x.name)).toEqual(['Alex New']);
    expect((await db.select().from(properties).where(eq(properties.customerId, created))).map((x) => x.address1)).toEqual(['12 Oak Lane, Doylestown PA']);

    expect(byName['Twin Household']).toBeNull();
    const [review] = await db.select().from(matchReviews).where(eq(matchReviews.source, 'proposals'));
    expect(review).toMatchObject({ reason: 'several_matches', status: 'pending', label: 'Proposals client: Twin Household' });

    // Ben picks a customer on the review list; the next save links the client.
    const [twinA] = await db.select().from(customers).where(eq(customers.displayName, 'Twin A'));
    await db.update(matchReviews).set({ status: 'resolved', outcome: 'attached', resolvedCustomerId: twinA!.id }).where(eq(matchReviews.id, review!.id));
    await saveClient(pm, last.body.revision, { name: 'Another Client' });
    const after = await db.execute<{ customer_id: string | null }>((await import('drizzle-orm')).sql`select customer_id from proposals.clients where name = 'Twin Household'`);
    expect(after.rows[0]!.customer_id).toBe(twinA!.id);
  });

  it('puts saved copies and recorded approvals on the customer timeline', async () => {
    await createUser({ email: 'pm@example.com', role: 'project_manager', name: 'Pat Manager' });
    const pm = await loggedIn('pm@example.com');
    const run = async (command: object) => {
      const revision = (await pm.get('/api/proposals/workspace')).body.revision;
      const r = await pm.post('/api/proposals/workspace').send({ command, revision });
      expect(r.status).toBe(200);
      return r.body.selectedId as string;
    };
    const clientId = await run({ type: 'client.save', client: { name: 'Timeline Family', email: 'timeline@example.com' } });
    const opportunityId = await run({ type: 'opportunity.create', clientId, name: 'Theater' });
    const quoteId = await run({ type: 'quote.create', opportunityId });
    await run({ type: 'quote.save', quoteId, patch: { lines: [{ id: 'l1', kind: 'allowance', name: 'Screen allowance', quantity: 1, priceCents: 50_000, location: 'Theater' }] } });
    const list = await pm.get(`/api/proposals/proposals?quoteId=${quoteId}`);
    const fp = list.body.current.fingerprint;
    const owner = await loggedIn((await createUser({ email: 'release@example.test', role: 'admin', name: 'Pat Owner' })).email);
    const presented = await owner.post('/api/proposals/proposals').send({ quoteId, expectedFingerprint: fp, action: 'present' });
    expect(presented.status).toBe(201);
    const accepted = await owner.post(`/api/proposals/proposals/${presented.body.publication.id}/accept`).send({ expectedFingerprint: fp, approverName: 'Sam Timeline', note: 'Approved by phone', acknowledgeOffline: true });
    expect(accepted.status).toBe(200);

    const [customer] = await db.select().from(customers).where(eq(customers.email, 'timeline@example.com'));
    const events = await db.select().from(timelineEvents).where(eq(timelineEvents.customerId, customer!.id));
    // The "Proposal accepted" automation (AUT-010) then sets the job up, which the timeline records too.
    // Payments (PAY) then issues the deposit invoice, which the timeline records under money.
    const proposalEvents = events.filter((e) => e.module === 'proposals');
    expect(proposalEvents.map((e) => e.title).sort()).toEqual(['Proposal Q-1001 v1 accepted: job created', 'Proposal Q-1001 v1 approved', 'Proposal Q-1001 v1: fixed copy saved']);
    // The deposit invoice's own entry (money) is written by its listener and may land a moment later: at most one.
    expect(events.filter((e) => e.module !== 'proposals').every((e) => /^Invoice INV-\d+: Deposit/.test(e.title))).toBe(true);
    expect(events.find((e) => e.title.endsWith('approved'))!.body).toBe('Approval reported by Sam Timeline, recorded by Pat Owner.');
    expect(proposalEvents.every((e) => e.kind === (e.title.endsWith('job created') ? 'project' : 'proposal'))).toBe(true);
  });
});

describe('Proposals images and bot tools', () => {
  it('serves uploaded images at the stored /api/assets path to signed-in users with Proposals access', async () => {
    await createUser({ email: 'pm@example.com', role: 'project_manager' });
    await createUser({ email: 'tech@example.com', role: 'technician' });
    const pm = await loggedIn('pm@example.com');
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4b80000000049454e44ae426082', 'hex');
    const up = await pm.post('/api/proposals/assets').attach('file', png, { filename: 'dot.png', contentType: 'image/png' });
    expect(up.status).toBe(201);
    expect(up.body.url).toMatch(/^\/api\/assets\//);
    const got = await pm.get(up.body.url);
    expect(got.status).toBe(200);
    expect(got.headers['content-type']).toBe('image/png');
    const tech = await loggedIn('tech@example.com');
    expect((await tech.get(up.body.url)).status).toBe(403);
    expect((await request(app).get(up.body.url)).status).toBe(401);
  });

  it('offers Fieldline’s agent tools as proposals_* tools to tokens with the proposals scope', async () => {
    await createUser({ email: 'admin@example.com', role: 'admin' });
    const bot = await createUser({ email: 'grok@example.com', role: 'project_manager', name: 'GrokBot' });
    const admin = await loggedIn('admin@example.com');
    const mint = async (scopes: string[]) => (await admin.post('/api/admin/tokens').send({ name: 'GrokBot', userId: bot.id, scopes })).body.token as string;

    const reader = await mint(['proposals:read']);
    const list = await request(app).get('/api/agent/tools').set('Authorization', `Bearer ${reader}`);
    const names = (list.body as Array<{ name: string }>).map((t) => t.name).sort();
    expect(names).toEqual([
      'proposals_assets', 'proposals_catalog', 'proposals_catalog_export',
      'proposals_catalog_import_preview', 'proposals_catalog_imports', 'proposals_catalog_library',
      'proposals_catalog_product', 'proposals_change_order_links', 'proposals_handoff',
      'proposals_history', 'proposals_labor_plan', 'proposals_payment_schedule', 'proposals_pricing_check',
      'proposals_proposal', 'proposals_quote_stock', 'proposals_service_offers', 'proposals_sharing_status', 'proposals_snapshot',
      'proposals_transcript', 'proposals_workspace',
    ]);
    const ws = await request(app).post('/api/agent/tools/proposals_workspace').set('Authorization', `Bearer ${reader}`).send({});
    expect(ws.status).toBe(200);
    expect(ws.body.result.company.name).toBe('ProTech Audio & Video');
    await db.execute(sql`insert into proposals.products
      (id,tenant_id,name,sku,manufacturer,sku_norm,manufacturer_norm,search_text,pricing_status,price_cents,created_at,updated_at)
      values ('pr_bond','protech','Control4 Bond Bridge Driver','Bond Bridge Driver','Control4','bond bridge driver','control4','control4 bond bridge driver','verified',4500,'test','test')`);
    const lookup = await request(app).post('/api/agent/tools/proposals_catalog')
      .set('Authorization','Bearer '+reader).send({query:'Bond Bridge Driver'}).expect(200);
    const detail = await request(app).post('/api/agent/tools/proposals_catalog_product')
      .set('Authorization','Bearer '+reader).send({productId:'pr_bond'}).expect(200);
    const deviceLabor = {installMinutes:0,programmingMinutes:60};
    expect(lookup.body.result.products).toContainEqual(expect.objectContaining({laborHoursPerUnit:1,deviceLabor:expect.objectContaining(deviceLabor)}));
    expect(detail.body.result).toMatchObject({laborHours:1,deviceLabor});
    expect((await request(app).post('/api/agent/tools/proposals_create_client').set('Authorization', `Bearer ${reader}`).send({})).status).toBe(403);

    const writer = await mint(['proposals:write']);
    const writes = await request(app).get('/api/agent/tools').set('Authorization', `Bearer ${writer}`);
    expect((writes.body as Array<{ name: string }>).map((t) => t.name)).toContain('proposals_draft_proposal');
    const offers = await request(app).post('/api/agent/tools/proposals_service_offers').set('Authorization', 'Bearer ' + reader).send({ totalCents: 1_000_000 }).expect(200);
    expect(offers.body.result.support.map((p: {name: string}) => p.name)).toEqual(['Priority', 'Proactive', 'Signature']);
    await request(app).post('/api/agent/tools/proposals_edit_proposal').set('Authorization', 'Bearer ' + writer)
      .send({ quoteId: 'invalid', requestId: 'reject-edited-plan', revision: 1, supportPlans: [{ name: 'Edited' }] }).expect(400);
    const created = await request(app)
      .post('/api/agent/tools/proposals_create_client')
      .set('Authorization', `Bearer ${writer}`)
      .send({ revision: ws.body.result.revision, requestId: 'grok-create-client-0001', name: 'Bot Client' });
    expect(created.status).toBe(200);

    const source = {
      revision: created.body.result.revision, requestId: 'catalog-source-edit', productId: 'pr_bond',
      supplier: 'SnapAV', updatedAt: 'test', sourceUrl: 'https://example.org/bond',
    };
    const setSource = (token: string, fields: object) => request(app).post('/api/agent/tools/proposals_set_catalog_source')
      .set('Authorization', 'Bearer ' + token).send(fields);
    await setSource(reader, source).expect(403);
    await setSource(writer, { ...source, sourceUrl: 'http://example.org' }).expect(400);
    const saved = await setSource(writer, source).expect(200);
    await setSource(writer, { ...source, revision: saved.body.result.revision, requestId: 'catalog-stale-edit' }).expect(409);
    const reread = await request(app).post('/api/agent/tools/proposals_catalog')
      .set('Authorization', 'Bearer ' + reader).send({ query: 'SnapAV' }).expect(200);
    expect(reread.body.result.products[0]).toMatchObject({ supplier: source.supplier, sourceUrl: source.sourceUrl, priceCents: 4500 });
    const setActive = (token: string, fields: object) => request(app).post('/api/agent/tools/proposals_set_catalog_active')
      .set('Authorization', 'Bearer ' + token).send(fields);
    const retirement = {
      productId: source.productId, updatedAt: reread.body.result.products[0].updatedAt,
      requestId: 'catalog-retire-item', isActive: false, revision: saved.body.result.revision,
    };
    await setActive(reader, retirement).expect(403);
    await setActive(writer, { ...retirement, updatedAt: 'stale' }).expect(409);
    const hidden = await setActive(writer, retirement).expect(200);
    expect((await setActive(writer, retirement).expect(200)).body.result.replayed).toBe(true);
    const readTool = (name: string, fields: object) => request(app).post('/api/agent/tools/proposals_' + name)
      .set('Authorization', 'Bearer ' + reader).send(fields).expect(200);
    expect((await readTool('catalog', { query: 'SnapAV', includeUnpriced: true })).body.result.products).toEqual([]);
    const archived = (await readTool('catalog_product', { productId: source.productId })).body.result;
    expect(archived).toMatchObject({ isActive: false, priceCents: 4500, sourceUrl: source.sourceUrl, supplier: source.supplier });
    await setActive(writer, { ...retirement, requestId: 'catalog-restore-item', isActive: true,
      updatedAt: archived.updatedAt, revision: hidden.body.result.revision }).expect(200);
    expect((await readTool('catalog', { query: 'SnapAV' })).body.result.products[0].id).toBe(source.productId);
  });
});
