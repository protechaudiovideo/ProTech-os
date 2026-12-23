import { designReview } from './design-review';
import { recordBenchEvidence, assertBench } from './bench-sync';
import type { Request } from 'express';
import { desc, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { z } from 'zod';
import * as schema from '@shared/schema';
import type { EngineeringContext, EngineeringReview } from '@shared/engineering';
import { riskScope, type DraftCorrectionsState } from '@shared/engineering-corrections';
import { canonicalJson } from '@shared/proposals/document';
import type { QuoteContent } from '@shared/proposals/schemas';
import { engineeringDecisions as decisions, engineeringSettings, users } from '@shared/schema';
import { currentPrincipal } from '../access/middleware';
import { loadPrincipal, type Principal } from '../access/permissions';
import { audit } from '../core/audit';
import type { Db } from '../db';
import { actorFrom, postInboxItem, registerInboxHandler, settleInboxByKey } from '../inbox/store';
import { sha256 } from '../lib/crypto';
import { badRequest, conflict, forbidden, parseBody } from '../lib/http';
import { notify } from '../platform/notifications';
import { proposalsContext } from '../proposals';
import { AppError } from '../proposals/http/errors';
import { contentOf, getQuote } from '../proposals/services/repo';
import { runMutation } from '../proposals/services/env';
import { saveQuoteContent } from '../proposals/services/quotes';
import { addReferences } from './notion';
import { protection, lockProtection, recordPresentation, type Protection } from './protection';
import { replacements } from './replacements';
import { readDesign, reviewView, visibility } from './reviews';
import { environment } from './settings';
import { refreshAfterSave } from './worker';

type Design = Awaited<ReturnType<typeof readDesign>>;
const hash = (input: unknown) => sha256(canonicalJson(input));
const stale = () =>
  conflict('The proposal, evidence or approval changed. Refresh Engineering and review the latest comparison.');
const link = (id: string) => '/proposals/quotes/' + encodeURIComponent(id) + '?tab=engineering';
const inboxKey = (id: string) => 'engineering.correction:' + id;

// A generic Inbox answer must never authorize a substitution.
registerInboxHandler('engineering.review', async () => ({
  ok: false,
  error: 'Use the proposal link to review the current equipment and totals in Engineering.',
}));

async function build(db: Db, actor: Principal, state: Design, view: EngineeringReview, guard: Protection) {
  const { context, revision } = view;
  const { quoteId, tenantId } = context;
  const quote = await getQuote(proposalsContext().db, tenantId, quoteId);
  if (!quote || quote.rev !== context.quoteRevision) throw stale();
  const [cfg] = await db
    .select({ id: engineeringSettings.approverId })
    .from(engineeringSettings)
    .where(eq(engineeringSettings.environment, environment()));
  const owner = !!actor.isAdmin && cfg?.id === actor.userId;
  const events = await db
    .select({ d: decisions, actor: users.name })
    .from(decisions)
    .leftJoin(users, eq(decisions.actorId, users.id))
    .where(eq(decisions.quoteId, quoteId))
    .orderBy(desc(decisions.createdAt), desc(decisions.id))
    .limit(100);
  const scope = visibility(actor);
  const design = hash([state.fingerprint, view.notes, view.answers]);
  const history: DraftCorrectionsState['history'] = [];
  const seen = new Set<string>();
  for (const { d, actor: name } of events) {
    // Job-specific evidence cannot be replayed into a less privileged view.
    if (d.visibility !== scope && (d.test || d.risk)) continue;
    const current =
      d.test &&
      !view.stale &&
      d.design === design &&
      !seen.has(d.test.findingId) &&
      view.result.findings.some((f) => f.id === d.test!.findingId);
    if (d.test && d.design === design) seen.add(d.test.findingId);
    history.push({
      id: d.id,
      date: d.createdAt.toISOString(),
      actor: name || 'Former staff member',
      action: d.action,
      summary: d.summary,
      ...(d.preview && d.visibility === scope && { preview: d.preview }),
      ...(d.risk && { risk: {
        ...d.risk,
        current: !view.stale && d.design === design && state.row?.revision === d.risk.reviewRevision &&
          view.result.findings.some(f => f.id === d.risk!.findingId && f.status === 'needs_information' && !f.critical),
      } }),
      ...(d.test && { test: { ...d.test, current: !!current } }),
    });
  }
  const busy = view.status === 'queued' || view.status === 'researching';
  const content = contentOf(quote);
  const candidates = context.acceptedChange ? [] : await replacements(db, context, content);
  const { status, reasons } = guard;
  const hold =
    status === 'accepted'
      ? 'Use a change order to revise accepted work.'
      : status === 'uncertain' || guard.orderClaim
        ? 'Resolve the job history or active order before making changes.'
        : quote.status !== 'open'
          ? 'Create an editable revision to make changes.'
          : !state.row || view.stale
            ? 'Check this design before applying changes.'
            : busy
              ? 'Wait for the current review to finish.'
              : view.status === 'failed'
                ? 'Resolve the failed research check before applying a correction.'
                : status === 'protected' && !cfg?.id
                  ? 'An Engineering owner must be configured first.'
                  : undefined;
  const suggestions: DraftCorrectionsState['suggestions'] = [];
  for (const { preview } of candidates) {
    if (
      events.some(
        ({ d }) =>
          d.action === 'undo' &&
          d.resultRev === quote.rev &&
          d.preview?.lineId === preview.lineId &&
          d.preview.after.productId === preview.after.productId,
      )
    )
      continue;
    const latest = events.find(
      ({ d }) => d.preview?.id === preview.id && ['request', 'decline', 'dismiss'].includes(d.action),
    )?.d;
    if (latest && latest.action !== 'request') continue;
    const action = hold ? 'preview' : status === 'internal' || owner ? 'apply' : latest ? 'pending' : 'request';
    const cautions = [...preview.cautions];
    if (context.sources.some((s) => s.kind === 'rack' || s.kind === 'layout'))
      cautions.push('Recheck the layout and rack design before changing this equipment.');
    if (guard.ordered)
      cautions.push('Review supplier substitutions, returns and delivery dates. This change leaves orders untouched.');
    suggestions.push({ ...preview, cautions, action, hold });
  }
  const prior = events.find(({ d }) => d.action === 'apply' || d.action === 'undo')?.d;
  const undo =
    status === 'internal' &&
    quote.status === 'open' &&
    prior?.action === 'apply' &&
    prior.resultRev === quote.rev &&
    prior.preview &&
    prior.restore?.afterHash === hash(content.lines)
      ? { id: prior.id, preview: prior.preview }
      : undefined;
  const canRecordPresentation =
    (status === 'internal' || status === 'uncertain') &&
    context.origin !== 'dtools' &&
    !guard.orderClaim &&
    !events.some(({ d }) => d.action === 'presented');
  const token = hash([
    actor.userId,
    scope,
    revision,
    quote.status,
    content,
    guard,
    cfg?.id ?? null,
    events[0]?.d.id ?? null,
    suggestions,
    undo ?? null,
  ]);
  // Accepting residual risk records a decision, never replaces proof. Technical
  // conflicts, critical claims and tests are never eligible for this action.
  const eligibleRisks = owner && state.row && !hold && ['completed', 'local'].includes(view.status)
    ? view.result.findings.filter(f => f.status === 'needs_information' && !f.critical && !f.readOnly &&
        !history.some(d => d.risk?.current && d.risk.findingId === f.id)).map(f => f.id)
    : [];
  const controls: DraftCorrectionsState = {
    eligibleRisks,
    token,
    status,
    reasons,
    owner,
    canRecordPresentation,
    canTest: !!state.row && !view.stale && !busy && context.origin !== 'dtools',
    suggestions,
    undo,
    history,
  };
  return { controls, quote, candidates, design, prior, approver: cfg?.id };
}

export async function withCorrections(db: Db, actor: Principal, state: Design) {
  const view = await reviewView(db, state);
  const guard = await protection(db, state.ctx.quoteId);
  view.corrections = (await build(db, actor, state, view, guard)).controls;
  view.design = await designReview(db, actor, state.ctx.quoteId, view);
  return view;
}

const inputSchema = z
  .object({
    revision: z.string().length(64),
    token: z.string().length(64),
    action: z.enum(['accept-risk', 'presented', 'apply', 'undo', 'request', 'decline', 'dismiss', 'manual-test']),
    id: z.string().min(1).max(128).optional(),
    confirmed: z.literal(true).optional(),
    outcome: z.enum(['passed', 'failed', 'partial', 'unable']).optional(),
    reason: z.string().trim().min(10).max(1500).optional(),
    evidence: z.string().trim().min(10).max(2000).optional(),
  })
  .strict();

export async function correct(db: Db, req: Request, quoteId: string) {
  const p = currentPrincipal(req);
  if (p.via !== 'session') throw forbidden();
  const input = parseBody(inputSchema, req);
  const { action, token, id } = input;
  const changesDraft = action === 'apply' || action === 'undo';
  if (changesDraft && !input.confirmed) throw badRequest('Confirm the replacement and its impact first.');
  const ctx = proposalsContext();
  // Fetch external references before taking the proposal writer lock. Reload all
  // local design, permission, order, review and catalog records on that connection.
  const refs: Pick<EngineeringContext, 'sources' | 'warnings'> = { sources: [], warnings: [] };
  await addReferences(db, refs);
  const result = await ctx.db
    .transaction(async (client) => {
      const tx = drizzle(client, { schema });
      const guard = await lockProtection(tx, quoteId);
      const actor = await loadPrincipal(tx, p.userId, 'session');
      if (!actor || !['edit', 'manage'].includes(actor.access.proposals)) throw forbidden();
      await tx.execute(sql`select id from core.engineering_reviews where quote_id=${quoteId} for update`);
      await tx.execute(
        sql`select environment from core.engineering_settings where environment=${environment()} for share`,
      );
      const state = await readDesign(tx, quoteId, actor, refs);
      if (state.revision !== input.revision) throw stale();
      const view = await reviewView(tx, state);
      const { controls, quote, candidates, design, prior, approver } = await build(tx, actor, state, view, guard);
      if (controls.token !== token) throw stale();
      const entry: typeof decisions.$inferInsert = {
        quoteId,
        quoteRev: quote.rev,
        visibility: visibility(actor),
        actorId: p.userId,
        action,
        token,
        design,
        summary: '',
      };
      let next: QuoteContent | undefined;
      if (action === 'presented') {
        await assertBench(tx, quoteId);
        if (!controls.canRecordPresentation || !(await recordPresentation(tx, quoteId, p.userId))) throw stale();
        entry.summary = 'Recorded an offline presentation.';
      } else if (action === 'accept-risk') {
        if (!controls.owner) throw forbidden();
        const finding = view.result.findings.find(f => f.id === id);
        if (!finding || !controls.eligibleRisks?.includes(finding.id) || !state.row)
          throw conflict('Only a current advisory warning can be accepted. Resolve any critical findings separately.');
        if (!input.confirmed || !input.evidence || !input.reason || input.outcome)
          throw badRequest('Confirm the specific risk, evidence and reason for accepting it.');
        entry.summary = [riskScope(view, finding), finding.title, finding.detail].filter(Boolean).join(' · ');
        entry.risk = { findingId: finding.id, reviewRevision: state.row.revision, reason: input.reason, evidence: input.evidence };
      } else if (action === 'manual-test') {
        const f = view.result.findings.find((f) => f.id === id && !f.readOnly && f.status !== 'verified');
        if (!controls.canTest || !f || !input.outcome || !input.evidence)
          throw badRequest('Select an open finding and include the observed test result.');
        entry.summary = f.title;
        await recordBenchEvidence(tx, quoteId, f.id, actor.userId, input.outcome, input.evidence);
        entry.test = { findingId: f.id, outcome: input.outcome, evidence: input.evidence };
      } else if (action === 'undo') {
        if (!controls.undo || controls.undo.id !== id || !prior?.restore) throw stale();
        next = contentOf(quote);
        const original = new Map(prior.restore.lines.map((l) => [l.id, l]));
        next.lines = next.lines.map((l) => original.get(l.id) ?? l);
        entry.preview = prior.preview;
        entry.reverses = prior.id;
        entry.summary = 'Restored ' + controls.undo.preview.before.model + ' in ' + controls.undo.preview.room + '.';
      } else {
        const s = controls.suggestions.find((s) => s.id === id);
        if (!s || s.action === 'preview' || s.action === 'pending') throw stale();
        if (action === 'request' ? s.action !== 'request' : s.action !== 'apply') throw forbidden();
        if (
          (action === 'decline' && (!controls.owner || guard.status !== 'protected')) ||
          (action === 'dismiss' && guard.status !== 'internal')
        )
          throw forbidden();
        const { hold, action: mode, ...preview } = s;
        entry.preview = preview;
        entry.summary =
          { apply: 'Changed', decline: 'Declined', dismiss: 'Dismissed', request: 'Requested' }[action] +
          ' ' +
          s.before.model +
          ' → ' +
          s.after.model +
          ' in ' +
          s.room +
          '.';
        if (action === 'apply') {
          next = candidates.find((c) => c.preview.id === id)!.proposed;
          entry.restore = {
            lines: quote.lines.filter((l, i) => hash(l) !== hash(next!.lines[i])),
            afterHash: hash(next.lines),
          };
        }
      }
      if (next) {
        const proposed = next;
        const outcome = await runMutation(
          ctx,
          {
            userId: p.userId,
            displayName: actor.name,
            email: actor.email,
            tenantId: state.ctx.tenantId,
            via: 'session',
            scopes: ['owner'],
          },
          { revision: quote.rev, operation: 'engineering.' + action, args: { id } },
          async (env) => {
            const saved = await saveQuoteContent(env, quote, { lines: proposed.lines });
            if (hash(saved.lines) !== hash(proposed.lines)) throw stale();
            await env.activity(
              'quote.saved',
              'Saved ' + quote.number + ' v' + quote.version + ' after Engineering review',
              'quote',
              quoteId,
            );
            return quoteId;
          },
        );
        entry.resultRev = outcome.revision;
      }
      const [created] = await tx.insert(decisions).values(entry).returning({ id: decisions.id });
      if (action === 'request') {
        await postInboxItem(tx, {
          type: 'decision',
          dedupeKey: inboxKey(id!),
          title: 'Review equipment correction for ' + quote.number + ' v' + quote.version,
          body: 'Open Engineering to compare the equipment and totals. Only the Engineering owner can approve this change.',
          evidenceUrl: link(quoteId),
          createdBy: 'ProTech Engineering',
          onAnswer: 'engineering.review',
          notify: false,
        });
      }
      if (action === 'apply' || action === 'decline') {
        await settleInboxByKey(
          tx,
          inboxKey(id!),
          action === 'apply' ? 'Approved and applied in Engineering.' : 'Declined in Engineering.',
          actorFrom(actor),
        );
      }
      if (action === 'apply' && guard.ordered && entry.preview) {
        const { before, after, quantity, room } = entry.preview;
        await postInboxItem(tx, {
          type: 'action_item',
          dedupeKey: 'engineering.order-review:' + created.id,
          title: 'Check ordered equipment for ' + quote.number + ' v' + quote.version,
          body: [
            room +
              ' · ' +
              quantity +
              ' × ' +
              before.manufacturer +
              ' ' +
              before.model +
              ' → ' +
              after.manufacturer +
              ' ' +
              after.model,
            'Confirm which orders contain the original part. If it has not shipped, request a substitution or cancellation. Otherwise check return eligibility, fees and the return deadline.',
            'Verify stock and delivery dates before scheduling. No supplier has been contacted and no order has changed.',
          ].join('\n'),
          evidenceUrl: link(quoteId),
          createdBy: 'ProTech Engineering',
          notify: false,
        });
      }
      await audit(tx, req, {
        module: 'proposals',
        action: 'engineering.' + action,
        entity: 'proposal',
        entityId: quoteId,
        after: {
          decision: created.id,
          quoteRev: quote.rev,
          resultRev: entry.resultRev,
          status: guard.status,
          comparison: entry.preview?.id,
        },
      });
      return { approver, decision: created.id };
    })
    .catch((error) => {
      if (error instanceof AppError) throw conflict(error.message);
      throw error;
    });
  if (action === 'request' && result.approver)
    await notify(db, {
      userIds: [result.approver],
      module: 'proposals',
      kind: 'engineering.correction',
      title: 'Review a protected equipment change',
      url: link(quoteId),
      dedupeKey: 'engineering.correction:' + result.decision,
    }).catch(() => console.error('Engineering request retained in Inbox.'));
  // The scheduler reconciles any refresh interrupted after the commit.
  if (changesDraft)
    await refreshAfterSave(db, quoteId, p.userId).catch(() => console.error('Engineering recheck deferred.'));
  return { changed: changesDraft };
}
