import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { and, desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { atLeast } from '@shared/modules';
import { engineeringTests as tests } from '@shared/schema/engineering-tests';
import { engineeringSettings as settings } from '@shared/schema/engineering';
import { users } from '@shared/schema/core';
import type { BenchView, TestEvent } from '@shared/engineering-tests';
import type { Db } from '../db';
import { currentPrincipal } from '../access/middleware';
import { loadPrincipal, type Principal } from '../access/permissions';
import { badRequest, forbidden, conflict, notFound, parseBody } from '../lib/http';
import { rateLimit } from '../lib/rate-limit';
import { audit } from '../core/audit';
import { notify } from '../platform/notifications';
import { postInboxItem } from '../inbox/store';
import { PROTECH_TENANT } from '../proposals/services/tenants';
import { environment } from './settings';
import { loadContext } from './context';
import { activate, addTest, availability, basis, kit } from './bench-sync';
import { inventory, link, source, sourcing } from './bench-sourcing';
import { testOrderHold, testPurchasePolicy } from './bench-purchases';
import { lockProtection } from './protection';

const text = z.string().trim().min(1).max(1500);
const id = z.string().uuid();
const key = z.string().min(1).max(120);
// A route task is resolved by an installer recording actual runs, never by
// counting a spool, attaching a plan or approving a parts allowance.
function measuredRuns(observations: string[], equipment: { name: string; quantity: number }) {
  const [route, cable] = observations;
  if (!route || !cable || cable.length < 10) return false;
  const unsure = /[~?]|\b(?:about|approx\w*|estimat\w*|tbd|unknown|guess\w*|unverified|predicted|unmeasured|not measured|to measure|assum\w*|maybe|roughly)\b/i;
  if (unsure.test(route) || unsure.test(cable) || /[-−–]\s*\d+(?:\.\d+)?\s*(?:ft|feet|foot|m|met(?:er|re)s?)\b/i.test(route))
    return false;
  if (/\b(?:spools?|boxes|box|reels?|plan|drawing|allowance|scaled)\b/i.test(route)) return false;
  const runs = route.split(/\n|;/).map(s => s.trim()).filter(Boolean);
  const devices = /\b(?:cameras?|speakers?|door[ -]?(?:bells?|stations?|access|readers?|strikes?|controllers?)|electric strikes?|access control|readers?|strikes?|controllers?|hubs?|access points?|keypads?|intercoms?)\b/i.test(equipment.name) &&
    !/\b(?:cables?|wires?|spool|bulk|wire)\b/i.test(equipment.name);
  if (devices && runs.length < equipment.quantity) return false;
  return runs.every(run => {
    const lengths = [...run.matchAll(/\b(\d+(?:\.\d+)?)\s*(?:ft|feet|foot|m|met(?:er|re)s?)\b/gi)];
    if (lengths.length !== 1 || !(Number(lengths[0][1]) > 0)) return false;
    const ends = run.replace(lengths[0][0], '').split(/\s+to\s+|\s*(?:→|->)\s*/i);
    return ends.length === 2 && ends.every(end => /[\p{L}\d]/u.test(end.replace(/\bmeasured\b/ig, '')));
  });
}
const create = z
  .object({
    quoteId: key,
    quoteRevision: z.number().int(),
    critical: z.boolean(),
    title: text.max(160),
    lineIds: z.array(key).min(1).max(50),
    steps: z
      .array(z.object({ action: text, expected: text }).strict())
      .min(1)
      .max(12),
  })
  .strict();
const change = z
  .object({
    revision: id,
    input: z.discriminatedUnion('action', [
      z.object({ action: z.literal('assign'), assignee: id }).strict(),
      z.object({ action: z.literal('redesign'), note: text.min(10) }).strict(),
      z
        .object({
          action: z.literal('result'),
          outcome: z.enum(['passed', 'failed', 'partial', 'unable']),
          conditions: text,
          observations: z.array(text).min(1).max(12),
          proof: z
            .string()
            .url()
            .max(1200)
            .regex(/^https:\/\//)
            .optional(),
        })
        .strict(),
      ...sourcing,
    ]),
  })
  .strict();
const filter = z
  .object({
    quoteId: key.optional(),
    jobId: id.optional(),
    materialsId: key.optional(),
    mine: z.literal('true').optional(),
  })
  .strict();
const editor = (p: Principal) => atLeast(p.access.proposals, 'edit');
const field = (p: Principal) => atLeast(p.access.projects, 'edit') || atLeast(p.access.crm, 'edit');
async function access(db: Db, p: Principal, lock = false) {
  const q = db.select({ approverId: settings.approverId }).from(settings).where(eq(settings.environment, environment()));
  const [cfg] = await (lock ? q.for('share') : q);
  return {
    editor: editor(p),
    owner: p.isAdmin && p.userId === cfg?.approverId,
    ...(await testPurchasePolicy(db, p, Boolean(cfg?.approverId))),
    inventory: editor(p) && atLeast(p.access.inventory, 'edit'),
    approver: cfg?.approverId,
  };
}

async function list(db: Db, p: Principal, params: z.infer<typeof filter>): Promise<BenchView> {
  const { quoteId, jobId, materialsId, mine } = params;
  const { approver, ownerId, ...rights } = await access(db, p);
  const project = jobId
    ? sql`exists(select from core.engineering_job_tests j where j.id=${tests.id} and j.job_id=${jobId})`
    : materialsId
      ? sql`exists(select from core.engineering_job_tests j where j.id=${tests.id} and
          (j.materials_id=${materialsId} or (j.materials_id is null
           and not exists(select from core.engineering_job_tests h where h.id=j.id and h.materials_id is not null)
           and exists(select from projects.projects m where m.id=${materialsId} and m.core_project_id=j.job_id))))`
      : undefined;
  if (
    !rights.editor &&
    !(mine && field(p)) &&
    !(project && (jobId ? atLeast(p.access.crm, 'view') : atLeast(p.access.projects, 'view')))
  )
    return { ...rights, tasks: [], people: [] };
  const data = await db
    .select({
      task: tests,
      label: sql<string>`concat(q.number,' v',q.version,' · ',q.content::jsonb->>'title')`,
      snapshot: sql<string>`core.bench_basis(${tests.quoteId},${tests.equipment})`,
    })
    .from(tests)
    .innerJoin(sql`proposals.quotes q`, sql`q.id=${tests.quoteId} and q.tenant_id=${PROTECH_TENANT}`)
    .where(
      and(
        project,
        quoteId ? eq(tests.quoteId, quoteId) : undefined,
        mine ? eq(tests.assignee, p.userId) : undefined,
        !quoteId && !project
          ? sql`(exists(select from core.engineering_pending_tests t where t.id=${tests.id}) or exists(select from jsonb_array_elements(${tests.orders}) o where o->>'status' not in ('closed','declined')) or exists(select from jsonb_array_elements(${tests.units}) u where u->>'disposition' is null))`
          : undefined,
      ),
    )
    .orderBy(desc(tests.critical), desc(tests.updatedAt));
  if (!data.length) return { ...rights, tasks: [], people: [] };
  const people = await db
    .select({ id: users.id, name: users.name, active: users.isActive })
    .from(users)
    .orderBy(users.name);
  const names = new Map(people.map((u) => [u.id, u.name]));
  const stock = rights.inventory
    ? await inventory(
        db,
        data.flatMap((d) => d.task.equipment),
      )
    : () => [];
  const cache = new Map<string, Awaited<ReturnType<typeof availability>>>();
  const tasks: BenchView['tasks'] = [];
  for (const { task: t, label, snapshot } of data) {
    if (!cache.has(t.quoteId)) cache.set(t.quoteId, await availability(db, t.quoteId));
    const have = cache.get(t.quoteId)!;
    const availabilityLines = t.equipment.map((e) => ({ ...have(e), stock: stock(e) }));
    const resolved = ['passed', 'redesigned'].includes(t.outcome || '') && snapshot === t.resolutionBasis;
    if (mine && !t.activeAt && !availabilityLines.some((l) => l.pickup) && !rights.editor) continue;
    const history = t.history
      .filter((h) => rights.editor || ['passed', 'failed', 'partial', 'unable', 'redesigned'].includes(h.action))
      .map((h) => ({ ...h, actor: names.get(h.actor) ?? 'Former user' }));
    tasks.push({
      measurement: t.findingId?.startsWith('route:') || undefined,
      canTest: rights.editor || (field(p) && t.assignee === p.userId),
      id: t.id,
      label,
      quoteId: t.quoteId,
      revision: t.revision,
      title: t.title,
      critical: t.critical,
      steps: t.steps,
      equipment: t.equipment,
      assignee: t.assignee,
      assignedName: t.assignee ? (names.get(t.assignee) ?? null) : null,
      activeAt: t.activeAt?.toISOString() ?? null,
      alternatives: t.alternatives,
      outcome: t.outcome,
      stale: snapshot !== t.basis,
      resolved,
      history,
      orders: rights.buyer
        ? t.orders.map((o) => {
            const approvalHold = testOrderHold({ ownerId, purchaseHold: rights.purchaseHold }, o, snapshot !== t.basis);
            return {
              ...o,
              approvalHold,
              canRecordPlacement: !approvalHold && o.status === 'claimed' && o.claimedBy === p.userId,
            };
          })
        : [],
      units: rights.editor ? t.units : [],
      availability: availabilityLines,
    });
  }
  return {
    ...rights,
    tasks,
    people: rights.editor ? people.filter((u) => u.active).map(({ id, name }) => ({ id, name })) : [],
  };
}

export function benchRoutes(db: Db) {
  const r = Router();
  r.use((req, res, next) => {
    if (currentPrincipal(req).via !== 'session') throw forbidden();
    res.setHeader('Cache-Control', 'private, no-store');
    next();
  });
  // @mcp proposals_test_purchases
  r.get('/', async (req, res) => {
    const parsed = filter.safeParse(req.query);
    if (!parsed.success || Object.keys(parsed.data).length > 1) throw badRequest('Select one Engineering view.');
    res.json(await list(db, currentPrincipal(req), parsed.data));
  });
  // @mcp skip A signed-in designer defines equipment, steps and critical requirements.
  r.post('/', async (req, res) => {
    const p = currentPrincipal(req);
    if (!editor(p)) throw forbidden();
    await rateLimit(db, 'bench:' + p.userId, 60, 60000);
    const input = parseBody(create, req);
    const created = await db.transaction(async (tx) => {
      await lockProtection(tx, input.quoteId);
      const ctx = await loadContext(tx, input.quoteId, p);
      if (input.quoteRevision !== ctx.quoteRevision) throw conflict('Refresh the saved proposal first.');
      const items = kit(ctx, input.lineIds);
      if (items.length !== input.lineIds.length) throw badRequest('Select included equipment from this proposal.');
      const task = await addTest(tx, ctx, p.userId, input.critical, input.title, items, input.steps);
      if (!task) throw conflict('This test is already on the proposal.');
      await activate(tx, task.quoteId);
      return task.id;
    });
    await audit(db, req, {
      module: 'proposals',
      action: 'engineering.test.create',
      entity: 'bench',
      entityId: created,
    });
    res.status(201).json({ id: created });
  });
  // @mcp skip Test evidence, redesigns and decisions on equipment purchases require a signed-in person.
  r.post('/:id', async (req, res) => {
    const user = currentPrincipal(req);
    await rateLimit(db, 'bench:' + user.userId, 60, 60000);
    const parsed = id.safeParse(req.params.id);
    if (!parsed.success) throw badRequest('Invalid test.');
    const { revision, input } = parseBody(change, req);
    const notice = await db.transaction(async (tx) => {
      const [target] = await tx.select({ quote: tests.quoteId }).from(tests).where(eq(tests.id, parsed.data));
      if (!target) throw notFound();
      await lockProtection(tx, target.quote);
      const [task] = await tx.select().from(tests).where(eq(tests.id, parsed.data)).for('update');
      const p = await loadPrincipal(tx, user.userId);
      if (!p) throw forbidden();
      const rights = await access(tx, p, true);
      if (!task || (!rights.editor && !(task.assignee === p.userId && field(p) && input.action === 'result')))
        throw forbidden();
      if (revision !== task.revision) throw conflict('The test changed. Refresh before continuing.');
      const [{ snapshot }] = (
        await tx.execute<{ snapshot: string }>(sql`select ${basis(task.quoteId, task.equipment)} as snapshot`)
      ).rows;
      const stale = snapshot !== task.basis;
      const event: TestEvent = { at: new Date().toISOString(), actor: p.userId, action: input.action };
      if (input.action === 'assign') {
        const assignee = await loadPrincipal(tx, input.assignee);
        if (!assignee || !(editor(assignee) || field(assignee)))
          throw badRequest('Assign an active designer or technician with project access.');
        task.assignee = assignee.userId;
        event.note = assignee.name;
      } else if (input.action === 'result') {
        if (stale)
          throw conflict('The tested equipment changed. Confirm the redesign and create a test for the new design.');
        if (input.observations.length !== task.steps.length)
          throw badRequest('Record the observed result for every step.');
        if (task.findingId?.startsWith('route:') && input.outcome === 'passed' &&
            !measuredRuns(input.observations, task.equipment[0]))
          throw badRequest('Enter one measured run per line, such as “Closet to entry, 65 ft”. Include the cable type and installation notes.');
        if (!task.critical && !task.findingId?.startsWith('route:') && input.outcome !== 'unable') {
          const have = await availability(tx, task.quoteId);
          if (task.equipment.some((e) => have(e).available < e.quantity))
            throw conflict('Confirm actual equipment quantities before testing.');
        }
        task.outcome = input.outcome;
        task.resolutionBasis = snapshot;
        Object.assign(event, {
          action: input.outcome,
          conditions: input.conditions,
          observations: input.observations,
          proof: input.proof,
        });
        if (input.outcome !== 'passed')
          await postInboxItem(tx, {
            type: 'action_item',
            dedupeKey: 'engineering.result:' + revision,
            title: 'Equipment test needs attention',
            body: 'Check upcoming installation dates and review the affected requirement in Engineering. Retest or verify a redesign.',
            evidenceUrl: link(task.quoteId),
            createdBy: 'ProTech Engineering',
            notify: false,
          });
      } else if (input.action === 'redesign') {
        if (!rights.owner) throw forbidden();
        if (!stale || task.resolutionBasis === snapshot)
          throw conflict('Only a changed design can remove this requirement.');
        task.outcome = 'redesigned';
        task.resolutionBasis = snapshot;
        event.action = 'redesigned';
        event.note = input.note;
      } else {
        if (task.findingId?.startsWith('route:')) throw badRequest('A site measurement cannot request equipment.');
        event.note = await source(tx, task, p, rights, input, stale);
      }
      await tx
        .update(tests)
        .set({
          history: [...task.history, event],
          orders: task.orders,
          units: task.units,
          assignee: task.assignee,
          outcome: task.outcome,
          resolutionBasis: task.resolutionBasis,
          updatedAt: new Date(),
          revision: randomUUID(),
        })
        .where(eq(tests.id, task.id));
      await activate(tx, task.quoteId);
      const recipient = input.action === 'request' ? rights.ownerId : rights.approver;
      if (recipient && (input.action === 'request' || (input.action === 'result' && input.outcome !== 'passed'))) {
        return {
          owner: recipient,
          quoteId: task.quoteId,
          title:
            input.action === 'request'
              ? 'Review a test equipment purchase'
              : 'An equipment test needs attention before installation',
        };
      }
    });
    if (notice)
      await notify(db, {
        userIds: [notice.owner],
        module: 'proposals',
        kind: 'engineering.test',
        title: notice.title,
        url: link(notice.quoteId),
        dedupeKey: 'engineering.test:' + revision,
      }).catch(() => console.error('Engineering test notice retained in Inbox.'));
    await audit(db, req, {
      module: 'proposals',
      action: 'engineering.test.' + input.action,
      entity: 'bench',
      entityId: parsed.data,
      after: input.action === 'order' ? { orderId: input.orderId, decision: input.decision } : undefined,
    });
    res.json({ ok: true });
  });
  return r;
}
