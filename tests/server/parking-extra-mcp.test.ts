import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { beforeEach, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { auditLog, files, parkingTicketImages, parkingTickets, userPermissionOverrides } from '@shared/schema';
import { app, db, resetDb } from './helpers';
import { botTokens, listTools } from './projects/bot-tools';

beforeEach(async () => { await resetDb(); });
const call = (token: string, name: string, args: object = {}) =>
  request(app).post('/api/agent/tools/parking_' + name).set('Authorization', 'Bearer ' + token).send(args);
const names = async (token: string) => (await listTools(token)).map(t => t.name).filter(n => n.startsWith('parking_'));

it('scopes discovery and attachments to the ticket owner, hides unrelated files, and excludes receipt contents', async () => {
  const { bot, mint } = await botTokens('Ticket fixture', 'technician');
  const read = await mint(['parkingtickets:read']);
  const write = await mint(['parkingtickets:write']);
  expect(await names(read)).toEqual(expect.arrayContaining(['parking_tickets_list', 'parking_ticket_inspect']));
  for (const name of ['parking_ticket_get', 'parking_tickets_ready', 'parking_tickets_export', 'parking_jobs_list', 'parking_settings_get']) {
    expect(await names(read)).not.toContain(name);
  }
  expect(await names(write)).toEqual(expect.arrayContaining(['parking_jobs_list', 'parking_settings_get']));
  const ticketId = randomUUID();
  const other = randomUUID();
  const file = async (entityId: string) => (await db.insert(files).values({
    module: 'parkingtickets', entity: 'parking_ticket', entityId, storageKey: 'private-' + randomUUID(), filename: 'private-name',
    contentType: 'image/png', size: 135, sha256: 'private-hash',
  }).returning())[0];
  const receipt = await file(ticketId), picture = await file(ticketId), wrong = await file(other);
  await db.insert(parkingTickets).values([
    { id: ticketId, clientId: randomUUID(), takenById: bot.id, status: 'paid', citationNumber: 'TEST-A', receiptFileId: receipt.id,
      receiptText: 'private-text', receiptUrl: 'https://example.test/private-url', paidAmountCents: 5100 },
    { id: other, clientId: randomUUID(), takenById: randomUUID(), citationNumber: 'TEST-B' },
  ]);
  await db.insert(parkingTicketImages).values([
    { ticketId, position: 0, fileId: picture.id, width: 220, height: 300 }, { ticketId, position: 1, fileId: wrong.id },
  ]);
  expect((await call(read, 'tickets_list', { q: 'TEST-', includeTotals: true }).expect(200)).body.result)
    .toMatchObject({ tickets: [{ ticketId, paidAmountCents: 5100 }], pageTotals: null });
  await call(read, 'tickets_list', { takenById: bot.id }).expect(400);
  await call(read, 'tickets_export').expect(403);
  await call(read, 'ticket_inspect', { ticketId: other }).expect(404);
  const detail = await call(read, 'ticket_inspect', { ticketId }).expect(200);
  expect(detail.body.result).toMatchObject({ photos: [{ width: 220, height: 300, bytes: 135 }],
    receipt: { hasText: true, hasExternalLink: true, file: { bytes: 135, path: '/api/parking-tickets/' + ticketId + '/receipt' } } });
  expect(detail.text).not.toMatch(/private-|storageKey|receiptUrl|receiptText/);
  await db.update(parkingTickets).set({ receiptFileId: wrong.id }).where(eq(parkingTickets.id, ticketId));
  expect((await call(read, 'ticket_inspect', { ticketId })).body.result.receipt.file).toBeNull();
  await db.insert(userPermissionOverrides).values({ userId: bot.id, module: 'parkingtickets', level: 'none' });
  await call(read, 'ticket_inspect', { ticketId }).expect(403);
});

it('paginates manager totals and logs only CSV export counts and offsets', async () => {
  const { bot, mint } = await botTokens('Parking manager', 'admin');
  const token = await mint(['parkingtickets:read']);
  await db.insert(parkingTickets).values([
    { clientId: randomUUID(), takenById: bot.id, citationNumber: 'TEST-1', vehicle: '=FORMULA', fineCents: 1200 },
    { clientId: randomUUID(), takenById: randomUUID(), citationNumber: 'TEST-2', fineCents: 1600 },
  ]);
  const first = (await call(token, 'tickets_list', { limit: 1, includeTotals: true }).expect(200)).body.result;
  expect(first.nextOffset).toBe(1);
  expect(first.pageTotals.byMonth[0].count).toBe(1);
  const second = (await call(token, 'tickets_list', { limit: 1, offset: 1 }).expect(200)).body.result;
  expect(second.nextOffset).toBeNull();
  expect(second.tickets[0].ticketId).not.toBe(first.tickets[0].ticketId);
  const exportPage = (await call(token, 'tickets_export', { mine: true }).expect(200)).body.result;
  expect(exportPage.count).toBe(1);
  expect(exportPage.csv).toContain("'=FORMULA");
  expect(exportPage.csv).not.toContain('TEST-2');
  expect(await db.select().from(auditLog).where(eq(auditLog.action, 'parking.exported'))).toMatchObject([
    { actorKind: 'bot', actorUserId: bot.id, after: { count: 1, offset: 0 } },
  ]);
});
