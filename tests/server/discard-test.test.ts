import { it, expect } from 'vitest';
import request from 'supertest';
import { sql } from 'drizzle-orm';
import { app, db, resetDb, createUser } from './helpers';
import { customers, apiTokens } from '@shared/schema';
import { sha256 } from '../../server/lib/crypto';
import { newProposalForCustomer } from '../../server/proposals/os/actions';
import { DRAFTER_PRINCIPAL } from '../../server/proposals/consultations/materialize';
import { getQuote, getTenant } from '../../server/proposals/services/repo';
import { os, systemPrincipal } from '../../server/proposals/os/context';
import { executeMutation } from '../../server/proposals/services/workspace';
import { setProposalsContext } from '../../server/proposals';
it('only discards the exact private consultation chain and keeps the imported original and recording', async () => {
  await resetDb();
  setProposalsContext(undefined);
  const actor = await createUser({ email: 'test-admin@example.org', role: 'admin' });
  const token = async (scopes: string[]) => {
    const t = 'ptos_' + crypto.randomUUID().replaceAll('-', '') + crypto.randomUUID().replaceAll('-', '');
    await db
      .insert(apiTokens)
      .values({ name: 'Review', tokenHash: sha256(t), tokenPrefix: t.slice(0, 12), userId: actor.id, scopes });
    return t;
  };
  const good = await token(['proposals:write', 'crm:read']);
  const [owner] = await db.insert(customers).values({ displayName: 'Synthetic' }).returning();
  const customerId = owner!.id;
  const { ctx, tenantId } = await os();
  const make = () => newProposalForCustomer(db, DRAFTER_PRINCIPAL, { customerId, name: 'Sample' });
  const keepQuoteId = (await make()).quoteId;
  await db.execute(sql`update proposals.quotes set source='dtools',dtools_id='orig' where id=${keepQuoteId}`);
  const original = await getQuote(ctx.db, tenantId, keepQuoteId);
  const first = await make();
  const versions = [];
  let q = (await getQuote(ctx.db, tenantId, first.quoteId))!;
  const opportunityId = q.opportunityId;
  const consultationId = crypto.randomUUID();
  for (let i = 0; i < 5; i++) {
    if (i) {
      const out = await executeMutation(ctx, systemPrincipal(tenantId, 'Test'), {
        revision: Number((await getTenant(ctx.db, tenantId)).revision),
        command: { type: 'quote.duplicate', quoteId: q.id },
      });
      q = (await getQuote(ctx.db, tenantId, out.selectedId!))!;
    }
    versions.push({ id: q.id, rev: Number(q.rev) });
  }
  await db.execute(
    sql`insert into proposals.consultations(id,title,source,status,customer_id,quote_id,opportunity_id,transcript) values(${consultationId},'Sample','plaud','draft_ready',${customerId},${q.id},${opportunityId},'Preserve me')`,
  );
  for (const v of versions)
    await db.execute(
      sql`insert into proposals.consultation_runs(consultation_id,kind,status,quote_id) values(${consultationId},'draft','needs_person',${v.id})`,
    );
  const payload = { consultationId, opportunityId, versions, keepQuoteId };
  const call = (t: string, options = {}) =>
    request(app)
      .post('/api/agent/tools/proposals_discard_test_opportunity')
      .set('Authorization', 'Bearer ' + t)
      .send({ ...payload, ...options });
  expect([403, 404]).toContain((await call(await token(['proposals:write']))).status);
  await db.execute(
    sql`insert into core.network_plans(quote_id,revision,basis,plan,result,applied) values(${q.id},${q.rev},'fixture','{}','{}',true)`,
  );
  expect((await call(good, { confirmDelete: true })).status).toBe(409);
  await db.execute(sql`update core.network_plans set applied=false where quote_id=${q.id}`);
  await db.execute(
    sql`insert into core.engineering_tests(quote_id,quote_rev,test_key,basis,critical,title,steps,equipment) values(${q.id},${q.rev},'sample','test',true,'Example','[]','[]')`,
  );
  expect((await call(good, { confirmDelete: true })).status).toBe(409);
  await db.execute(
    sql`update core.engineering_tests set finding_id='automated',outcome='passed' where quote_id=${q.id}`,
  );
  expect((await call(good, { confirmDelete: true })).status).toBe(409);
  await db.execute(sql`update core.engineering_tests set outcome=null,history='[{}]' where quote_id=${q.id}`);
  expect((await call(good, { confirmDelete: true })).status).toBe(409);
  await db.execute(sql`update core.engineering_tests set history='[]' where quote_id=${q.id}`);
  const preview = await call(good);
  expect(preview.body.result.automaticBenchChecks).toBe(1);
  expect(preview.body.result.automaticNetworkSnapshots).toBe(1);
  expect(preview.status, preview.text).toBe(200);
  expect(preview.body.result.deleted).toBe(false);
  expect((await call(good, { confirmDelete: true, versions: versions.slice(1) })).status).toBe(409);
  expect((await call(good, { confirmDelete: true, keepQuoteId: q.id })).status).toBe(409);
  await db.execute(
    sql`update core.engineering_presentations set presented_at=now() where quote_id=${first.quoteId}`,
  );
  expect((await call(good, { confirmDelete: true })).status).toBe(409);
  await db.execute(
    sql`update core.engineering_presentations set presented_at=null where quote_id=${first.quoteId}`,
  );
  const deleted = await call(good, { confirmDelete: true });
  expect(deleted.status, deleted.text).toBe(200);
  expect(deleted.body.result.deleted).toBe(true);
  expect(await getQuote(ctx.db, tenantId, keepQuoteId)).toEqual(original);
  expect(
    (await db.execute(sql`select id from proposals.quotes where opportunity_id=${opportunityId}`)).rows,
  ).toHaveLength(0);
  expect(
    (
      await db.execute(
        sql`select status,quote_id,opportunity_id,transcript from proposals.consultations where id=${consultationId}`,
      )
    ).rows[0],
  ).toEqual({ status: 'needs_person', quote_id: null, opportunity_id: null, transcript: 'Preserve me' });
  expect((await call(good, { confirmDelete: true })).status).toBe(409);
});
