// Today, the approvals inbox, the notification feed and federated search (docs/features/today-inbox.md, TOD-xxx).
// No network: Mission Control answers are held (OUTBOUND_ENABLED off), push is not configured.
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import {
  apiTokens, customers, inboxItems, matchReviews, mcAnswered, notifications, projects as coreProjects, properties, signDocuments, intakes,
} from '@shared/schema';
import { projects as pmProjects, items as pmItems } from '@shared/schema/projects';
import { folders, items as invItems, locations } from '@shared/schema/inventory';
import { packages as ptPackages, users as ptUsers } from '@shared/schema/protrack';
import { timeEntries, users as tcUsers } from '@shared/schema/timeclock';
import { easternDate } from '@shared/today';
import { resetEnvCache } from '../../server/env';
import { sha256 } from '../../server/lib/crypto';
import { answerInboxItem, postInboxItem, registerInboxHandler, sendInboxReminders } from '../../server/inbox/store';
import { registerTodayProvider } from '../../server/today/registry';
import { notifyRackLock, scanModuleAlerts } from '../../server/today/alerts';
import { createPurchaseRequest } from '../../server/purchasing/requests';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

type Agent = Awaited<ReturnType<typeof loggedIn>>;
let ben: Agent;
let mike: Agent;
let terry: Agent;
let adminId: string;
let pmId: string;
let techId: string;

async function makeToken(scopes: string[], userId = adminId) {
  const token = `ptos_${crypto.randomUUID().replaceAll('-', '')}${crypto.randomUUID().replaceAll('-', '')}`;
  await db.insert(apiTokens).values({ name: 'GrokBot', tokenHash: sha256(token), tokenPrefix: token.slice(0, 12), userId, scopes });
  return token;
}
const bot = (token: string) => ({
  get: (url: string) => request(app).get(url).set('Authorization', `Bearer ${token}`),
  post: (url: string) => request(app).post(url).set('Authorization', `Bearer ${token}`),
});

beforeEach(async () => {
  vi.unstubAllEnvs();
  vi.stubEnv('GROK_WEBHOOK_URL', 'https://grok.invalid/mission-control');
  vi.stubEnv('GROK_WEBHOOK_KEY', 'test-only-placeholder');
  vi.stubEnv('OUTBOUND_ENABLED', 'false');
  resetEnvCache();
  await resetDb();
  adminId = (await createUser({ email: 'ben@protech.test', name: 'Ben Owner', role: 'admin' })).id;
  pmId = (await createUser({ email: 'mike@protech.test', name: 'Mike Manager', role: 'project_manager' })).id;
  techId = (await createUser({ email: 'terry@protech.test', name: 'Terry Tech', role: 'technician' })).id;
  ben = await loggedIn('ben@protech.test');
  mike = await loggedIn('mike@protech.test');
  terry = await loggedIn('terry@protech.test');
});

afterAll(() => {
  vi.unstubAllEnvs();
  resetEnvCache();
});

describe('approvals inbox', () => {
  it('posts once per dedupe key, answers in one tap, and never re-opens a settled item (TOD-010, TOD-011, TOD-013)', async () => {
    const token = await makeToken(['missioncontrol:write']);
    const body = { type: 'decision', dedupeKey: 'grok:smith:install-date', title: 'Install on Friday?', body: 'The client asked to move it.', options: ['Yes', 'Monday instead'] };
    const first = await bot(token).post('/api/inbox').send(body).expect(201);
    expect(first.body.created).toBe(true);
    const id = first.body.item.id as string;
    expect(first.body.item).toMatchObject({ status: 'open', group: 'General', createdBy: 'GrokBot (bot)', options: ['Yes', 'Monday instead'] });
    const again = await bot(token).post('/api/inbox').send({ ...body, title: 'Reworded' }).expect(200);
    expect(again.body).toMatchObject({ created: false, item: { id, title: 'Install on Friday?' } });
    expect(await db.select().from(inboxItems)).toHaveLength(1);
    // A new item notifies the people who answer the inbox (admins), not the others.
    const notes = await db.select().from(notifications);
    expect(notes.map((n) => n.userId)).toEqual([adminId]);
    expect(notes[0]!.url).toBe(`/inbox?item=${id}`);

    const answered = await ben.post(`/api/inbox/${id}/answer`).send({ answer: 'Monday instead' }).expect(200);
    expect(answered.body).toMatchObject({ already: false, item: { status: 'answered', answer: 'Monday instead', answeredBy: 'Ben Owner' } });
    expect(answered.body.item).not.toHaveProperty('delivery');
    const twice = await ben.post(`/api/inbox/${id}/answer`).send({ answer: 'Yes' }).expect(200);
    expect(twice.body).toMatchObject({ already: true, item: { answer: 'Monday instead' } });
    const repeat = await bot(token).post('/api/inbox').send(body).expect(200);
    expect(repeat.body).toMatchObject({ created: false, item: { status: 'answered' } });

    const open = await ben.get('/api/inbox').expect(200);
    expect(open.body.items).toHaveLength(0);
    const settled = await ben.get('/api/inbox?status=settled').expect(200);
    expect(settled.body.items[0]).toMatchObject({ id, statusLabel: 'Answered' });
  });

  it('groups by client and keeps the "why" link; only Mission Control access sees or answers it (TOD-012, TOD-014)', async () => {
    const [c] = await db.insert(customers).values({ displayName: 'Smith Residence' }).returning();
    await postInboxItem(db, { type: 'decision', dedupeKey: 'a', title: 'Paint color?', customerId: c!.id, evidenceUrl: '/customers/x', createdBy: 'Test' });
    await postInboxItem(db, { type: 'action_item', dedupeKey: 'b', title: 'Call the electrician', createdBy: 'Test' });
    const list = await ben.get('/api/inbox').expect(200);
    expect(list.body.groups.map((g: { group: string }) => g.group)).toEqual(['Smith Residence', 'General']);
    expect(list.body.items[0]).toMatchObject({ customer: { name: 'Smith Residence' }, evidenceUrl: '/customers/x' });
    expect(list.body.items[1].options).toEqual(['Done', 'Not needed']);
    await mike.get('/api/inbox').expect(403);
    await terry.get('/api/inbox').expect(403);
    await terry.post(`/api/inbox/${list.body.items[0].id}/answer`).send({ answer: 'Blue' }).expect(403);
    // An evidence link must be a ProTech OS path or https.
    await ben.post('/api/inbox').send({ type: 'decision', dedupeKey: 'c', title: 'x', evidenceUrl: 'javascript:alert(1)' }).expect(400);
  });

  it('approvals need a person and run their handler; a failing handler leaves the item open (TOD-015)', async () => {
    const calls: string[] = [];
    let fail = false;
    registerInboxHandler('test.order', async ({ item, outcome, actor }) => {
      if (fail) return { ok: false, error: 'The order changed; look again.' };
      calls.push(`${String(item.data.orderId)}:${outcome}:${actor.label}`);
    });
    const { item } = await postInboxItem(db, {
      type: 'purchase_approval', dedupeKey: 'purchase:o1:v1', title: 'Approve the ADI order ($4,210)', createdBy: 'Purchasing', onAnswer: 'test.order', data: { orderId: 'o1' },
    });
    expect(item.options).toEqual(['Approve', 'Decline']);
    // Unknown handlers are refused when posting, so an answer can never be lost.
    await expect(postInboxItem(db, { type: 'decision', dedupeKey: 'x', title: 'x', createdBy: 'x', onAnswer: 'nobody' })).rejects.toThrow(/No inbox handler/);

    // A bot token cannot settle an approval, through REST or MCP.
    const token = await makeToken(['missioncontrol:write']);
    await bot(token).post(`/api/inbox/${item.id}/answer`).send({ answer: 'Approve' }).expect(403);
    const mcp = await bot(token).post('/api/agent/tools/inbox_answer').send({ id: item.id, answer: 'Approve' });
    expect(mcp.status).toBe(403);
    // Free text is not an approval.
    await ben.post(`/api/inbox/${item.id}/answer`).send({ answer: 'maybe' }).expect(400);

    fail = true;
    const refused = await ben.post(`/api/inbox/${item.id}/answer`).send({ answer: 'Approve' }).expect(502);
    expect(refused.body.error).toBe('The order changed; look again.');
    expect((await db.select().from(inboxItems).where(eq(inboxItems.id, item.id)))[0]!.status).toBe('open');

    fail = false;
    const ok = await ben.post(`/api/inbox/${item.id}/answer`).send({ outcome: 'approved' }).expect(200);
    expect(ok.body.item).toMatchObject({ status: 'approved', answer: 'Approve' });
    expect(calls).toEqual(['o1:approved:Ben Owner']);
    // Settled: the handler never runs twice.
    await ben.post(`/api/inbox/${item.id}/answer`).send({ outcome: 'declined' }).expect(200);
    expect(calls).toHaveLength(1);
  });

  it('MCP tools: inbox_post dedupes, inbox_list and inbox_get read, a read token cannot post (TOD-017)', async () => {
    const writer = await makeToken(['missioncontrol:write']);
    const reader = await makeToken(['missioncontrol:read']);
    const post = (t: string) => bot(t).post('/api/agent/tools/inbox_post').send({ type: 'decision', dedupeKey: 'grok:q1', title: 'Order the sample panels?' });
    const first = await post(writer).expect(200);
    expect(first.body.result.created).toBe(true);
    expect((await post(writer).expect(200)).body.result.created).toBe(false);
    expect((await post(reader)).status).toBe(403);
    const list = await bot(reader).post('/api/agent/tools/inbox_list').send({}).expect(200);
    expect(list.body.result.items.map((i: { title: string }) => i.title)).toEqual(['Order the sample panels?']);
    const one = await bot(reader).post('/api/agent/tools/inbox_get').send({ id: first.body.result.item.id }).expect(200);
    expect(one.body.result.status).toBe('open');
    // A bot may record a plain decision answered in chat.
    const ans = await bot(writer).post('/api/agent/tools/inbox_answer').send({ id: first.body.result.item.id, answer: 'Yes (in chat)' }).expect(200);
    expect(ans.body.result.item).toMatchObject({ status: 'answered', answeredBy: 'GrokBot (bot)' });
    const tools = await bot(reader).get('/api/agent/tools').expect(200);
    expect(tools.body.map((t: { name: string }) => t.name)).toEqual(expect.arrayContaining(['inbox_list', 'inbox_get']));
  });

  it('one reminder schedule: after a day, then after three days, then weekly, as one summary (TOD-016)', async () => {
    await postInboxItem(db, { type: 'decision', dedupeKey: 'r1', title: 'Pick the TV mount', createdBy: 'Test', notify: false });
    expect((await sendInboxReminders(db)).due).toBe(0);
    const later = new Date(Date.now() + 25 * 3600_000);
    expect(await sendInboxReminders(db, later)).toEqual({ due: 1, notified: 1 });
    const [n] = await db.select().from(notifications);
    expect(n!.title).toBe('1 decision is waiting for you');
    const [row] = await db.select().from(inboxItems);
    expect(row!.remindersSent).toBe(1);
    expect(row!.remindAt!.getTime() - later.getTime()).toBe(2 * 864e5);
    expect((await sendInboxReminders(db, later)).due).toBe(0);
  });
});

describe('Mission Control and the inbox (TOD-020..TOD-023)', () => {
  const pushBody = {
    open: [{ client: 'Acme Audio', qs: [{ question_id: 'q-install', name: 'Install date', q: 'Can we install on Friday?', opts: ['Yes', 'Monday instead'] }] }],
    older: [{ question_id: 'q-invoice', client: 'Old client', name: 'Invoice', q: 'Ready to send?', opts: ['Send it'] }],
  };
  let grok: ReturnType<typeof bot>;
  beforeEach(async () => {
    grok = bot(await makeToken(['missioncontrol:write']));
  });

  it('mirrors pushed questions into the inbox; answering in the inbox answers Grok (held while sending is off)', async () => {
    await db.insert(customers).values({ displayName: 'Acme Audio' });
    await grok.post('/api/missioncontrol/questions').send(pushBody).expect(200);
    const list = await ben.get('/api/inbox').expect(200);
    expect(list.body.items.map((i: { title: string; older: boolean; group: string }) => [i.title, i.older, i.group])).toEqual([['Install date', false, 'Acme Audio'], ['Invoice', true, 'Old client']]);
    expect(list.body.items[0].customer.name).toBe('Acme Audio');
    // Only one summary notification for the whole push.
    expect(await db.select().from(notifications)).toHaveLength(1);

    const id = list.body.items[0].id;
    const result = await ben.post(`/api/inbox/${id}/answer`).send({ answer: 'Monday instead' }).expect(200);
    expect(result.body).toMatchObject({ already: false, item: { answer: 'Monday instead', delivery: 'held', status: 'answered' } });
    expect((await ben.get('/api/inbox?status=settled')).body.items[0].delivery).toBe('held');
    const lookup = await grok.post('/api/agent/tools/inbox_get').send({ id }).expect(200);
    expect(lookup.body.result.delivery).toBe('held');
    expect((await db.select().from(mcAnswered)).map((r) => [r.questionId, r.answer])).toEqual([['q-install', 'Monday instead']]);
    const tv = await ben.get('/api/missioncontrol/questions').expect(200);
    expect(tv.body.open).toEqual([]);
    expect(tv.body.delivery.held).toBe(1);
    // Grok pushes it again: still hidden, still settled.
    const again = await grok.post('/api/missioncontrol/questions').send(pushBody).expect(200);
    expect(again.body).toMatchObject({ open: 0, older: 1, hidden_answered: 1 });
  });

  it('answering on the TV settles the inbox item; answered in chat too; an omitted question stays open until explicitly settled', async () => {
    await grok.post('/api/missioncontrol/questions').send(pushBody).expect(200);
    await ben.post('/api/missioncontrol/answer').send({ question_id: 'q-install', answer: 'Yes' }).expect(200);
    const rows = async () => Object.fromEntries((await db.select().from(inboxItems)).map((r) => [r.dedupeKey, [r.status, r.answer]]));
    expect((await rows())['missioncontrol:q-install']).toEqual(['answered', 'Yes']);

    await grok.post('/api/missioncontrol/questions/answered').send({ question_id: 'q-invoice' }).expect(200);
    expect((await rows())['missioncontrol:q-invoice']).toEqual(['answered', 'Answered in Grok chat']);
    const settled = (await ben.get('/api/inbox?status=settled')).body.items;
    expect(settled.find((item: { title: string }) => item.title === 'Invoice')).not.toHaveProperty('delivery');

    const third = { open: [{ client: 'Bell', qs: [{ question_id: 'q-bell', name: 'Speakers', q: 'Which speakers?', opts: ['A', 'B'] }] }], older: [] };
    await grok.post('/api/missioncontrol/questions').send(third).expect(200);
    await grok.post('/api/missioncontrol/questions').send({ open: [], older: [] }).expect(200);
    expect((await rows())['missioncontrol:q-bell']).toEqual(['open', null]);
    await grok.post('/api/missioncontrol/questions/answered').send({ question_id: 'q-bell' }).expect(200);
    expect((await rows())['missioncontrol:q-bell']).toEqual(['answered', 'Answered in Grok chat']);
    const back = await grok.post('/api/missioncontrol/questions').send(third).expect(200);
    expect(back.body).toMatchObject({ open: 0, hidden_answered: 1 });
  });

  it('the TV shows the other open inbox items and answers them through the inbox', async () => {
    await grok.post('/api/missioncontrol/questions').send(pushBody).expect(200);
    const { item } = await postInboxItem(db, { type: 'action_item', dedupeKey: 'ff:1', title: 'Send the revised proposal', clientLabel: 'Acme Audio', createdBy: 'Fireflies' });
    const tv = await ben.get('/api/missioncontrol/questions').expect(200);
    expect(tv.body.open).toHaveLength(1);
    expect(tv.body.open[0].qs.map((q: { question_id: string }) => q.question_id)).toEqual(['q-install', `inbox:${item.id}`]);
    expect(tv.body.open[0].qs[1]).toMatchObject({ name: 'Send the revised proposal', opts: ['Done', 'Not needed'], last_attempt: null });
    const res = await ben.post('/api/missioncontrol/answer').send({ question_id: `inbox:${item.id}`, answer: 'Done' }).expect(200);
    expect(res.body).toEqual({ ok: true });
    expect((await db.select().from(inboxItems).where(eq(inboxItems.id, item.id)))[0]).toMatchObject({ status: 'answered', answer: 'Done' });
    expect((await ben.post('/api/missioncontrol/answer').send({ question_id: `inbox:${item.id}`, answer: 'Done' }).expect(200)).body).toEqual({ ok: true, already_answered: true });
    await ben.post('/api/missioncontrol/answer').send({ question_id: 'inbox:not-a-uuid', answer: 'Done' }).expect(404);
  });
});

describe('notification feed (TOD-030..TOD-035)', () => {
  async function lowStockItem() {
    const [loc] = await db.insert(locations).values({ name: 'Warehouse' }).returning();
    const [folder] = await db.insert(folders).values({ locationId: loc!.id, name: 'Shelf A' }).returning();
    const [item] = await db.insert(invItems).values({ folderId: folder!.id, name: 'Sonos Amp', category: 'device', quantity: 1, lowStockThreshold: 2 }).returning();
    return item!;
  }

  it('module alerts reach people with access once, respecting each person\'s choices', async () => {
    await lowStockItem();
    const [pt] = await db.insert(ptUsers).values({ email: 'scan@protech.test' }).returning();
    await db.insert(ptPackages).values({ userId: pt!.id, trackingNumber: '1Z999', carrier: 'ups', name: 'Rack shelf', status: 'exception', poNumber: 'Smith' });
    // Mike turns low stock off; Terry (technician, inventory edit) keeps it.
    await mike.put('/api/notifications/preferences').send({ category: 'low_stock', inApp: false }).expect(200);
    const first = await scanModuleAlerts(db);
    expect(first.lowStock).toBe(2); // Ben and Terry
    expect(first.packageExceptions).toBe(3);
    expect(await scanModuleAlerts(db)).toEqual({ lowStock: 0, packageExceptions: 0, balances: 0 });
    const mine = await db.select().from(notifications).where(eq(notifications.userId, pmId));
    expect(mine.map((n) => n.kind)).toEqual(['package_exception']);
    const prefs = await mike.get('/api/notifications/preferences').expect(200);
    const low = prefs.body.categories.find((c: { category: string }) => c.category === 'low_stock');
    expect(low).toMatchObject({ inApp: false, push: false });
    // Mike has no Account Balances or Mission Control access: those categories are not offered to him.
    expect(prefs.body.categories.map((c: { category: string }) => c.category)).not.toContain('balances');
    // A bot token cannot change a person's choices.
    const token = await makeToken(['core:read'], pmId);
    await request(app).put('/api/notifications/preferences').set('Authorization', `Bearer ${token}`).send({ category: 'low_stock', inApp: true }).expect(403);
  });

  it('rack lock changes notify the other Rack Builder editors', async () => {
    const n = await notifyRackLock(db, { id: crypto.randomUUID(), name: 'Main rack', jobName: 'Smith theater' }, true, { id: pmId, name: 'Mike Manager' });
    expect(n).toBe(1); // Ben (Terry only views racks; Mike did it)
    const [row] = await db.select().from(notifications);
    expect(row).toMatchObject({ userId: adminId, title: 'Main rack (Smith theater) locked for install', body: 'By Mike Manager' });
  });
});

describe('Today (TOD-001..TOD-009)', () => {
  async function jobToday() {
    const [c] = await db.insert(customers).values({ displayName: 'Smith Residence' }).returning();
    await db.insert(properties).values({ customerId: c!.id, address1: '12 Oak Street', city: 'Bryn Mawr', state: 'PA', postalCode: '19010' });
    const [job] = await db.insert(coreProjects).values({ customerId: c!.id, name: 'Theater', status: 'active', priceCents: 2549999 }).returning();
    const [list] = await db.insert(pmProjects).values({ name: 'Smith Theater', projectDate: easternDate(), coreProjectId: job!.id }).returning();
    await db.insert(pmItems).values([
      { projectId: list!.id, itemName: 'Sonos Amp', qtyRequired: 2, costPerUnit: '450.00', lastUpdatedStatus1: 'Staples' },
      { projectId: list!.id, itemName: 'Mount', qtyRequired: 1, inBinReady: 'Yes', lastUpdatedStatus1: 'Staples' },
    ]);
    return { job: job!, list: list! };
  }

  it('Ben sees decisions, jobs this week, packages, low stock and balances', async () => {
    await jobToday();
    await postInboxItem(db, { type: 'purchase_approval', dedupeKey: 'p1', title: 'Approve the ADI order', createdBy: 'Purchasing', notify: false });
    await postInboxItem(db, { type: 'decision', dedupeKey: 'd1', title: 'Paint color?', createdBy: 'Grok', notify: false });
    const res = await ben.get('/api/today').expect(200);
    expect(res.body.role).toBe('admin');
    expect(res.body.date).toBe(easternDate());
    const ids = res.body.cards.map((c: { id: string }) => c.id);
    expect(ids).toEqual(expect.arrayContaining(['inbox', 'jobs-week', 'packages', 'low-stock']));
    expect(ids).not.toContain('jobs-today');
    const inbox = res.body.cards.find((c: { id: string }) => c.id === 'inbox');
    expect(inbox).toMatchObject({ count: 2, tone: 'attention', summary: '1 purchase approval · 1 decision' });
    expect(inbox.items[0]).toMatchObject({ title: 'Approve the ADI order', badge: 'Approval' });
    const week = res.body.cards.find((c: { id: string }) => c.id === 'jobs-week');
    expect(week.items[0]).toMatchObject({ title: 'Theater', badge: '1 to stage' });
    expect(week.items[0].subtitle).toMatch(/^Today · Smith Residence$/);
  });

  it('a technician sees today\'s job with the address, checklist and equipment, and no money or inbox', async () => {
    const { job, list } = await jobToday();
    const [tc] = await db.insert(tcUsers).values({ username: 'terry', firstName: 'Terry', lastName: 'Tech', coreUserId: techId, hourlyRate: 40 }).returning();
    await db.insert(timeEntries).values({ userId: tc!.id, clockInTime: new Date(Date.now() - 3600_000), locationType: 'warehouse' });
    const res = await terry.get('/api/today').expect(200);
    expect(res.body.role).toBe('technician');
    const ids = res.body.cards.map((c: { id: string }) => c.id);
    expect(ids).toEqual(expect.arrayContaining(['clock', 'jobs-today', 'packages']));
    for (const hidden of ['inbox', 'balances', 'jobs-week', 'low-stock', 'job-links']) expect(ids).not.toContain(hidden);
    const today = res.body.cards.find((c: { id: string }) => c.id === 'jobs-today');
    expect(today.items.map((i: { title: string }) => i.title)).toEqual(['Theater', 'Directions', 'Checklist and materials list', 'Equipment for this job']);
    expect(today.items[0].subtitle).toBe('Smith Residence · 12 Oak Street, Bryn Mawr, PA 19010');
    expect(today.items[2].href).toBe(`/jobs/projects/${list.id}`);
    expect(today.items[3]).toMatchObject({ href: `/projects/${job.id}?tab=equipment`, subtitle: '1 item not staged yet' });
    expect(today.action).toEqual({ label: 'Open My Day', href: '/my-day' });
    const clock = res.body.cards.find((c: { id: string }) => c.id === 'clock');
    expect(clock).toMatchObject({ title: 'Clocked in', action: { label: 'Clock out', href: '/timeclock' } });
    const text = JSON.stringify(res.body);
    expect(text).not.toMatch(/\$|450\.00|25499|hourly/i);
  });

  it('Mike sees today\'s job, the week, packages and low stock, but not balances or the inbox', async () => {
    await jobToday();
    const res = await mike.get('/api/today').expect(200);
    const ids = res.body.cards.map((c: { id: string }) => c.id);
    expect(res.body.role).toBe('project_manager');
    expect(ids).toEqual(expect.arrayContaining(['jobs-today', 'jobs-week', 'packages', 'low-stock']));
    expect(ids).not.toContain('balances');
    expect(ids).not.toContain('inbox');
  });

  it('other modules add cards with registerTodayProvider; a failing card does not break the page (TOD-002, TOD-003)', async () => {
    registerTodayProvider({ id: 'test-extra', roles: ['project_manager'], order: 1, load: async () => ({ title: 'Orders due', count: 3, items: [], empty: 'None' }) });
    registerTodayProvider({ id: 'test-broken', roles: ['project_manager'], order: 99, load: async () => { throw new Error('boom'); } });
    registerTodayProvider({ id: 'test-hidden', roles: ['project_manager'], module: 'balances', load: async () => ({ title: 'Money', items: [], empty: '' }) });
    const res = await mike.get('/api/today').expect(200);
    expect(res.body.cards[0]).toMatchObject({ id: 'test-extra', title: 'Orders due', count: 3 });
    expect(res.body.cards.find((c: { id: string }) => c.id === 'test-broken')).toMatchObject({ error: true, title: 'This card could not load' });
    expect(res.body.cards.map((c: { id: string }) => c.id)).not.toContain('test-hidden');
    const ben2 = await ben.get('/api/today').expect(200);
    expect(ben2.body.cards.map((c: { id: string }) => c.id)).not.toContain('test-extra');
  });

  it('job links waiting for review show for Ben only when there are some', async () => {
    expect((await ben.get('/api/today').expect(200)).body.cards.map((c: { id: string }) => c.id)).not.toContain('job-links');
    await db.insert(matchReviews).values({ source: 'job-link:projects', sourceRef: 'x1', label: 'Materials list “Jones basement”', reason: 'no_match' });
    const card = (await ben.get('/api/today').expect(200)).body.cards.find((c: { id: string }) => c.id === 'job-links');
    expect(card).toMatchObject({ count: 1, href: '/crm/job-links' });
  });
});

describe('federated search (TOD-040..TOD-043)', () => {
  beforeEach(async () => {
    const [c] = await db.insert(customers).values({ displayName: 'Zebra Family', email: 'zebra@example.com' }).returning();
    await db.insert(coreProjects).values({ customerId: c!.id, name: 'Zebra theater', status: 'active' });
    const [pt] = await db.insert(ptUsers).values({ email: 'scan@protech.test' }).returning();
    await db.insert(ptPackages).values({ userId: pt!.id, trackingNumber: '1ZZEBRA42', carrier: 'ups', name: 'Speaker wire', poNumber: 'Zebra' });
    const [loc] = await db.insert(locations).values({ name: 'Warehouse' }).returning();
    const [folder] = await db.insert(folders).values({ locationId: loc!.id, name: 'Shelf A' }).returning();
    await db.insert(invItems).values({ folderId: folder!.id, name: 'Zebra mount', category: 'equipment', quantity: 3, cost: '987.65', salePrice: '1234.56' });
    await db.insert(signDocuments).values({ title: 'Zebra contract', originalKey: 'k', originalHash: 'h', preparedKey: 'k2', preparedHash: 'h2', pageCount: 1, customerId: c!.id });
    await db.insert(intakes).values({ name: 'Zebra walkthrough', customerId: c!.id });
  });

  it('groups results by kind for an admin, finds packages by tracking number or PO', async () => {
    const res = await ben.get('/api/search?q=zebra').expect(200);
    expect(res.body.groups.map((g: { type: string }) => g.type)).toEqual(['customer', 'job', 'package', 'inventory', 'document', 'intake']);
    const byType = Object.fromEntries(res.body.groups.map((g: { type: string; items: unknown[] }) => [g.type, g.items]));
    expect(byType.package[0]).toMatchObject({ title: 'Speaker wire', url: '/protrack?q=1ZZEBRA42' });
    expect(byType.inventory[0].subtitle).toBe('Warehouse / Shelf A · 3 on hand');
    expect(JSON.stringify(res.body).replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '<id>')).not.toMatch(/987|1234/);
    const tracking = await ben.get('/api/search?q=1zzebra').expect(200);
    expect(tracking.body.groups.map((g: { type: string }) => g.type)).toEqual(['package']);
    expect((await ben.get('/api/search?q=z').expect(200)).body).toEqual({ query: 'z', groups: [], results: [] });
  });

  it('filters by permission on the server', async () => {
    const tech = await terry.get('/api/search?q=zebra').expect(200);
    // Technicians: no Sign; Customers view, Intake edit, ProTrack and Inventory yes.
    expect(tech.body.groups.map((g: { type: string }) => g.type)).toEqual(['customer', 'job', 'package', 'inventory', 'intake']);
    const token = await makeToken(['protrack:read'], adminId);
    const botRes = await request(app).get('/api/search?q=zebra').set('Authorization', `Bearer ${token}`).expect(200);
    expect(botRes.body.groups.map((g: { type: string }) => g.type)).toEqual(['package']);
  });
});

describe('change orders through the inbox (TOD-025)', () => {
  it('sending for approval posts an inbox item; approving it there approves the change order; deciding on the job settles it', async () => {
    const [c] = await db.insert(customers).values({ displayName: 'Emil Smith' }).returning();
    const [job] = await db.insert(coreProjects).values({ customerId: c!.id, name: 'Kitchen and theater' }).returning();
    await db.insert(pmProjects).values({ name: 'Kitchen list', coreProjectId: job!.id });
    const addAndSend = async () => {
      await mike.post(`/api/lifecycle/jobs/${job!.id}/change-orders/items`).send({ review: { requestedBy: 'Client on site', ourMistake: false, exception: 'standard' }, kind: 'equipment', description: 'Sonos Era 100', quantity: 2, unitPriceCents: 24_900 }).expect(201);
      const list = (await mike.get(`/api/lifecycle/jobs/${job!.id}/change-orders`).expect(200)).body.changeOrders;
      const draft = list.find((x: { status: string }) => x.status === 'draft');
      const sent = await mike.post(`/api/lifecycle/change-orders/${draft.id}/send`).send({}).expect(200);
      expect(sent.body.routedTo).toBe('inbox');
      return draft.id as string;
    };
    const first = await addAndSend();
    const inbox = (await ben.get('/api/inbox').expect(200)).body;
    expect(inbox.items).toHaveLength(1);
    expect(inbox.items[0]).toMatchObject({ type: 'change_order_send', title: 'Change order for Kitchen and theater: $498.00', group: 'Emil Smith', needsPerson: true, evidenceUrl: `/projects/${job!.id}?tab=change-orders` });
    // Approvals stay off the TV.
    expect((await ben.get('/api/missioncontrol/questions').expect(200)).body.open).toEqual([]);
    await ben.post(`/api/inbox/${inbox.items[0].id}/answer`).send({ outcome: 'approved' }).expect(200);
    const after = (await mike.get(`/api/lifecycle/jobs/${job!.id}/change-orders`).expect(200)).body.changeOrders;
    expect(after.find((x: { id: string }) => x.id === first).status).toBe('approved');

    const second = await addAndSend();
    await ben.post(`/api/lifecycle/change-orders/${second}/decline`).send({ note: 'Price the mount' }).expect(200);
    const [row] = await db.select().from(inboxItems).where(eq(inboxItems.dedupeKey, `change-order:${second}`));
    expect(row).toMatchObject({ status: 'declined', answer: 'Decline', answeredByLabel: 'Ben Owner' });
  });
});

describe('purchasing through the inbox (TOD-026, TOD-027)', () => {
  const botRequest = (itemName: string) => createPurchaseRequest(db, { itemName, quantity: 1, unitCostCents: 15_000, vendor: 'Amazon', requestedBy: { name: 'GrokBot', role: 'bot' } });
  const prepare = async (id: string) => (await mike.post('/api/purchasing/orders/prepare').send({ requestIds: [id] })).body.orders[0] as { id: string; status: string };

  it('an order that needs Ben posts an approval; approving it in the inbox approves the order; deciding on Purchasing settles it', async () => {
    const first = await prepare((await botRequest('Cable tester')).id);
    expect(first.status).toBe('needs_approval');
    const items = (await ben.get('/api/inbox').expect(200)).body.items;
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ type: 'purchase_approval', evidenceUrl: `/purchasing/orders/${first.id}`, options: ['Approve', 'Decline'], needsPerson: true });
    expect(items[0].title).toMatch(/^Approve the Amazon.* order for .*\(\$150\.00\)\?$/);
    await mike.post(`/api/inbox/${items[0].id}/answer`).send({ outcome: 'approved' }).expect(403);
    await ben.post(`/api/inbox/${items[0].id}/answer`).send({ outcome: 'approved' }).expect(200);
    expect((await ben.get(`/api/purchasing/orders/${first.id}`).expect(200)).body).toMatchObject({ status: 'approved', approvedByName: 'Ben Owner' });

    const second = await prepare((await botRequest('Label maker')).id);
    await ben.post(`/api/purchasing/orders/${second.id}/decline`).send({ note: 'Use the old one' }).expect(200);
    const settled = (await ben.get('/api/inbox?status=settled').expect(200)).body.items;
    expect(settled.map((i: { status: string }) => i.status).sort()).toEqual(['approved', 'declined']);
    expect((await ben.get('/api/inbox').expect(200)).body.items).toHaveLength(0);
  });

  it('the vendor payment run proposal is an approval; a newer proposal replaces the older item; approving records it (nothing is paid)', async () => {
    const one = (await ben.post('/api/purchasing/payment-runs/propose').send({}).expect(201)).body;
    const two = (await ben.post('/api/purchasing/payment-runs/propose').send({}).expect(201)).body;
    const rows = Object.fromEntries((await db.select().from(inboxItems)).map((r) => [r.dedupeKey, r.status]));
    expect(rows).toEqual({ [`purchasing:payment-run:${one.id}`]: 'expired', [`purchasing:payment-run:${two.id}`]: 'open' });
    const open = (await ben.get('/api/inbox').expect(200)).body.items[0];
    expect(open).toMatchObject({ type: 'payment_run', options: ['Approve', 'Decline'], evidenceUrl: '/purchasing/payment-run' });
    await ben.post(`/api/inbox/${open.id}/answer`).send({ outcome: 'approved' }).expect(200);
    const runs = (await ben.get('/api/purchasing/payment-runs').expect(200)).body.items;
    expect(runs.find((r: { id: string }) => r.id === two.id).status).toBe('approved');
  });
});
