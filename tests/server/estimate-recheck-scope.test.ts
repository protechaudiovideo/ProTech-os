import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { expect, it, beforeEach } from 'vitest';
import { db, resetDb } from './helpers';
import { setProposalsContext } from '../../server/proposals';
import { os } from '../../server/proposals/os/context';
import { recheckScope } from '../../server/proposals/consultations/estimate-dependencies';

const report = {
  scope: '',
  summary: '',
  items: [{ name: 'IP camera', sku: 'test', quantity: 2, hours: 0, equipmentCents: 0, evidence: '', room: 'Outside' }],
};
beforeEach(async () => {
  await resetDb();
  setProposalsContext(undefined);
  await os();
});

it('rechecks only the matching native recording with its own installer notes, without quoting private content', async () => {
  const id = randomUUID(),
    request = randomUUID(),
    run = randomUUID();
  const segments = JSON.stringify([{ text: 'Personal text. Install six cameras.' }]);
  const draft = JSON.stringify({ runId: request });
  await db.execute(sql`insert into proposals.consultations(id,source,title,segments,draft,operator_notes)
 values(${id},'paste','Private',${segments}::jsonb,${draft}::jsonb,'Install three cameras.')`);
  await db.execute(
    sql`insert into proposals.consultation_runs(id,consultation_id,kind) values(${request},${id},'draft')`,
  );
  await db.execute(sql`insert into proposals.estimate_runs(id,tenant_id,kind,source_id,request_id,status)
 values(${run},'protech','native',${id},${request},'completed')`);
  const issues = await recheckScope(db, 'native', id, run, report);
  expect(issues).toHaveLength(1);
  expect(issues[0]).toContain('3 or more');
  expect(issues[0]).not.toMatch(/private|personal|six/i);
  expect((await recheckScope(db, 'native', randomUUID(), run, report))[0]).toContain('unavailable');
  await db.execute(sql`update proposals.consultations set draft=null where id=${id}`);
  expect((await recheckScope(db, 'native', id, run, report))[0]).toContain('unavailable');
});

it('reads only an eligible Studio source and never rechecks a blind calibration', async () => {
  const run = randomUUID();
  await db.execute(sql`insert into proposals.clients(id,tenant_id,name,rev,created_at,updated_at)
 values('c','protech','Private',0,'today','today');
 insert into proposals.opportunities(id,tenant_id,client_id,name,stage,rev,created_at,updated_at)
 values('o','protech','c','Consultation','discovery',0,'today','today');
 insert into proposals.transcripts(id,tenant_id,opportunity_id,title,source_kind,source_key,content_hash,transcript,segments,status,created_at,updated_at)
 values('t','protech','o','Review','plaud-mcp','key','hash','Install four cameras.','[]','imported','today','today')`);
  await db.execute(sql`insert into proposals.estimate_runs(id,tenant_id,kind,source_id,request_id,status)
 values(${run},'protech','studio','t',${randomUUID()},'completed')`);
  expect((await recheckScope(db, 'studio', 't', run, report))[0]).toContain('4 or more');
  expect((await recheckScope(db, 'studio', 'blind:' + 'a'.repeat(64), run, report))[0]).toContain('unavailable');
  await db.execute(sql`update proposals.transcripts set source_kind='agent' where id='t'`);
  expect((await recheckScope(db, 'studio', 't', run, report))[0]).toContain('unavailable');
});
