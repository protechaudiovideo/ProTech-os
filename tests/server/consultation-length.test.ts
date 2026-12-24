import { beforeEach, expect, it } from 'vitest';
import { customers } from '@shared/schema';
import { eq, sql } from 'drizzle-orm';
import { consultations } from '../../shared/schema/consultations';
import { fileRecording, normalizePlaudPayload } from '../../server/proposals/consultations/intake';
import { db, resetDb } from './helpers';

beforeEach(resetDb);

const summary = 's'.repeat(20_000) + ' Keep the existing TV.';
const transcript = 'a'.repeat(400_000) + '\nClient: Prewire only.';

it('keeps the end of a long PLAUD summary, transcript and speaker turn', async () => {
  const rec = normalizePlaudPayload({ id: 'long', summary, transcript });
  const { consultation } = await fileRecording(db, rec, 'zapier');
  expect(consultation.summary).toBe(summary);
  expect(consultation.transcript).toBe(transcript);
  expect(consultation.segments.at(-1)?.text).toBe('Prewire only.');
  expect(consultation.segments[0]?.text.length).toBe(400_000);
});

it('accepts complete large arrays but still rejects incomplete pages', () => {
  const turns = Array.from({ length: 20_001 }, (_, i) => ({ speaker: 'Owner', text: String(i) }));
  turns[0]!.text = summary;
  const rec = normalizePlaudPayload({ transcript: turns });
  expect(rec.segments[0]?.text).toBe(summary);
  expect(rec.transcript?.endsWith('Owner: 20000')).toBe(true);
  expect(() => normalizePlaudPayload({ transcript: turns, nextCursor: 'more' })).toThrow('Incomplete transcript');
});

it('restores matching legacy prefixes on redelivery only, preserving existing status and quote locks', async () => {
  const send = (summary: string, transcript: string) =>
    fileRecording(db, normalizePlaudPayload({ id: 'same', title: '[Client] Visit', summary, transcript }), 'zapier');
  const first = await send(summary.slice(0, 20_000), transcript.slice(0, 400_000));
  expect((await send('changed ' + summary, 'changed ' + transcript)).updated).toBe(false);
  const repaired = await send(summary, transcript);
  expect(repaired.updated).toBe(true);
  expect(repaired.consultation).toMatchObject({ id: first.consultation.id, summary, transcript, status: 'needs_person' });
  expect((await send(summary, transcript)).updated).toBe(false);
  const [customer] = await db.insert(customers).values({displayName:'Example'}).returning();
  const d = new Date().toISOString();
  await db.execute(sql`insert into proposals.tenants(id,name,company,created_at,updated_at) values('protech','Example','{}',${d},${d})`);
  await db.execute(sql`insert into proposals.clients(id,tenant_id,name,rev,created_at,updated_at,customer_id)
    values('c1','protech','Cedar Hill',1,${d},${d},${customer!.id})`);
  await db.execute(sql`insert into proposals.opportunities(id,tenant_id,client_id,name,stage,rev,created_at,updated_at)
    values('o1','protech','c1','Cedar Hill theater','proposal',1,${d},${d})`);
  await db.execute(sql`insert into proposals.quotes(id,tenant_id,opportunity_id,number,version,status,expires_on,content,rev,created_at,updated_at)
    values('saved','protech','o1','p1',1,'presented','2035-12-01','{}',1,${d},${d})`);
  await db.update(consultations).set({ quoteId: 'saved', summary: summary.slice(0, 20_000) })
    .where(eq(consultations.id, first.consultation.id));
  expect((await send(summary, transcript)).updated).toBe(false);
});

it('restores a clipped array turn without replacing any other speaker or changing the transcript on a conflicting replay', async () => {
  const send = (text: string, speaker = 'Installer') => fileRecording(db, normalizePlaudPayload({
    id: 'turn', transcript: [{ speaker: 'Owner', text }, { speaker, text: 'Understood.' }],
  }), 'plaud');
  await send(summary.slice(0, 20_000));
  expect((await send(summary, 'Other')).updated).toBe(false);
  const repaired = await send(summary);
  expect(repaired.consultation.segments[0]?.text).toBe(summary);
  expect(repaired.consultation.transcript).toBe('Owner: ' + summary + '\nInstaller: Understood.');
});
