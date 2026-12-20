import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { db, createUser, loggedIn, resetDb } from './helpers';
import { customers, calendarBookings } from '@shared/schema';
import { consultations } from '@shared/schema/consultations';
import { resetEnvCache } from '../../server/env';
import { setProposalsContext } from '../../server/proposals';
import { os } from '../../server/proposals/os/context';
import {
  recordingTime,
  matchVisit,
  consultationVisit,
  corroborates,
} from '../../server/proposals/consultations/estimate-match';
import { pasteKey, checkSalesKey } from '../../server/proposals/consultations/settings';
import { fileRecording, normalizePlaudPayload } from '../../server/proposals/consultations/intake';
import { processConsultation } from '../../server/proposals/consultations/process';

const at = new Date();
const visit = {
  eventType: 'consultation',
  title: 'Consultation (Audio) - Taylor Smith',
  description: 'Taylor Smith (215) 555-0104',
  location: '23 Example Way, Media, PA 19063',
  startsAt: new Date(+at - 300000),
  endsAt: new Date(+at + 300000),
};
const spoken = 'Install two speakers in the Den.';
const transcript = 'Hello Taylor. ' + spoken;
const fake = () =>
  vi.fn(async (_url: string, _options?: RequestInit) =>
    Response.json({
      status: 'completed',
      usage: { input_tokens: 500, output_tokens: 100 },
      output: [
        {
          type: 'message',
          content: [
            {
              type: 'output_text',
              text: JSON.stringify({
                title: 'Sound system',
                summary: 'Speakers in the Den',
                scope: 'Install speakers in the Den.',
                items: [
                  {
                    productId: 'spk',
                    room: 'Den',
                    quantity: 2,
                    system: 'Audio',
                    citations: [spoken],
                    basis: 'requested',
                    reason: '',
                  },
                ],
                questions: [],
                assumptions: [],
              }),
            },
          ],
        },
      ],
    }),
  );

beforeEach(async () => {
  vi.stubEnv('DATA_ENCRYPTION_KEY', Buffer.alloc(32, 3).toString('base64'));
  resetEnvCache();
  await resetDb();
  setProposalsContext(undefined);
  await os();
  await pasteKey(db, 'openai', 'sk-testing-not-a-provider-key', null);
  await checkSalesKey(db, async () => ({ passed: true }));
  await db.insert(calendarBookings).values(visit);
  await db.execute(sql`insert into proposals.products(id,tenant_id,name,manufacturer,sku,sku_norm,pricing_status,search_text,price_cents,labor_hours,created_at,updated_at)
   values('spk','protech','Test speaker','Test','SPK1','spk1','verified','test speaker',5000,0.5,'2024','2024')`);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  resetEnvCache();
  setProposalsContext(undefined);
});
it('matches a new untagged sales visit, files one priced internal proposal and reuses the client', async () => {
  const fetch = fake();
  vi.stubGlobal('fetch', fetch);
  const data = normalizePlaudPayload({ id: 'recording', title: 'Afternoon', transcript });
  data.recordedAt = at;
  const { consultation } = await fileRecording(db, data, 'plaud');
  expect(consultation.status).toBe('received');
  const result = await processConsultation(db, consultation.id);
  expect(result?.status, result?.reason ?? undefined).toBe('draft_ready');
  expect((await fileRecording(db, data, 'plaud')).created).toBe(false);
  expect(fetch).toHaveBeenCalledTimes(1);
  const [rec] = await db.select().from(consultations);
  const match = await matchVisit(db, await consultationVisit(db, at), null, true);
  expect(match.customerId).toBe(rec.customerId);
  expect(await db.select().from(customers)).toHaveLength(1);
  const rows = (await db.execute(sql`select status,content from proposals.quotes`)).rows;
  expect(rows).toHaveLength(1);
  expect(rows[0].status).toBe('open');
  const quote = JSON.parse(String(rows[0].content));
  expect(quote).toMatchObject({ taxBps: 600, laborTaxBps: 0, crew: 'standard' });
  expect(quote.lines.filter((l: { ruleKey: string }) => l.ruleKey)).toHaveLength(2);
});
it('isolates Studio from customer, quote, opportunity and billing replay, and denies injected plans', async () => {
  await db.execute(
    sql`insert into proposals.clients(id,tenant_id,name,rev,created_at,updated_at) values('c1','protech','CONTAMINATION',1,'2024','2024')`,
  );
  await db.execute(
    sql`insert into proposals.opportunities(id,tenant_id,client_id,name,stage,rev,created_at,updated_at) values('o1','protech','c1','CONTAMINATION','new',1,'2024','2024')`,
  );
  await db.execute(sql`insert into proposals.transcripts(id,tenant_id,opportunity_id,title,source_kind,source_name,source_key,content_hash,transcript,segments,status,created_at,updated_at)
   values('tr1','protech','o1','CONTAMINATION','plaud-mcp',${at.toISOString()},'k','hash',${transcript},'[]','imported','2024','2024')`);
  const path = '/api/proposals/os/consultations/estimates/studio/tr1';
  await createUser({ email: 'tech@example.com', role: 'technician' });
  await (await loggedIn('tech@example.com')).get(path).expect(403);
  await createUser({ email: 'admin@example.com', role: 'admin' });
  const user = await loggedIn('admin@example.com');
  const fetch = fake();
  vi.stubGlobal('fetch', fetch);
  await user
    .post(path)
    .send({ requestId: randomUUID(), items: ['not allowed'] })
    .expect(400);
  const initial = await user.post(path).send({ requestId: randomUUID() }).expect(200);
  expect(initial.body.run).toMatchObject({
    status: 'completed',
    report: { customer: 'Taylor Smith', hours: 1, taxPercent: 6, equipmentCents: 10000 },
  });
  const again = await user.post(path).send({ requestId: randomUUID() }).expect(200);
  expect(again.body.run.id).toBe(initial.body.run.id);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch.mock.calls[0][1]?.body).not.toContain('CONTAMINATION');
  expect(await db.select().from(customers)).toHaveLength(0);
  expect((await db.execute(sql`select id from proposals.quotes`)).rows).toHaveLength(0);
});
it('refuses ambiguous visits and conflicting identities and converts recorder-local timestamps', async () => {
  expect(recordingTime('PLAUD · Feb 3, 2025 · 3:15 PM ET')?.toISOString()).toBe('2025-02-03T20:15:00.000Z');
  const one = await consultationVisit(db, at);
  expect(corroborates(one!, 'This is unrelated.')).toBe(false);
  await db.insert(customers).values({ displayName: 'Someone Else', phone: '2155550104' });
  expect((await matchVisit(db, one, null, true)).conflict).toBe(true);
  await db.insert(calendarBookings).values({ ...visit, title: 'Consultation - Different Person' });
  expect(await consultationVisit(db, at)).toBeNull();
});
