import { OpenAIDraftError } from './openai-draft';
import { missingPlaudEvidence } from './plaud-evidence';
import { badRequest } from '../../lib/http';
import { selectStandards } from './standards-library';
import { eligibleRecording, salesKey } from './settings';
import { NOTES_ONLY } from '@shared/consultations';
import { anthropicEnabled } from '../anthropic-policy';
// The consultation pipeline (CNS-002, CNS-020..CNS-060): received → transcribing → drafting → draft ready, or
// "needs a person" / "failed" with a plain reason. One consultation is worked on by one worker at a time (a
// database lease), so the webhook's immediate start, the every-minute job and a person's "Retry" never collide.
// Each step is safe to repeat: a saved transcript is not transcribed again, a saved draft is not drafted again
// (unless Ben asks for a redraft), and a draft's writes to Proposals replay by request id.
import { and, desc, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import { customers } from '@shared/schema';
import { consultationRuns, consultations, type Consultation, type DraftPlan } from '@shared/schema/consultations';
import type { Db } from '../../db';
import { randomToken } from '../../lib/crypto';
import { getBusinessRules } from '../../rules/store';
import { getStorage } from '../../platform/files';
import { registerJob } from '../../platform/jobs';
import { postInboxItem } from '../../inbox/store';
import { customerView, guessCustomer } from './customer';
import { DrafterError, mapClaudeError, runDrafter, sdkClaude, type DrafterClaude, type DrafterLimits } from './drafter';
import { materializeDraft, MaterializeError } from './materialize';
import { draftEffort, draftModel, resolveKey } from './settings';
import { TranscriptionError, transcribeWithDeepgram, type FetchLike } from './transcribe';

import { estimate } from './estimate';
import { quoteWithdrawalReason } from './quote-withdrawal';
import { claimEstimate, finishEstimate } from './estimate-store';
import { consultationVisit, corroborates, matchVisit } from './estimate-match';
import { os } from '../os/context';

export const LEASE_MS = 6 * 60_000;
/** How long one consultation may be worked on in one go (a Vercel function lives 300 seconds). */
export const WORK_BUDGET_MS = 270_000;
export const MAX_AUTO_ATTEMPTS = 3;
const transcriptText = (c: Pick<Consultation, 'transcript' | 'segments'>) =>
  c.transcript?.trim() || c.segments.map(s => s.text).join('\n');
const REQUESTED = 'Preparing the requested estimate.';
const QUEUED = ['received', 'transcribing', 'drafting'] as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ---------- injectable outside services (tests pass fakes) ----------

interface Deps {
  claude: (apiKey: string) => DrafterClaude;
  fetch: FetchLike;
  limits?: Partial<DrafterLimits>;
}
const realDeps: Deps = { claude: sdkClaude, fetch: (input, init) => globalThis.fetch(input, init) };
let deps: Deps = realDeps;

/** Test hook: fake Claude client, fake fetch for Deepgram, smaller limits. */
export function setConsultationDeps(d: Partial<Deps> | null) {
  deps = d ? { ...realDeps, ...d } : realDeps;
}

// ---------- leases ----------

async function claim(db: Db, opts: { id?: string }): Promise<{ row: Consultation; owner: string } | null> {
  const owner = randomToken(8);
  const now = new Date();
  const free = or(isNull(consultations.leaseUntil), lt(consultations.leaseUntil, now))!;
  const where = opts.id
    ? and(eq(consultations.id, opts.id), inArray(consultations.status, [...QUEUED]), free)
    : and(inArray(consultations.status, [...QUEUED]), free, lt(consultations.attempts, MAX_AUTO_ATTEMPTS));
  const target = opts.id
    ? opts.id
    : (await db.select({ id: consultations.id }).from(consultations).where(where).orderBy(consultations.updatedAt).limit(1))[0]?.id;
  if (!target) return null;
  const [row] = await db
    .update(consultations)
    .set({ leaseOwner: owner, leaseUntil: new Date(now.getTime() + LEASE_MS), attempts: sql`${consultations.attempts} + 1` })
    .where(and(eq(consultations.id, target), where))
    .returning();
  return row ? { row, owner } : null;
}

async function update(db: Db, id: string, owner: string, patch: Partial<typeof consultations.$inferInsert>) {
  const [row] = await db.update(consultations).set({ ...patch, updatedAt: new Date() }).where(and(eq(consultations.id, id), eq(consultations.leaseOwner, owner))).returning();
  if (!row) throw new LeaseLost();
  return row;
}

class LeaseLost extends Error {}

async function release(db: Db, id: string, owner: string, patch: Partial<typeof consultations.$inferInsert>) {
  await db.update(consultations).set({ ...patch, leaseOwner: null, leaseUntil: null, updatedAt: new Date() }).where(and(eq(consultations.id, id), eq(consultations.leaseOwner, owner)));
}

// ---------- runs ----------

async function startRun(db: Db, consultationId: string, kind: 'transcribe' | 'draft', model: string | null) {
  const [r] = await db.insert(consultationRuns).values({ consultationId, kind, model }).returning();
  return r!;
}

async function finishRun(db: Db, id: string, patch: Partial<typeof consultationRuns.$inferInsert> & { startedAt: Date }) {
  const { startedAt, ...rest } = patch;
  await db.update(consultationRuns).set({ ...rest, finishedAt: new Date(), ms: Date.now() - startedAt.getTime() }).where(eq(consultationRuns.id, id));
}

// ---------- inbox ----------

export const inboxKey = (consultationId: string) => `consultation:${consultationId}`;

async function postDraftReady(db: Db, c: Consultation, plan: DraftPlan) {
  const [cust] = c.customerId ? await db.select({ name: customers.displayName }).from(customers).where(eq(customers.id, c.customerId)) : [];
  const who = cust?.name ?? plan.title ?? c.title;
  const questions = plan.openQuestions.length;
  const body = [
    `${plan.lines.length} product line${plan.lines.length === 1 ? '' : 's'} and ${plan.labor.length} labor item${plan.labor.length === 1 ? '' : 's'} drafted from the recording “${c.title}”.`,
    plan.stoppedReason && plan.estimateTaxBps !== undefined ? plan.stoppedReason : questions ? `${questions} open question${questions === 1 ? '' : 's'} to answer first.` : 'No open questions.',
    c.customerId ? 'Review it in Proposals; nothing goes to the client until you send it.' : 'Pick the customer on the consultation to make it a proposal.',
  ].join(' ');
  await postInboxItem(db, {
    type: 'action_item', dedupeKey: inboxKey(c.id), customerId: c.customerId ?? null, clientLabel: c.customerId ? null : c.title.slice(0, 200),
    title: `${plan.stoppedReason && plan.estimateTaxBps !== undefined ? 'Review incomplete estimate' : 'Draft proposal ready'}: ${who}`.slice(0, 300), body, evidenceUrl: `/proposals/consultations/${c.id}`, source: 'proposals', createdBy: 'Consultations',
  });
}

// ---------- the pipeline ----------

export interface ProcessResult {
  status: Consultation['status'];
  reason: string | null;
}

const plainError = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 500);

/** Works one consultation as far as it can go now. Returns null when it is not waiting (or another worker has it). */
export async function processConsultation(db: Db, id: string, budgetMs = WORK_BUDGET_MS, requested = false): Promise<ProcessResult | null> {
  const claimed = await claim(db, { id });
  if (!claimed) return null;
  return work(db, claimed.row, claimed.owner, Date.now() + budgetMs, requested);
}

async function work(db: Db, start: Consultation, owner: string, deadline: number, requested = false): Promise<ProcessResult> {
  let c = start;
  requested ||= start.statusReason === REQUESTED;
  const fail = async (reason: string, retryable: boolean): Promise<ProcessResult> => {
    const giveUp = !retryable || c.attempts >= MAX_AUTO_ATTEMPTS;
    const status = giveUp ? 'failed' : 'received';
    await release(db, c.id, owner, { status, statusReason: giveUp && retryable ? `${reason} (tried ${c.attempts} times; use Retry)` : reason });
    return { status, reason };
  };
  const needsPerson = async (reason: string): Promise<ProcessResult> => {
    await release(db, c.id, owner, { status: 'needs_person', statusReason: reason });
    return { status: 'needs_person', reason };
  };
  try {
    // Older queues can still contain transcript-only calls. Check before
    // transcription, matching or spending. Lock only while parking a missing
    // source so a concurrent delivery cannot be stranded behind this lease.
    if ((requested || (!c.draft?.materializedQuoteId && (eligibleRecording(c) || c.draft))) && missingPlaudEvidence(c)) {
      const waiting = await db.transaction(async tx => {
        const [latest] = await tx.select().from(consultations)
          .where(and(eq(consultations.id, c.id), eq(consultations.leaseOwner, owner))).for('update');
        if (!latest) throw new LeaseLost();
        c = latest;
        const reason = quoteWithdrawalReason(transcriptText(c), c.operatorNotes) ?? missingPlaudEvidence(c);
        if (reason) await release(tx, c.id, owner, { status:'needs_person', statusReason:reason });
        return reason;
      });
      if (waiting) return { status:'needs_person', reason:waiting };
    }
    // 1. Transcript.
    const transcribing = !c.draft && !c.transcript?.trim() && !c.segments.length;
    if (transcribing) {
      const withdrawn = quoteWithdrawalReason('', c.operatorNotes);
      if (withdrawn) return await needsPerson(withdrawn);
      if (!c.audioUrl && !c.audioFileKey) return await needsPerson('No transcript or recording yet. Paste the transcript or upload the recording.');
      const key = await resolveKey(db, 'deepgram');
      if (!key) return await needsPerson('There is a recording but no transcript, and no Deepgram key is set (Admin → Integrations → Plaud recorder). Paste the transcript or add the key, then Retry.');
      c = await update(db, c.id, owner, { status: 'transcribing', statusReason: null });
      const run = await startRun(db, c.id, 'transcribe', 'deepgram nova-3');
      try {
        let source: { url: string } | { bytes: Buffer; contentType: string };
        if (c.audioFileKey) {
          const bytes = await getStorage().get(c.audioFileKey);
          if (!bytes) throw new TranscriptionError('The uploaded recording could not be read back. Upload it again.', false);
          source = { bytes, contentType: c.audioContentType ?? 'audio/mpeg' };
        } else source = { url: c.audioUrl! };
        const t = await transcribeWithDeepgram(deps.fetch, key, source, Math.min(240_000, deadline - Date.now() - 20_000));
        await finishRun(db, run.id, { status: 'ok', startedAt: run.startedAt });
        c = await update(db, c.id, owner, { transcript: t.transcript, segments: t.segments, durationSeconds: c.durationSeconds ?? t.durationSeconds });
      } catch (e) {
        await finishRun(db, run.id, { status: 'failed', error: plainError(e), startedAt: run.startedAt });
        if (e instanceof TranscriptionError) return await fail(e.message, e.retryable);
        throw e;
      }
    }

    // A manual retry or a saved draft must not bypass a withdrawn request.
    // Leave any existing draft, customer, opportunity and quote untouched.
    const transcript = transcriptText(c);
    const withdrawn = quoteWithdrawalReason(transcript, c.operatorNotes);
    if (withdrawn) return await needsPerson(withdrawn);

    if (transcribing && deadline - Date.now() < 150_000 &&
        (anthropicEnabled() || (eligibleRecording(c) && (requested || c.source === 'plaud' || c.source === 'zapier') && await salesKey(db)))) {
      // The next run drafts from the saved transcript. This is not a failed try.
      await release(db, c.id, owner, { status: 'received', statusReason: requested ? REQUESTED : 'Transcribed; drafting next.', attempts: Math.max(0, c.attempts - 1) });
      return { status: 'received', reason: 'Transcribed; drafting next.' };
    }

    // Only a proposal editor can restart an explicitly notes-only visit.
    // Preserve the transcript and avoid paid design, client creation and a duplicate quote.
    if (!requested && !c.draft && (c.source === 'plaud' || c.source === 'zapier') &&
        selectStandards(transcript).hold) {
      return await needsPerson('The recording suggests notes or design only. Confirm the visit purpose before requesting a proposal.');
    }

    // 2. The customer: one clear match links; otherwise suggestions for Ben.
    if (!c.customerId && c.customerSource === null) {
      const g = await guessCustomer(db, { title: c.title, recordedAt: c.recordedAt, transcript: c.transcript, segments: c.segments });
      c = await update(db, c.id, owner, { customerId: g.customerId, customerSource: g.customerId ? g.source : null, customerSuggestions: g.suggestions });
    }

    // New sales recordings can draft automatically. Uploads and pasted notes require
    // an explicit draft request from a Proposals editor. Existing drafts survive failed retries.
    let plan = c.draft;
    const sales = c.source === 'plaud' || c.source === 'zapier';
    if ((!plan || requested) && eligibleRecording(c) && (requested || sales)) {
      const key = await salesKey(db);
      if (key) {
        const model = 'gpt-6.3-astra';
        c = await update(db, c.id, owner, { status: 'drafting', statusReason: null });
        const run = await startRun(db, c.id, 'draft', model);
        let claim:string|undefined;
        try {
          await os();
          claim=await claimEstimate(db,'native',c.id,run.id);
          if(!claim)throw new OpenAIDraftError('An estimate is already running.');
          // Staff clarifications are project evidence, never identity evidence, a pricing
          // rule or a modification to the saved Plaud transcript.
          const scope = c.operatorNotes?.trim()
            ? transcript + '\nInstaller clarification. ' + c.operatorNotes.trim()
            : transcript;
          const visit=c.customerSource==='picked'?null:await consultationVisit(db,c.recordedAt).catch(()=>null);
          const trusted=visit && corroborates(visit,transcript)?visit:null;
          const match=await matchVisit(db,trusted,c.customerId,Boolean(sales && trusted && !c.customerId && !c.customerSuggestions.some(s=>!s.why.includes('work calendar'))));
          if(match.customerId!==c.customerId)c=await update(db,c.id,owner,{customerId:match.customerId,customerSource:match.customerId?'calendar':null});
          const result=await estimate(db,{id:claim,apiKey:key,transcript:scope,recorderSummary:c.summary,recordedAt:c.recordedAt,match,deadline:deadline-15000,excludeQuoteId:c.quoteId,fetch:deps.fetch});
          await finishEstimate(db,claim,result.report);
          claim=undefined;
          plan = { ...result.plan,
            stoppedReason: result.report.completeness?.status === 'incomplete'
              ? 'Incomplete estimate. Resolve the flagged work before presenting this proposal.' : null,
            estimateTaxBps:result.taxBps, runId: run.id, materializedQuoteId: null };
          await finishRun(db, run.id, {
            startedAt: run.startedAt, status: plan.finished ? 'ok' : 'needs_person',
            inputTokens: result.inputTokens, outputTokens: result.outputTokens,
            costMicroCents: Math.round(result.costMicros / 100),
            log: result.evidence.map(e => ({ tool: e.lineKey, ok: true, note: e.quote })),
          });
          c = await update(db, c.id, owner, { draft: plan, openQuestions: plan.openQuestions });
        } catch (err) {
          if (err instanceof LeaseLost) throw err;
          const reason = err instanceof OpenAIDraftError ? err.message : 'Could not check the catalog or approved sales rules. Review this consultation.';
          if(claim)await finishEstimate(db,claim,null,reason);
          await finishRun(db, run.id, { status: 'failed', startedAt: run.startedAt, error: reason });
          return await needsPerson(reason);
        }
      } else if (requested) return await needsPerson('Sales drafting is disabled.');
    }
    if (!plan) {
      const apiKey = await resolveKey(db, 'claude');
      if (!apiKey) return await needsPerson(NOTES_ONLY);
      c = await update(db, c.id, owner, { status: 'drafting', statusReason: null });
      const model = draftModel();
      const run = await startRun(db, c.id, 'draft', model);
      const rules = await getBusinessRules(db);
      const current = c;
      try {
        const out = await runDrafter(deps.claude(apiKey), { db, rules, customer: () => customerView(db, current.customerId, current.customerSuggestions) }, {
          title: c.title, recordedAt: c.recordedAt, durationSeconds: c.durationSeconds, segments: c.segments, transcript: c.transcript, summary: c.summary, operatorNotes: c.operatorNotes,
        }, { model, effort: draftEffort(), limits: { timeBudgetMs: Math.max(30_000, Math.min(240_000, deadline - Date.now() - 20_000)), ...deps.limits } });
        await finishRun(db, run.id, {
          status: out.status === 'finished' ? 'ok' : out.status === 'refused' ? 'failed' : 'needs_person', model: out.model, startedAt: run.startedAt,
          inputTokens: out.usage.inputTokens, outputTokens: out.usage.outputTokens, cacheReadTokens: out.usage.cacheReadTokens, cacheWriteTokens: out.usage.cacheWriteTokens,
          costMicroCents: out.usage.costMicroCents, toolCalls: out.toolCalls, rejectedCalls: out.rejectedCalls, error: out.reason, log: out.log.slice(0, 300),
        });
        if (out.status === 'refused') return await fail(out.reason ?? 'Claude declined to draft this recording.', false);
        if (!out.plan.lines.length && !out.plan.labor.length && !out.plan.openQuestions.length) {
          return await fail(out.reason ?? 'Claude did not draft anything from this recording.', false);
        }
        plan = { ...out.plan, runId: run.id, materializedQuoteId: null, stoppedReason: out.status === 'finished' ? null : out.reason };
        c = await update(db, c.id, owner, { draft: plan, openQuestions: plan.openQuestions });
      } catch (e) {
        const err = e instanceof DrafterError ? e : mapClaudeError(e);
        await finishRun(db, run.id, {
          status: 'failed', error: err.message, startedAt: run.startedAt,
          ...(err.usage ? { inputTokens: err.usage.inputTokens, outputTokens: err.usage.outputTokens, cacheReadTokens: err.usage.cacheReadTokens, cacheWriteTokens: err.usage.cacheWriteTokens, costMicroCents: err.usage.costMicroCents } : {}),
        });
        if (e instanceof LeaseLost) throw e;
        return await fail(err.message, err.retryable);
      }
    }

    // A draft with no confirmed lines must never become an empty proposal.
    if (!plan.lines.length && !plan.labor.length) {
      await postDraftReady(db, c, plan);
      return await needsPerson(plan.stoppedReason || 'Review the open questions before creating a proposal.');
    }
    // 4. The proposal (once the customer is known).
    if (!c.customerId) {
      await postDraftReady(db, c, plan);
      return await needsPerson('Draft ready. Pick the customer to make it a proposal.');
    }
    if (!plan.materializedQuoteId) {
      const made = await materializeDraft(db, { consultationId: c.id, runId: plan.runId ?? c.id, customerId: c.customerId, plan, previousQuoteId: c.quoteId, opportunityId: c.opportunityId });
      plan = { ...plan, materializedQuoteId: made.quoteId };
      if (plan.runId && UUID.test(plan.runId)) await db.update(consultationRuns).set({ quoteId: made.quoteId }).where(eq(consultationRuns.id, plan.runId));
      c = await update(db, c.id, owner, { draft: plan, quoteId: made.quoteId, opportunityId: made.opportunityId });
    }
    await postDraftReady(db, c, plan);
    const reason = plan.stoppedReason ?? null;
    await release(db, c.id, owner, { status: 'draft_ready', statusReason: reason });
    return { status: 'draft_ready', reason };
  } catch (e) {
    if (e instanceof LeaseLost) return { status: c.status, reason: 'Another worker took over.' };
    if (e instanceof MaterializeError) return needsPerson(e.message);
    console.error('Consultation processing failed', c.id, plainError(e));
    return fail(`Something went wrong: ${plainError(e)}`, true);
  }
}

/** Works through waiting consultations until the time budget is nearly used. */
export async function runConsultationWorker(db: Db, budgetMs = 270_000): Promise<{ processed: number; statuses: string[] }> {
  const until = Date.now() + budgetMs;
  const statuses: string[] = [];
  // A consultation whose lease ran out while transcribing or drafting goes back to the queue.
  while (Date.now() < until - 120_000 || (statuses.length === 0 && Date.now() < until - 30_000)) {
    const claimed = await claim(db, {});
    if (!claimed) break;
    const r = await work(db, claimed.row, claimed.owner, until);
    statuses.push(r.status);
  }
  return { processed: statuses.length, statuses };
}

let kicking = false;
/** Starts the worker in the background (after the webhook or an upload answered). The job picks up anything missed. */
export function kickConsultations(db: Db) {
  // On Vercel a function may be frozen once it has answered, which would hold the lease: the every-minute job
  // does the work there. Elsewhere (local, long-running servers) start right away.
  if (kicking || process.env.NODE_ENV === 'test' || process.env.VERCEL) return;
  kicking = true;
  void runConsultationWorker(db, WORK_BUDGET_MS).catch((e) => console.error('Consultation worker failed', plainError(e))).finally(() => { kicking = false; });
}

registerJob({
  name: 'consultations-worker',
  schedule: '* * * * *',
  leaseSeconds: 290,
  async run({ db }) {
    const r = await runConsultationWorker(db, WORK_BUDGET_MS);
    return r.processed ? `Worked on ${r.processed} consultation${r.processed === 1 ? '' : 's'}: ${r.statuses.join(', ')}` : 'Nothing waiting.';
  },
});

// ---------- actions from people and bots ----------

/** Back in the queue now (Retry / Draft again). A requested estimate preserves the saved draft on failure. */
export async function requeue(db: Db, id: string, opts: { redraft?: boolean; requested?: boolean; notes?: string | null } = {}) {
  const patch: Partial<typeof consultations.$inferInsert> = { status: 'received', statusReason: null, attempts: 0, updatedAt: new Date() };
  if (opts.requested) patch.statusReason = REQUESTED;
  if (opts.notes !== undefined) patch.operatorNotes = opts.notes?.trim() ? opts.notes.trim() : null;
  const available = and(eq(consultations.id, id), or(isNull(consultations.leaseUntil), lt(consultations.leaseUntil, new Date())));
  return db.transaction(async tx => {
    // Preserve the existing draft and staff instructions on a rejected retry.
    const [before] = await tx.select().from(consultations).where(available).for('update');
    if (!before) return null;
    const missing = missingPlaudEvidence(before);
    if (missing && (opts.redraft || opts.requested || (!before.draft?.materializedQuoteId && (eligibleRecording(before) || before.draft))))
      throw badRequest(missing, 'incomplete_recording');
    if (opts.redraft) {
      const notes = opts.notes === undefined ? before.operatorNotes : patch.operatorNotes;
      if (!quoteWithdrawalReason(transcriptText(before), notes)) patch.draft = null;
    }
    const [row] = await tx.update(consultations).set(patch).where(available).returning();
    return row ?? null;
  });
}

/**
 * Ben picks (or corrects) the customer. A draft waiting for the customer becomes a proposal right away; when a
 * proposal was already made for someone else, a new proposal is made for this customer (the other one stays, as
 * every proposal does, for Ben to decline).
 */
export async function setCustomer(db: Db, id: string, customerId: string) {
  const [before] = await db.select().from(consultations).where(eq(consultations.id, id));
  if (!before) return null;
  if (before.customerId === customerId) return before;
  const plan = before.draft;
  const missing = plan && missingPlaudEvidence(before);
  if (missing) throw badRequest(missing, 'incomplete_recording');
  const moved = plan?.materializedQuoteId
    ? { draft: { ...plan, materializedQuoteId: null, runId: `${plan.runId ?? id}.${customerId.slice(0, 8)}` }, quoteId: null, opportunityId: null }
    : {};
  const [row] = await db
    .update(consultations)
    .set({ customerId, customerSource: 'picked', updatedAt: new Date(), ...moved })
    .where(and(eq(consultations.id, id), or(isNull(consultations.leaseUntil), lt(consultations.leaseUntil, new Date()))!))
    .returning();
  if (!row) return null;
  if (row.draft && !row.draft.materializedQuoteId && (row.status === 'needs_person' || row.status === 'draft_ready')) await requeue(db, id);
  return row;
}
