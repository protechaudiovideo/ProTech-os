// Parking tickets (docs/features/parking-tickets.md, PKT-xxx): capture, reading with a fake Claude (fixed JSON, no
// network), review, duplicates, Ben's decision and the auto-pay limit, Penny's claim and reports through her tools,
// the GrokBot push (held unless switched on and OUTBOUND_ENABLED), reminders, and who sees what.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as policy from '../../server/proposals/anthropic-policy';
import request from 'supertest';
import sharp from 'sharp';
import { createServer, type Server } from 'node:http';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { eq, sql } from 'drizzle-orm';
import { apiTokens, automationFirings, inboxItems, notifications, parkingTickets, projects } from '@shared/schema';
import { frameHeader } from '@shared/photos';
import { resetEnvCache } from '../../server/env';
import { sha256 } from '../../server/lib/crypto';
import { listJobs } from '../../server/platform/jobs';
import { setRuleSwitch } from '../../server/automations/store';
import { mapAnswer, type ReaderAnswer, type ReaderClaude, type ReaderParams } from '../../server/parking/reader';
import { readTicket, releaseStaleClaims, sendDueReminders, setParkingReader } from '../../server/parking/service';
import { sendQueuedTicketPushes } from '../../server/parking/grokbot';
import { redactCards } from '../../server/parking/tools';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

type Agent = Awaited<ReturnType<typeof loggedIn>>;

// ---------- the fake Claude ----------

const f = (value: unknown, confidence = 0.97) => ({ value, confidence });
function answer(over: Partial<Record<keyof ReaderAnswer, unknown>> = {}): ReaderAnswer {
  return {
    is_parking_ticket: true,
    issuing_agency: f('Philadelphia Parking Authority'),
    citation_number: f('PA12345678'),
    plate: f('ZKT4471'),
    plate_state: f('PA'),
    issue_date: f('2026-12-10'),
    issue_time: f('10:42'),
    violation_code: f('1205'),
    violation_text: f('Meter expired'),
    location: f('1500 Walnut St'),
    fine_amount: f(51),
    penalty_amount: f(null, 0),
    amount_due: f(null, 0),
    due_date: f('2026-12-24'),
    notes: null,
    ...over,
  } as ReaderAnswer;
}

let nextAnswer: ReaderAnswer | Error = answer();
let calls: ReaderParams[] = [];
const fakeClaude: ReaderClaude = {
  async send(params) {
    calls.push(params);
    if (nextAnswer instanceof Error) throw nextAnswer;
    return {
      id: 'msg_test', type: 'message', role: 'assistant', model: params.model, stop_reason: 'end_turn', stop_sequence: null,
      content: [{ type: 'text', text: JSON.stringify(nextAnswer), citations: null }],
      usage: { input_tokens: 1500, output_tokens: 250, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    } as never;
  },
};

// ---------- GrokBot's webhook (a local server) ----------

let webhook: Server;
let webhookUrl = '';
let captures: Array<Record<string, unknown>> = [];

beforeAll(async () => {
  webhook = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    captures.push(JSON.parse(body));
    res.writeHead(200).end();
  }).listen(0, '127.0.0.1');
  await once(webhook, 'listening');
  const address = webhook.address();
  if (!address || typeof address === 'string') throw new Error('Test server failed');
  webhookUrl = `http://127.0.0.1:${address.port}/grok`;
});
afterAll(async () => {
  setParkingReader(null);
  await new Promise<void>((resolve, reject) => webhook.close((err) => (err ? reject(err) : resolve())));
});

beforeEach(async () => {
  await resetDb();
  vi.spyOn(policy, 'anthropicEnabled').mockReturnValue(true);
  process.env.ANTHROPIC_API_KEY = 'test-only-not-a-key';
  resetEnvCache();
  setParkingReader(fakeClaude);
  nextAnswer = answer();
  calls = [];
  captures = [];
});
afterEach(() => {
  vi.restoreAllMocks();
  for (const k of ['ANTHROPIC_API_KEY', 'OUTBOUND_ENABLED', 'GROK_WEBHOOK_URL', 'GROK_WEBHOOK_KEY']) delete process.env[k];
  resetEnvCache();
});

// ---------- helpers ----------

const jpeg = (color = { r: 230, g: 230, b: 220 }) => sharp({ create: { width: 1200, height: 1600, channels: 3, background: color } }).jpeg({ quality: 70 }).toBuffer();

async function people() {
  const ben = await createUser({ email: 'ben@example.com', name: 'Ben', role: 'admin' });
  const mike = await createUser({ email: 'mike@example.com', name: 'Mike', role: 'project_manager' });
  const terry = await createUser({ email: 'terry@example.com', name: 'Terry', role: 'technician' });
  const tess = await createUser({ email: 'tess@example.com', name: 'Tess', role: 'technician' });
  const val = await createUser({ email: 'val@example.com', name: 'Val', role: 'virtual_assistant' });
  return {
    ben, mike, terry, tess, val,
    asBen: await loggedIn('ben@example.com'), asMike: await loggedIn('mike@example.com'), asTerry: await loggedIn('terry@example.com'),
    asTess: await loggedIn('tess@example.com'), asVal: await loggedIn('val@example.com'),
  };
}

async function upload(a: Agent, meta: Record<string, unknown> = {}, images = 1) {
  const parts: Array<{ name: string; data: Buffer }> = [];
  for (let i = 0; i < images; i++) {
    parts.push({ name: `image-${i}`, data: await jpeg({ r: 230 - i * 20, g: 230, b: 220 }) });
    parts.push({ name: `thumb-${i}`, data: await sharp(parts[parts.length - 1]!.data).resize(300).jpeg().toBuffer() });
  }
  const body = Buffer.concat([
    Buffer.from(frameHeader({ clientId: randomUUID(), vehicle: 'Van 2', jobId: null, ...meta, parts: parts.map((p) => ({ name: p.name, type: 'image/jpeg', size: p.data.length })) })),
    ...parts.map((p) => p.data),
  ]);
  return a.post('/api/parking-tickets/upload').set('Content-Type', 'application/octet-stream').send(body);
}

/** Upload, then read it (as the capture page does). */
async function capture(a: Agent, meta: Record<string, unknown> = {}) {
  const up = await upload(a, meta);
  expect(up.status).toBe(201);
  const read = await a.post(`/api/parking-tickets/${up.body.ticket.id}/read`).send({});
  expect(read.status).toBe(200);
  return read.body as { id: string; status: string; [k: string]: unknown };
}

async function makeToken(userId: string, scopes = ['parkingtickets:read', 'parkingtickets:write'], name = 'Penny') {
  const token = `ptos_${randomUUID().replaceAll('-', '')}${randomUUID().replaceAll('-', '')}`;
  const [row] = await db.insert(apiTokens).values({ name, tokenHash: sha256(token), tokenPrefix: token.slice(0, 12), userId, scopes }).returning();
  return { token, id: row!.id };
}
const tool = (token: string, name: string, args: Record<string, unknown> = {}) => request(app).post(`/api/agent/tools/${name}`).set('Authorization', `Bearer ${token}`).send(args);

const row = async (id: string) => (await db.select().from(parkingTickets).where(eq(parkingTickets.id, id)))[0]!;
const openItems = async () => db.select().from(inboxItems).where(eq(inboxItems.status, 'open'));

async function approvedTicket(p: Awaited<ReturnType<typeof people>>) {
  const t = await capture(p.asTerry);
  expect(t.status).toBe('awaiting_approval');
  const [item] = await openItems();
  await p.asBen.post(`/api/inbox/${item!.id}/answer`).send({ outcome: 'approved' }).expect(200);
  return t.id;
}

// ---------- tests ----------

describe('reading the ticket (PKT-010..016)', () => {
  it('maps Claude’s answer to the fields, sends the photos to Claude only, and flags what it was not sure of', async () => {
    const p = await people();
    nextAnswer = answer({ plate: f('ZKT4471', 0.55), due_date: f('2026-02-30', 0.9), location: f(null, 0) });
    const t = await capture(p.asTerry, {}) as Record<string, unknown>;
    // One Claude call: the photo as base64, the structured-output schema, adaptive thinking, refusal fallbacks.
    expect(calls).toHaveLength(1);
    const c = calls[0]!;
    expect(c.model).toBe('claude-opus-5-5');
    expect(c.thinking).toEqual({ type: 'adaptive' });
    expect(c.output_config).toMatchObject({ effort: 'medium', format: { type: 'json_schema' } });
    expect(c.fallbacks).toBe('default');
    const content = c.messages[0]!.content as Array<{ type: string; source?: { type: string; media_type: string } }>;
    expect(content[0]).toMatchObject({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg' } });
    expect(JSON.stringify(c.system)).toMatch(/Never guess/);

    expect(t).toMatchObject({
      citationNumber: 'PA12345678', plate: 'ZKT4471', plateState: 'PA', issueDate: '2026-12-10', issueTime: '10:42', violationCode: '1205',
      violationText: 'Meter expired', fineCents: 5100, penaltyCents: null, payAmountCents: 5100, agency: 'Philadelphia Parking Authority', isPpa: true,
      readStatus: 'read', status: 'needs_review',
    });
    // Never invented: an impossible date and an unreadable location stay empty and flagged.
    expect(t.dueDate).toBeNull();
    expect(t.location).toBeNull();
    expect(t.flags).toMatchObject({ plate: 'low_confidence', dueDate: 'unreadable', location: 'unreadable' });
    expect((t.reviewReasons as string[]).join(' ')).toMatch(/Check: Plate, Due date/);
    expect((await row(t.id as string)).readUsage).toMatchObject({ inputTokens: 1500 });
  });

  it('mapAnswer drops values that do not fit (never fixes them) and keeps confidence per field', () => {
    const r = mapAnswer(answer({ plate_state: f('Pennsylvania', 0.9), fine_amount: f(-5, 0.9), issue_time: f('9:05 PM', 0.9), plate: f('zkt-4471', 0.7) }));
    expect(r.fields.plateState).toBeNull();
    expect(r.flags.plateState).toBe('unreadable');
    expect(r.fields.fineCents).toBeNull();
    expect(r.fields.issueTime).toBe('09:05');
    expect(r.fields.plate).toBe('ZKT4471');
    expect(r.flags.plate).toBe('low_confidence');
    expect(r.confidence.plate).toBe(0.7);
    expect(r.confidence.fineCents).toBe(0);
  });

  it('with automatic reading off and a legacy key the ticket is saved as "needs reading"; a person types it in and it goes to Ben', async () => {
    const p = await people();
    vi.restoreAllMocks();
    resetEnvCache();
    setParkingReader(null);
    const t = await capture(p.asTerry);
    expect(calls).toHaveLength(0);
    expect(t).toMatchObject({ readStatus: 'needs_reading', status: 'needs_review', citationNumber: null });
    expect((t.reviewReasons as string[])[0]).toMatch(/Automatic reading is off/);
    expect(t.can).toMatchObject({ read: false });
    const before = await row(t.id);
    await p.asTerry.post('/api/parking-tickets/' + t.id + '/read').send({ again: true }).expect(400);
    expect((await row(t.id)).readAttempts).toBe(before.readAttempts);
    const edited = await p.asTerry.patch(`/api/parking-tickets/${t.id}`).send({
      citationNumber: 'PA555', plate: 'abc 1234', plateState: 'pa', fineCents: 3600, dueDate: '2026-12-30', agency: 'Philadelphia Parking Authority',
    }).expect(200);
    expect(edited.body).toMatchObject({ plate: 'ABC1234', plateState: 'PA', status: 'needs_review' });
    const confirmed = await p.asTerry.post(`/api/parking-tickets/${t.id}/confirm`).send({}).expect(200);
    expect(confirmed.body.status).toBe('awaiting_approval');
    const [item] = await openItems();
    expect(item).toMatchObject({ type: 'parking_ticket', title: 'Pay ticket #PA555 $36.00 (plate ABC1234 PA, due 2026-12-30)?', options: ['Approve', 'Dispute', "Don't pay"] });
  });

  it('a reading error leaves the ticket for a person, and "Read again" reads it', async () => {
    const p = await people();
    nextAnswer = new Error('socket hang up');
    const t = await capture(p.asTerry);
    expect(t).toMatchObject({ readStatus: 'needs_reading', status: 'needs_review' });
    expect(t.readError).toMatch(/Reading failed/);
    nextAnswer = answer();
    const again = await p.asTerry.post(`/api/parking-tickets/${t.id}/read`).send({ again: true }).expect(200);
    expect(again.body).toMatchObject({ readStatus: 'read', status: 'awaiting_approval', citationNumber: 'PA12345678' });
  });

  it('a retried upload (same client id) stores the ticket once', async () => {
    const p = await people();
    const clientId = randomUUID();
    const a = await upload(p.asTerry, { clientId });
    const b = await upload(p.asTerry, { clientId });
    expect([a.status, b.status]).toEqual([201, 200]);
    expect(b.body.ticket.id).toBe(a.body.ticket.id);
    expect(await db.select().from(parkingTickets)).toHaveLength(1);
    expect(a.body.ticket.images).toHaveLength(1);
    const img = await p.asTerry.get(a.body.ticket.images[0].thumbUrl).expect(200);
    expect(img.headers['content-type']).toBe('image/jpeg');
  });
});

describe('review, duplicates and Ben’s decision (PKT-020..044)', () => {
  it('correcting a flagged field sends a clean ticket to Ben; a duplicate waits until one is dropped', async () => {
    const p = await people();
    nextAnswer = answer({ plate: f('ZKT4471', 0.5) });
    const t = await capture(p.asTerry);
    expect(t.status).toBe('needs_review');
    const fixed = await p.asTerry.patch(`/api/parking-tickets/${t.id}`).send({ plate: 'ZKT4477' }).expect(200);
    expect(fixed.body).toMatchObject({ status: 'awaiting_approval', plate: 'ZKT4477', flags: { plate: 'edited' } });

    // The same ticket photographed again by Tess: a possible duplicate.
    nextAnswer = answer({ plate: f('ZKT4477') });
    const dup = await capture(p.asTess);
    expect(dup.status).toBe('needs_review');
    expect((dup.reviewReasons as string[]).join(' ')).toMatch(/Possible duplicate of ticket #PA12345678/);
    // Tess cannot see Terry's ticket, so the link to it is not shown to her.
    expect(dup.duplicateOf).toBeNull();
    // Ben drops the first; the duplicate goes on to him.
    await p.asBen.post(`/api/parking-tickets/${t.id}/decide`).send({ decision: 'void' }).expect(200);
    expect((await row(dup.id)).status).toBe('awaiting_approval');
    // The first ticket's inbox item was settled; only the second one waits.
    const open = await openItems();
    expect(open.map((i) => i.data.ticketId)).toEqual([dup.id]);
  });

  it('a non-PPA ticket always waits for review, and an already-paid number is caught', async () => {
    const p = await people();
    nextAnswer = answer({ issuing_agency: f('Cheltenham Township Police') });
    const t = await capture(p.asTerry);
    expect(t).toMatchObject({ status: 'needs_review', isPpa: false });
    expect((t.reviewReasons as string[]).join(' ')).toMatch(/Penny only pays PPA tickets/);
    await p.asTerry.post(`/api/parking-tickets/${t.id}/confirm`).send({}).expect(200);
    expect((await row(t.id)).status).toBe('needs_review');
    await p.asBen.post(`/api/parking-tickets/${t.id}/mark-paid`).send({ amountCents: 4000, confirmationNumber: 'CHT-1' }).expect(200);
    expect((await row(t.id)).status).toBe('paid');

    nextAnswer = answer({ issuing_agency: f('Cheltenham Township Police') });
    const again = await capture(p.asTess);
    expect((again.reviewReasons as string[]).join(' ')).toMatch(/Already paid/);
  });

  it('Ben answers in the inbox: Approve → ready to pay; Dispute and Don’t pay; only a signed-in admin', async () => {
    const p = await people();
    const id = await approvedTicket(p);
    expect(await row(id)).toMatchObject({ status: 'ready_to_pay', approvedAmountCents: 5100, approvedByName: 'Ben', approvedAuto: false });

    nextAnswer = answer({ citation_number: f('PA2') });
    const t2 = await capture(p.asTerry);
    nextAnswer = answer({ citation_number: f('PA3') });
    const t3 = await capture(p.asTerry);
    const items = await openItems();
    const item2 = items.find((i) => i.data.ticketId === t2.id)!;
    const item3 = items.find((i) => i.data.ticketId === t3.id)!;
    await p.asBen.post(`/api/inbox/${item2.id}/answer`).send({ answer: 'Dispute', outcome: 'declined' }).expect(200);
    await p.asBen.post(`/api/inbox/${item3.id}/answer`).send({ answer: "Don't pay" }).expect(200);
    expect((await row(t2.id)).status).toBe('disputed');
    expect((await row(t3.id)).status).toBe('void');

    // A technician cannot decide on the page either; a bot token cannot answer approvals.
    nextAnswer = answer({ citation_number: f('PA4') });
    const t4 = await capture(p.asTerry);
    await p.asTerry.post(`/api/parking-tickets/${t4.id}/decide`).send({ decision: 'approve' }).expect(403);
    const { token } = await makeToken(p.ben.id, ['missioncontrol:read', 'missioncontrol:write']);
    const item4 = (await openItems()).find((i) => i.data.ticketId === t4.id)!;
    const botAnswer = await request(app).post(`/api/inbox/${item4.id}/answer`).set('Authorization', `Bearer ${token}`).send({ outcome: 'approved' });
    expect(botAnswer.status).toBe(403);
    // Approving on the ticket page settles the inbox item too.
    await p.asBen.post(`/api/parking-tickets/${t4.id}/decide`).send({ decision: 'approve' }).expect(200);
    const [settled] = await db.select().from(inboxItems).where(eq(inboxItems.id, item4.id));
    expect(settled).toMatchObject({ status: 'approved', answeredByLabel: 'Ben' });
  });

  it('the auto-pay limit: off by default; on, a clean PPA ticket within it skips Ben; over it, unsure or edited ones do not', async () => {
    const p = await people();
    const s = await p.asTerry.get('/api/parking-tickets/settings').expect(200);
    expect(s.body).toMatchObject({ autoPayLimitCents: null, canEditLimit: false });
    await p.asMike.put('/api/parking-tickets/settings').send({ autoPayLimitCents: 6000 }).expect(403);
    await p.asBen.put('/api/parking-tickets/settings').send({ autoPayLimitCents: 6000, vehicles: ['Van 1', 'Van 2', 'Van 2 '] }).expect(200);
    expect((await p.asBen.get('/api/parking-tickets/settings')).body).toMatchObject({ autoPayLimitCents: 6000, vehicles: ['Van 1', 'Van 2'] });

    const clean = await capture(p.asTerry);
    expect(clean).toMatchObject({ status: 'ready_to_pay', approval: { auto: true, amountCents: 5100 } });
    expect(await openItems()).toHaveLength(0);
    expect((await db.select().from(notifications).where(eq(notifications.kind, 'parking_auto_approved'))).map((n) => n.userId)).toEqual([p.ben.id]);

    nextAnswer = answer({ citation_number: f('PA9'), fine_amount: f(76) });
    expect((await capture(p.asTerry)).status).toBe('awaiting_approval');

    nextAnswer = answer({ citation_number: f('PA10'), plate: f('ZKT4471', 0.6) });
    const unsure = await capture(p.asTerry);
    expect(unsure.status).toBe('needs_review');
    await p.asTerry.post(`/api/parking-tickets/${unsure.id}/confirm`).send({}).expect(200);
    expect((await row(unsure.id)).status).toBe('awaiting_approval');

    nextAnswer = answer({ citation_number: f('PA11') });
    const mine = await upload(p.asTerry);
    await p.asTerry.patch(`/api/parking-tickets/${mine.body.ticket.id}`).send({ fineCents: 4000 }).expect(200);
    await p.asTerry.post(`/api/parking-tickets/${mine.body.ticket.id}/read`).send({}).expect(200);
    expect((await row(mine.body.ticket.id)).status).toBe('awaiting_approval');
  });

  it('a payment field changed after approval sends the ticket back to Ben; Penny cannot be undercut mid-payment', async () => {
    const p = await people();
    const id = await approvedTicket(p);
    const { token } = await makeToken(p.ben.id);
    await tool(token, 'parking_ticket_claim', { ticketId: id }).expect(200);
    const blocked = await p.asTerry.patch(`/api/parking-tickets/${id}`).send({ fineCents: 9900 });
    expect(blocked.status).toBe(409);
    await tool(token, 'parking_ticket_report_failed', { ticketId: id, reason: 'PPA site down' }).expect(200);
    const changed = await p.asTerry.patch(`/api/parking-tickets/${id}`).send({ fineCents: 6100 }).expect(200);
    expect(changed.body).toMatchObject({ status: 'awaiting_approval', approval: null });
    expect((await openItems())[0]!.title).toMatch(/\$61\.00/);
  });
});

describe('Penny: claim and reports (PKT-070..076)', () => {
  it('lists approved tickets, claims atomically, and reports paid with a receipt filed in Files', async () => {
    const p = await people();
    const id = await approvedTicket(p);
    const penny = await makeToken(p.ben.id);
    const other = await makeToken(p.ben.id, undefined, 'Other bot');
    const ready = await tool(penny.token, 'parking_tickets_ready').expect(200);
    expect(ready.body.result.tickets).toHaveLength(1);
    expect(ready.body.result.tickets[0]).toMatchObject({ ticketId: id, citationNumber: 'PA12345678', plate: 'ZKT4471', plateState: 'PA', amount: 51, dueDate: '2026-12-24' });
    expect(ready.body.result.tickets[0].photos[0]).toMatch(/\/api\/parking-tickets\/.+\/images\/.+\/full$/);
    // Penny opens the photo with her token.
    const photoPath = new URL(ready.body.result.tickets[0].photos[0], 'http://x').pathname;
    await request(app).get(photoPath).set('Authorization', `Bearer ${penny.token}`).expect(200);

    // Reporting before claiming is refused; a second bot cannot claim it.
    const early = await tool(penny.token, 'parking_ticket_report_paid', { ticketId: id, confirmationNumber: 'PPA-1', amountPaid: 51, paidAt: new Date().toISOString(), receiptText: 'ok' });
    expect(early.status).toBe(409);
    await tool(penny.token, 'parking_ticket_claim', { ticketId: id }).expect(200);
    const second = await tool(other.token, 'parking_ticket_claim', { ticketId: id });
    expect(second.status).toBe(409);
    expect(second.body.error).toMatch(/Already claimed by Penny/);
    expect((await row(id)).status).toBe('sent_to_penny');

    // A receipt without the confirmation number is refused; a card number in the text never gets stored.
    const missing = await tool(penny.token, 'parking_ticket_report_paid', { ticketId: id, amountPaid: 51, paidAt: new Date().toISOString(), receiptText: 'ok' });
    expect(missing.status).toBeGreaterThanOrEqual(400);
    const noReceipt = await tool(penny.token, 'parking_ticket_report_paid', { ticketId: id, confirmationNumber: 'PPA-778899', amountPaid: 51, paidAt: new Date().toISOString() });
    expect(noReceipt.status).toBe(400);
    const paid = await tool(penny.token, 'parking_ticket_report_paid', {
      ticketId: id, confirmationNumber: 'PPA-778899', amountPaid: 51, paidAt: '2026-12-13T15:00:00Z', receiptText: 'Paid with card 4111 1111 1111 1111. Thank you.',
    }).expect(200);
    expect(paid.body.result).toMatchObject({ status: 'paid', differences: [] });
    const t = await row(id);
    expect(t).toMatchObject({ status: 'paid', confirmationNumber: 'PPA-778899', paidAmountCents: 5100, paidByName: 'Penny' });
    expect(t.receiptText).toBe('Paid with card [card number removed]. Thank you.');
    // Filed in Files › Parking tickets (admins only).
    const folder = (await db.execute<{ id: string; admins_only: boolean }>(sql`select id, admins_only from core.drive_folders where name = 'Parking tickets'`)).rows[0]!;
    expect(folder.admins_only).toBe(true);
    const items = (await db.execute<{ name: string; folder_id: string }>(sql`select name, folder_id from core.drive_items`)).rows;
    expect(items).toEqual([{ name: '2026-12-13 ticket PA12345678 ZKT4471 receipt.txt', folder_id: folder.id }]);
    // Terry and Ben are told.
    const notes = await db.select().from(notifications).where(eq(notifications.kind, 'parking_paid'));
    expect(notes.map((n) => n.userId).sort()).toEqual([p.ben.id, p.terry.id].sort());
    expect(notes.find((n) => n.userId === p.terry.id)!.title).toBe('Your parking ticket #PA12345678 is paid');
    // No more due reminders for a paid ticket.
    expect((await sendDueReminders(db, new Date('2026-12-23T15:00:00Z'))).checked).toBe(0);
  });

  it('report failed releases the claim and tells Ben; Try again sends it back to Penny', async () => {
    const p = await people();
    const id = await approvedTicket(p);
    const { token } = await makeToken(p.ben.id);
    await tool(token, 'parking_ticket_claim', { ticketId: id }).expect(200);
    await tool(token, 'parking_ticket_report_failed', { ticketId: id, reason: 'PPA says ticket not found' }).expect(200);
    expect(await row(id)).toMatchObject({ status: 'failed', claimedBy: null, failureReason: 'PPA says ticket not found' });
    expect((await db.select().from(notifications).where(eq(notifications.kind, 'parking_failed'))).map((n) => n.userId)).toEqual([p.ben.id]);
    await p.asMike.post(`/api/parking-tickets/${id}/retry`).send({}).expect(404);
    await p.asBen.post(`/api/parking-tickets/${id}/retry`).send({}).expect(200);
    expect((await row(id)).status).toBe('ready_to_pay');
  });

  it('report changed: within what Ben approved Penny goes ahead; more goes back to Ben and releases the claim', async () => {
    const p = await people();
    const id = await approvedTicket(p);
    const { token } = await makeToken(p.ben.id);
    await tool(token, 'parking_ticket_claim', { ticketId: id }).expect(200);
    const ok = await tool(token, 'parking_ticket_report_changed', { ticketId: id, ppaAmount: 51, detail: 'Same amount, different wording' }).expect(200);
    expect(ok.body.result).toMatchObject({ payNow: true, status: 'sent_to_penny' });
    const more = await tool(token, 'parking_ticket_report_changed', { ticketId: id, ppaAmount: 76, detail: 'Late penalty of $25 added' }).expect(200);
    expect(more.body.result).toMatchObject({ payNow: false, status: 'awaiting_approval' });
    expect(await row(id)).toMatchObject({ claimedBy: null, ppaAmountCents: 7600, approvedAmountCents: null });
    const [item] = await openItems();
    expect(item!.title).toBe('Pay ticket #PA12345678 $76.00 (plate ZKT4471 PA, due 2026-12-24)?');
    expect(item!.body).toMatch(/The PPA site now shows \$76\.00 \(the ticket said \$51\.00\)/);
    // Ben approves the higher amount; Penny can claim again.
    await p.asBen.post(`/api/inbox/${item!.id}/answer`).send({ outcome: 'approved' }).expect(200);
    expect(await row(id)).toMatchObject({ status: 'ready_to_pay', approvedAmountCents: 7600 });
  });

  it('a claim that runs out goes back to ready to pay', async () => {
    const p = await people();
    const id = await approvedTicket(p);
    const { token } = await makeToken(p.ben.id);
    await tool(token, 'parking_ticket_claim', { ticketId: id }).expect(200);
    expect(await releaseStaleClaims(db)).toBe(0);
    expect(await releaseStaleClaims(db, new Date(Date.now() + 61 * 60_000))).toBe(1);
    expect(await row(id)).toMatchObject({ status: 'ready_to_pay', claimedBy: null });
  });

  it('tool access: the scopes, and a person who manages parking tickets', async () => {
    const p = await people();
    await approvedTicket(p);
    const noScope = await makeToken(p.ben.id, ['purchasing:read']);
    expect((await tool(noScope.token, 'parking_tickets_ready')).status).toBe(403);
    const techToken = await makeToken(p.terry.id);
    const tech = await tool(techToken.token, 'parking_tickets_ready');
    expect(tech.status).toBe(403);
    const readOnly = await makeToken(p.ben.id, ['parkingtickets:read']);
    await tool(readOnly.token, 'parking_tickets_ready').expect(200);
    expect((await tool(readOnly.token, 'parking_ticket_claim', { ticketId: randomUUID() })).status).toBe(403);
    expect(redactCards('ref 1234567890123 card 5555-5555-5555-4444')).toBe('ref 1234567890123 card [card number removed]');
  });
});

describe('the GrokBot push (PKT-050..053)', () => {
  const grokOn = () => { process.env.GROK_WEBHOOK_URL = webhookUrl; process.env.GROK_WEBHOOK_KEY = 'test-webhook-only'; resetEnvCache(); };
  const firings = () => db.select().from(automationFirings).where(eq(automationFirings.rule, 'parking_ticket_grokbot'));

  it('is held while its switch is off (default) or OUTBOUND_ENABLED is off; then the outbox sends it once', async () => {
    const p = await people();
    grokOn();
    process.env.OUTBOUND_ENABLED = 'true';
    resetEnvCache();
    const id = await approvedTicket(p);
    let [fire] = await firings();
    expect(fire).toMatchObject({ status: 'held' });
    expect(fire!.summary).toMatch(/Penny switch is off/);
    expect(fire!.summary).not.toMatch(/\$/);
    expect(fire!.payload).toMatchObject({ type: 'parking_ticket_ready', ticket_id: id, citation_number: 'PA12345678', plate: 'ZKT4471', amount: 51, claim_with: { list: 'parking_tickets_ready', claim: 'parking_ticket_claim' } });
    expect(captures).toHaveLength(0);

    await setRuleSwitch(db, 'parking_ticket_grokbot', true, { id: p.ben.id, name: 'Ben' });
    process.env.OUTBOUND_ENABLED = 'false';
    resetEnvCache();
    expect(await sendQueuedTicketPushes(db)).toEqual({ sent: 0, waiting: 1, dropped: 0 });
    process.env.OUTBOUND_ENABLED = 'true';
    resetEnvCache();
    expect(await sendQueuedTicketPushes(db)).toEqual({ sent: 1, waiting: 0, dropped: 0 });
    expect(await sendQueuedTicketPushes(db)).toEqual({ sent: 0, waiting: 0, dropped: 0 });
    expect(captures).toHaveLength(1);
    [fire] = await firings();
    expect(fire!.status).toBe('sent');
  });

  it('with both on it is sent at once, once per approval; a held push for a ticket no longer ready is dropped', async () => {
    const p = await people();
    grokOn();
    await setRuleSwitch(db, 'parking_ticket_grokbot', true, { id: p.ben.id, name: 'Ben' });
    process.env.OUTBOUND_ENABLED = 'true';
    resetEnvCache();
    const id = await approvedTicket(p);
    expect(captures).toHaveLength(1);
    const { pushReadyTicket } = await import('../../server/parking/grokbot');
    await pushReadyTicket(db, await row(id));
    expect(captures).toHaveLength(1);

    process.env.OUTBOUND_ENABLED = 'false';
    resetEnvCache();
    nextAnswer = answer({ citation_number: f('PA77') });
    const t2 = await approvedTicketFor(p, 'PA77');
    const { token } = await makeToken(p.ben.id);
    await tool(token, 'parking_ticket_claim', { ticketId: t2 }).expect(200);
    process.env.OUTBOUND_ENABLED = 'true';
    resetEnvCache();
    expect(await sendQueuedTicketPushes(db)).toEqual({ sent: 0, waiting: 0, dropped: 1 });
  });
});

async function approvedTicketFor(p: Awaited<ReturnType<typeof people>>, num: string) {
  nextAnswer = answer({ citation_number: f(num) });
  const t = await capture(p.asTerry);
  const item = (await openItems()).find((i) => i.data.ticketId === t.id)!;
  await p.asBen.post(`/api/inbox/${item.id}/answer`).send({ outcome: 'approved' }).expect(200);
  return t.id;
}

describe('reminders and the scheduled runs (PKT-080..082)', () => {
  it('reminds Ben of unpaid tickets due within 3 days, once, and again when overdue', async () => {
    const p = await people();
    const t = await capture(p.asTerry);
    const at = (iso: string) => new Date(iso);
    expect((await sendDueReminders(db, at('2026-12-15T15:00:00Z'))).sent).toBe(0);
    expect((await sendDueReminders(db, at('2026-12-22T15:00:00Z'))).sent).toBe(1);
    expect((await sendDueReminders(db, at('2026-12-23T15:00:00Z'))).sent).toBe(0);
    expect((await sendDueReminders(db, at('2026-12-26T15:00:00Z'))).sent).toBe(1);
    const notes = await db.select().from(notifications).where(eq(notifications.kind, 'parking_due'));
    expect(notes.map((n) => [n.userId, n.title])).toEqual([
      [p.ben.id, 'Parking ticket #PA12345678 is due 2026-12-24'],
      [p.ben.id, 'Parking ticket #PA12345678 is overdue (was due 2026-12-24)'],
    ]);
    await p.asBen.post(`/api/parking-tickets/${t.id}/decide`).send({ decision: 'dispute' }).expect(200);
    expect((await sendDueReminders(db, at('2026-12-27T15:00:00Z'))).checked).toBe(0);
  });

  it('the scheduled runs are registered and in vercel.json; a reading the phone never started happens there', async () => {
    const p = await people();
    const names = listJobs().map((j) => j.name);
    expect(names).toEqual(expect.arrayContaining(['parking-tickets-daily', 'parking-tickets-frequent']));
    const crons: Array<{ path: string; schedule: string }> = JSON.parse(readFileSync('vercel.json', 'utf8')).crons;
    for (const j of listJobs().filter((x) => x.name.startsWith('parking-'))) expect(crons).toContainEqual({ path: `/api/jobs/${j.name}`, schedule: j.schedule });
    const up = await upload(p.asTerry);
    expect(up.body.ticket).toMatchObject({ status: 'new', readStatus: 'pending' });
    const res = await request(app).get('/api/jobs/parking-tickets-frequent').set('Authorization', `Bearer ${process.env.CRON_SECRET}`);
    expect(res.status).toBe(200);
    expect((await row(up.body.ticket.id)).status).toBe('awaiting_approval');
    void readTicket;
  });
});

describe('who sees what (PKT-090..094)', () => {
  it('technicians see only their own tickets (with their amount); managers see all with totals and CSV', async () => {
    const p = await people();
    const terryT = await capture(p.asTerry);
    nextAnswer = answer({ citation_number: f('PA2'), fine_amount: f(36) });
    const tessT = await capture(p.asTess, { vehicle: 'Van 1' });

    const terryList = await p.asTerry.get('/api/parking-tickets').expect(200);
    expect(terryList.body.tickets.map((t: { id: string }) => t.id)).toEqual([terryT.id]);
    expect(terryList.body).toMatchObject({ manage: false, totals: null });
    expect(terryList.body.tickets[0].payAmountCents).toBe(5100);
    await p.asTerry.get(`/api/parking-tickets/${tessT.id}`).expect(404);
    await p.asTerry.patch(`/api/parking-tickets/${tessT.id}`).send({ location: 'x' }).expect(404);
    await p.asTerry.get(`/api/parking-tickets/${tessT.id}/images/${(tessT.images as Array<{ id: string }>)[0]!.id}/full`).expect(404);
    await p.asTerry.get('/api/parking-tickets/export.csv').expect(403);
    // Mike (Project Manager) takes tickets too, but sees only his own.
    expect((await p.asMike.get('/api/parking-tickets').expect(200)).body.tickets).toEqual([]);
    // Virtual assistants have no parking tickets by default.
    await p.asVal.get('/api/parking-tickets').expect(403);
    expect((await upload(p.asVal)).status).toBe(403);

    const all = await p.asBen.get('/api/parking-tickets').expect(200);
    expect(all.body.tickets).toHaveLength(2);
    expect(all.body.totals.byPerson).toEqual([{ name: 'Terry', count: 1, cents: 5100 }, { name: 'Tess', count: 1, cents: 3600 }]);
    expect(all.body.totals.byVehicle).toEqual(expect.arrayContaining([{ vehicle: 'Van 1', count: 1, cents: 3600 }]));
    expect(all.body.totals.byMonth).toEqual([{ month: '2026-12', count: 2, cents: 8700 }]);
    const csv = await p.asBen.get('/api/parking-tickets/export.csv').expect(200);
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    expect(csv.text.split('\r\n')[0]).toMatch(/^Ticket number,Status,Plate/);
    expect(csv.text).toMatch(/PA2,Waiting for Ben,ZKT4471,PA,2026-12-10/);

    // Today: a "Parking ticket" button for the technician, no amounts on the card.
    const today = await p.asTerry.get('/api/today').expect(200);
    const card = today.body.cards.find((c: { id: string }) => c.id === 'parking-tickets');
    expect(card).toMatchObject({ action: { label: 'Parking ticket', href: '/parking-tickets/new' }, count: 1 });
    expect(JSON.stringify(card)).not.toMatch(/\$|5100|51\.00/);
  });

  it('the module defaults per role, the job on a ticket, and the vehicle remembered', async () => {
    const p = await people();
    const [job] = await db.insert(projects).values({ name: 'Smith theater' }).returning();
    const t = await capture(p.asTerry, { jobId: job!.id, vehicle: 'Van 3' });
    expect(t.job).toEqual({ id: job!.id, name: 'Smith theater' });
    const s = await p.asTerry.get('/api/parking-tickets/settings').expect(200);
    expect(s.body.lastVehicle).toBe('Van 3');
    const roles = await p.asBen.get('/api/admin/roles').expect(200);
    const lvl = (key: string) => roles.body.find((r: { key: string }) => r.key === key)?.permissions?.parkingtickets;
    expect([lvl('technician'), lvl('project_manager'), lvl('virtual_assistant')]).toEqual(['edit', 'edit', 'none']);
  });
});
