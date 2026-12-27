import { networkCoverageReport } from '../../engineering/network-map';
import { currentVersions } from './calculator-revisions';
import { recheck } from './recheck';
import './audio-tools';
import './estimate-rehearsal';
import type { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { sizeRetention, retentionSkus } from './retention';
import { catalog } from './openai-draft';
import { CLIENT_SUPPLIED } from '@shared/proposals/catalogPricing';
import { productLinePrice } from '@shared/proposals/pricing-rules';
import { getBusinessRule } from '../../rules/store';
import { cleanTranscript, designSkus } from './design';
import { ESTIMATE_MODEL } from './estimate-ai';
import { createHash } from 'node:crypto';
import type { Db } from '../../db';
import { sql } from 'drizzle-orm';
import { PROTECH_TENANT } from '../services/tenants';
import { atLeast } from '@shared/modules';
import { PLAN_TIERS } from '@shared/service';
import type { EstimateReport } from '@shared/estimating';
import { consultationForQuote, getConsultationRow } from './views';
import { transcriptFromSegments } from './intake';
import { registerTool, type ToolDef } from '../../platform/mcp';
import { currentPrincipal, requireModule, hasScope } from '../../access/middleware';
import { badRequest, conflict, forbidden, parseBody } from '../../lib/http';
import { audit } from '../../core/audit';
import { rateLimit } from '../../lib/rate-limit';
import { os } from '../os/context';
import { getTranscriptRow } from '../services/transcripts';
import { guessCustomer } from './customer';
import { salesKey } from './settings';
import { estimate, attachComparison } from './estimate';
import { quoteWithdrawalReason } from './quote-withdrawal';
import { designStandards } from './standards-library';
import { listEstimates, latestEstimate, claimEstimate, finishEstimate } from './estimate-store';
import { consultationVisit, corroborates, matchVisit, recordingTime } from './estimate-match';
import { OpenAIDraftError } from './openai-draft';

const handler =
  (fn: (req: Request, res: Response) => Promise<void>) => (req: Request, res: Response, next: NextFunction) =>
    fn(req, res).catch(next);
const source = z.string().regex(/^[A-Za-z0-9_-]{1,100}$/);

async function schedule(task: () => Promise<void>) {
  const context = (
    globalThis as unknown as Record<symbol, { get?: () => { waitUntil?: (p: Promise<unknown>) => void } }>
  )[Symbol.for('@vercel/request-context')]?.get?.();
  if (context?.waitUntil) context.waitUntil(task());
  else await task();
}

// No opportunity, source title, customer, expected job, prompts or prices
// are accepted. Namespace with ':' so a Studio transcript cannot address it.
const blindInput = z.strictObject({
  requestId: z.string().uuid(),
  transcript: z.string().trim().min(30),
  recorderSummary: z.string().trim().min(1).optional(),
});
const fingerprint = z.string().regex(/^[a-f0-9]{64}$/);
const calibrationAdmin: NonNullable<ToolDef['permitted']> = p =>
  p.isAdmin && p.access.proposals === 'manage' && hasScope(p, 'proposals', 'manage');

// A retry of an existing request can still read the saved result. Never
// advance a withdrawn recording to a new claim, even for a calculator update.
async function priorWithdrawnRun(db: Db, transcript: string, key: string, requestId: string, admin: boolean) {
  const reason = quoteWithdrawalReason(transcript);
  if (!reason) return null;
  const [previous] = (await db.execute(sql`select id from proposals.estimate_runs
    where tenant_id=${PROTECH_TENANT} and kind='studio' and source_id=${key} and request_id=${requestId}::uuid`)).rows;
  if (previous) {
    const run = await latestEstimate(db, 'studio', key, admin);
    if (run?.id === previous.id) return run;
  }
  throw badRequest(reason, 'quote_withdrawn');
}

// The fictional sandbox binds each paid request to one set of inputs. A
// corrected transcript or summary needs a new approval, even after a failure.
// Use the original UUID so the tool audit and the estimate receipt agree.
async function priorFictionalRequest(db: Db, key: string, requestId: string) {
  const previous = await db.execute(sql`select source_id from proposals.estimate_runs
    where tenant_id=${PROTECH_TENANT} and kind='studio' and source_id like 'blind:sandbox:%'
      and request_id=${requestId}::uuid`);
  if (previous.rows.some(r => r.source_id !== key))
    throw conflict('This request ID already belongs to another sandbox test. Use a new ID only with new paid approval.', 'sandbox_conflict');
  return previous.rows.length > 0;
}

async function claimFictionalRequest(db: Db, key: string, requestId: string) {
  // Two changed inputs would otherwise have different source IDs and could
  // each spend on the same approval. Release this lock before calling OpenAI.
  return db.transaction(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('fictional-sandbox'),hashtext(${requestId}))`);
    if (await priorFictionalRequest(tx, key, requestId)) return;
    return claimEstimate(tx, 'studio', key, requestId);
  });
}

async function runBlindEstimate(
  db: Db,
  req: Request,
  inputs: { transcript: string; recorderSummary: string | null; requestId: string; sandboxId?: string; fictional?: true; keepReadings?: true },
) {
  const { transcript, recorderSummary, requestId } = inputs;
  const privateInput = recorderSummary === null ? transcript : 'plaud-preview-v1:' + JSON.stringify([transcript, recorderSummary]);
  const digest = createHash('sha256').update(privateInput).digest('hex');
  // Colon-delimited keys cannot resolve as Studio/native IDs. Keep the blind:
  // prefix for the shared paid-run lock and cost accounting, but do not expose
  // sandbox snapshots through historical blind or live estimate lookups.
  const key = inputs.sandboxId ? 'blind:sandbox:' + inputs.sandboxId : 'blind:' + digest;
  const previous = await priorWithdrawnRun(db, transcript, key, requestId, true);
  if (previous) return { digest, run: previous };
  await rateLimit(db, 'estimate:' + currentPrincipal(req).userId, 6, 60000);
  const apiKey = await salesKey(db);
  if (!apiKey) throw badRequest('Test the Sales OpenAI connection before estimating.');
  await os();
  const claim = inputs.fictional ? await claimFictionalRequest(db, key, requestId) : await claimEstimate(db, 'studio', key, requestId);
  if (claim) {
    await schedule(async () => {
      try {
        await audit(db, req, {
          module: 'proposals',
          action: inputs.sandboxId ? 'estimating.sandbox' : 'estimating.blind',
          entity: 'estimate',
          entityId: claim,
          after: inputs.fictional ? { digest, synthetic: true, model: ESTIMATE_MODEL } : { digest },
        });
        const readings = inputs.fictional && inputs.keepReadings ? [] as string[] : undefined;
        const { report } = await estimate(db, {
          captureFictional: readings ? value => readings.push(value) : undefined,
          id: claim,
          apiKey,
          transcript,
          recorderSummary,
          recordedAt: null,
          match: { name: null, customerId: null, site: '', reason: 'Blind calibration' },
          deadline: Date.now() + 255000,
          excludeQuoteId: null,
          blind: true,
        });
        // Never attach a subset. Rehearsal expects one reading per pass in order.
        if (readings?.length && readings.length === report.selection?.passes && readings.length <= 3 &&
            readings.every(r => r.length <= 90_000 && !recordReference.test(r) && !/sk-[a-z0-9_-]{10,}|bearer +[a-z0-9_-]+/i.test(r)))
          report.fictionalReadings = readings;
        // Keep the calculated snapshot without verbatim evidence on estimate lines.
        for (const item of report.items) item.evidence = '';
        await finishEstimate(db, claim, report);
      } catch (e) {
        await finishEstimate(
          db,
          claim,
          null,
          e instanceof OpenAIDraftError ? e.message : 'Blind estimate unavailable. Check catalog, rules and connection.',
        );
      }
    });
  }
  return { digest, run: await latestEstimate(db, 'studio', key, true), ...(inputs.fictional && { paidRunStarted: Boolean(claim) }) };
}

registerTool({
  name: 'proposals_blind_result', module: 'proposals', access: 'read', strictInput: true,
  permitted: calibrationAdmin,
  description: 'New estimate requests skip prompt cache writes. costCents estimates token usage including any reported writes. Earlier receipts keep their saved amounts. Admin with proposals management access. Read a blind estimator report by the digest returned for the transcript and optional original recorder summary, including report.selection for model pass counts (local matches excluded from v42), first-pass requirements, catalog decisions and corrections with numbered source references from v44, v45 confirmed order totals, withdrawals and custom pricing holds, selection.sources for final items and pendingProducts, v48 checks for short product names, equipment ratings and retained devices, v47 checks for recorder labor separately from bundled drives, delivery-only instructions, shared packs and exact models, v46 checks for selling units, missed shopping lists, separate racks and deferred purchases, designReview capacity findings and credits, selected design standards, scope blockers and provisional wiring. Never starts a paid run. For v49, check shared wiring, retained systems and new equipment separately. For v50, compare panel variants, speaker counts by room, cited camera approvals and provisional wiring hours. Anonymous speaker changes are context only. For v51, check room-specific cancellations against the surviving orders and verify component exclusions in product titles. Check direct panel requests and distinguish speaker positions from room names. For v54, check agreed device counts separately from coverage and mounting locations. For v55, check exact catalog orders, package counts and who supplies the wiring. For v56, verify the sale unit, approved quantity and destination of each order, including separately retained equipment. For v57, compare full product names, quantities and rooms with the final purchase instructions. Check separate packages and who supplies each item. Compare explicit package assignments with base lines and options. Shared purchases stay in base. A single explicit model order with no priced candidate can reach pendingProducts with zero readings. Check each named purchase against its own quantity, destination and supplier. Verify unitsPerSale, separate disks and trade-supplied mounting hardware. For v53, verify a room and quantity against the specific order. Check later decisions on replacements, switches and confirmed wiring.',
  input: { digest: fingerprint },
  handler: async ({ digest }, { db, principal }) => {
    if (!principal.isAdmin || !hasScope(principal,'proposals','manage')) throw forbidden('Calibration requires an administrator.');
    return { run: await latestEstimate(db, 'studio', 'blind:' + digest, true) };
  },
});

// A test has no transition into the live drafting worker. Only the saved
// recording is read. No CRM identity, prior scope or operator edits are copied.
registerTool({
  name: 'proposals_sandbox_estimate',
  module: 'proposals',
  access: 'write',
  strictInput: true,
  permitted: calibrationAdmin,
  description: 'Use this for estimator tests and replays instead of consultations_draft. Admin and Proposals manage required. By default checks readiness only, free. An explicitly withdrawn quote returns status withdrawn without a paid run. With express paid approval and confirmPaid:true, runs the saved transcript and optional recorder summary through blind estimation. No customer, live opportunity, quote, version, Inbox item, order, send or catalog edits. Only an isolated test report, usage and audit are stored. Poll proposals_sandbox_result with sandboxId.',
  input: {
    consultationId: z.string().uuid(),
    requestId: z.string().uuid().describe('Reuse on retries. A new UUID starts a separate test if paid approval is confirmed.'),
    confirmPaid: z.literal(true).optional(),
  },
  handler: async ({ consultationId, requestId, confirmPaid }, { db, req, principal }) => {
    const sandboxId = createHash('sha256').update(JSON.stringify([principal.userId, consultationId, requestId])).digest('hex');
    const existing = await latestEstimate(db, 'studio', 'blind:sandbox:' + sandboxId, true);
    if (existing) return { sandboxId, status: existing.status };
    const recording = await getConsultationRow(db, consultationId);
    const transcript = recording?.transcript?.trim() || transcriptFromSegments(recording?.segments ?? []);
    if (transcript.length < 30) throw badRequest('Choose a saved consultation with a complete transcript.');
    const recorderSummary = recording?.summary?.trim() || null;
    const reason = quoteWithdrawalReason(transcript);
    if (reason) return { sandboxId, status: 'withdrawn', reason, paidRunStarted: false };
    if (!confirmPaid) {
      return {
        sandboxId,
        status: (await salesKey(db)) ? 'ready' : 'provider_disabled',
        hasSummary: Boolean(recorderSummary),
        paidRunStarted: false,
      };
    }
    const { run } = await runBlindEstimate(db, req, { transcript, recorderSummary, requestId, sandboxId });
    return { sandboxId, status: run?.status ?? null };
  },
});

// This takes invented dialogue directly. There is no consultation ID, CRM
// match, expected answer, precomputed reading or destination for a live draft.
const recordReference = /[\x00-\x08\x0b\x0c\x0e-\x1f]|https?:\/\/|@|\b\d{10,}\b|\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b|\b\d{3}[-. )]{1,2}\d{3}[-. ]\d{4}\b/i;
registerTool({
  name: 'proposals_sandbox_fictional',
  module: 'proposals',
  access: 'write',
  strictInput: true,
  permitted: p => p.via !== 'device' && calibrationAdmin(p),
  description: 'Admin with Proposals manage. Fictional transcript and optional recorder summary only, never real client details. Default checks Sales OpenAI readiness only. With express paid approval for this test and confirmPaid:true, run the same OpenAI estimator in isolation. Reuse requestId on retries. A new UUID starts a separately billed test. Poll proposals_sandbox_result with sandboxId. No CRM matching, history, product research, catalog edits, sales drafts or sends. Opt in with keepReadings:true to save only the validated fictional answers with this test for free replay using proposals_rehearse_estimate. Never supply real data.',
  input: {
    synthetic: z.literal(true).describe('I am submitting a fictional walkthrough without client, contact or site identifiers.'),
    requestId: z.string().uuid().describe('One new UUID per authorized test. Retry with identical text and ID.'),
    transcript: z.string().max(150_000).trim().min(30),
    recorderSummary: z.string().max(60_000).trim().min(1).optional(),
    keepReadings: z.literal(true).optional().describe('Fictional tests only. Save this set of model answers for free replay. Off by default.'),
    confirmPaid: z.literal(true).optional().describe('Only after explicit approval of paid OpenAI usage. Omit for free readiness.'),
  },
  async handler({ requestId, transcript, recorderSummary = null, confirmPaid, keepReadings }, { db, req, principal }) {
    if (recordReference.test(transcript) || (recorderSummary && recordReference.test(recorderSummary)))
      throw badRequest('Remove links, identifiers and contact details from this fictional test.');
    if (!cleanTranscript(transcript).length) throw badRequest('Provide usable fictional dialogue.');
    const id = requestId.toLowerCase();
    const sandboxId = createHash('sha256')
      .update(JSON.stringify(['fictional-v1', principal.userId, id, transcript, recorderSummary])).digest('hex');
    const info = { sandboxId, model: ESTIMATE_MODEL, synthetic: true, hasSummary: Boolean(recorderSummary), paidRunStarted: false };
    const key = 'blind:sandbox:' + sandboxId;
    if (await priorFictionalRequest(db, key, id))
      return { ...info, status: (await latestEstimate(db, 'studio', key, true))?.status ?? null };
    const reason = quoteWithdrawalReason(transcript);
    if (reason) return { ...info, status: 'withdrawn', reason };
    if (!confirmPaid) return { ...info, status: (await salesKey(db)) ? 'ready' : 'provider_disabled' };
    const result = await runBlindEstimate(db, req, {
      transcript, recorderSummary, requestId: id, sandboxId, fictional: true, keepReadings,
    });
    return { ...info, status: result.run?.status ?? null, paidRunStarted: 'paidRunStarted' in result && result.paidRunStarted === true };
  },
});

registerTool({
  name: 'proposals_sandbox_result',
  module: 'proposals',
  access: 'read',
  strictInput: true,
  permitted: calibrationAdmin,
  description: 'New estimate requests skip prompt cache writes. costCents estimates token usage including any reported writes. Earlier receipts keep their saved amounts. Use report.designReview for final checks, unresolved findings, potential security option overlap and included-part credits. Read completeness.wiring for remaining unresolved or provisional routes. Check laborMinutes and per-item programmingMinutes including hubMinutes. For v42 and later, passes counts model reads only. Exact local matches are free. See pendingProducts for missing prices or unresolved candidates. From v44, report.selection includes cited sentence numbers for private checks. Check selection.sources for final items and pendingProducts. From v48, compare short product names, equipment ratings and retained devices against the final purchases and work. From v47, check recorder labor separately from bundled drives, delivery-only instructions, shared packs and exact models in pendingProducts. From v46, verify selling units, recovered purchases and any extra model pass. Check each rack switch and its local load separately. Distinguish deferred equipment and background discussion from confirmed orders. From v45, check the confirmed total for shared locations and pendingProducts for made-to-order pricing. Rehearsal reviewRanges point to possible recaps and never authorize items. Use report.selection to distinguish optional language in speech from model suggestions. Check report.technicalReview for grouped radio locations, rack fit and local power. Read model, requirement counts, lookup counts and specialty verification outcomes. Only an opted-in fictional test may include report.fictionalReadings for free rehearsal with identical inputs. Read one isolated estimator test report, item selection, labor and total from proposals_sandbox_estimate or proposals_sandbox_fictional. Admin and Proposals manage required. Never spends credits or publishes a sales draft. For v49, check shared wiring, retained systems and new equipment separately. For v50, compare panel variants, speaker counts by room, cited camera approvals and provisional wiring hours. Anonymous speaker changes are context only. For v51, check room-specific cancellations against the surviving orders and verify component exclusions in product titles. Check direct panel requests and distinguish speaker positions from room names. For v54, check agreed device counts separately from coverage and mounting locations. For v55, check exact catalog orders, package counts and who supplies the wiring. For v56, verify the sale unit, approved quantity and destination of each order, including separately retained equipment. For v57, compare full product names, quantities and rooms with the final purchase instructions. Check separate packages and who supplies each item. Compare explicit package assignments with base lines and options. Shared purchases stay in base. A single explicit model order with no priced candidate can reach pendingProducts with zero readings. Check each named purchase against its own quantity, destination and supplier. Verify unitsPerSale, separate disks and trade-supplied mounting hardware. For v53, verify a room and quantity against the specific order. Check later decisions on replacements, switches and confirmed wiring.',
  input: { sandboxId: fingerprint },
  handler: async ({ sandboxId }, { db }) => ({
    run: await latestEstimate(db, 'studio', 'blind:sandbox:' + sandboxId, true),
  }),
});

registerTool({
  name: 'proposals_preview_consultation_estimate',
  module: 'proposals',
  access: 'write',
  strictInput: true,
  permitted: calibrationAdmin,
  description: 'Start a paid private estimate preview only with explicit approval. Uses the saved full transcript and PLAUD summary from a consultation. Requires an administrator with Proposals management access. Does not create a proposal, alter the consultation or contact the client. Explicitly withdrawn quotes are blocked before a paid run. Otherwise returns a digest to poll with proposals_blind_result.',
  input: {
    consultationId: z.string().uuid(),
    requestId: z.string().uuid().describe('Reuse the same UUID when retrying this request.'),
  },
  handler: async ({ consultationId, requestId }, { db, req }) => {
    const recording = await getConsultationRow(db, consultationId);
    if (!recording || !['plaud', 'zapier'].includes(recording.source)) {
      throw badRequest('Choose a saved PLAUD consultation.');
    }
    const transcript = recording.transcript?.trim() || transcriptFromSegments(recording.segments);
    const recorderSummary = recording.summary?.trim();
    if (transcript.length < 30 || !recorderSummary) {
      throw badRequest('The preview requires both a complete transcript and a saved PLAUD summary.');
    }
    const { digest, run } = await runBlindEstimate(db, req, { transcript, recorderSummary, requestId });
    return { digest, status: run?.status ?? null };
  },
});

// The consultation router requires edit even for a read. Keep MCP readOnlyHint
// accurate without admitting read-only tokens or broadening calibration access.
const editor: NonNullable<ToolDef['permitted']> = p =>
  atLeast(p.access.proposals ?? 'none', 'edit') && hasScope(p, 'proposals', 'edit');
const read = { module: 'proposals', access: 'read', strictInput: true, permitted: editor } as const;
const kind = z.enum(['studio', 'native']);

registerTool({
  ...read, name: 'proposals_equipment_coverage',
  description: 'Audit active catalog network equipment for missing engineering profiles, power and camera recording details. Includes current calculator revisions. Does not place orders, update profiles or spend credits. Proposals edit and proposals:write required.',
  input: { offset: z.int().min(0).optional(), limit: z.int().min(1).max(100).optional() },
  async handler({offset=0,limit=50},{db}) {
    const {gaps,...counts}=await networkCoverageReport(db);
    return {...counts, calculators: await currentVersions(db), missing:gaps.length, gaps:gaps.slice(offset,offset+limit),
      nextOffset: offset+limit<gaps.length ? offset+limit : null};
  },
});
registerTool({
  ...read, name: 'proposals_recheck_equipment',
  description: 'Recheck the latest saved estimate equipment against available consultation scope, current catalog, provisional network, camera storage and speaker matching rules. Does not change the draft, verify final wiring, use AI or start a replay. Requires Proposals edit and proposals:write.',
  input:{kind,sourceId:source},
  handler:({kind,sourceId},{db})=>recheck(db,kind,sourceId),
});

registerTool({
  ...read, name: 'proposals_recording_capacity',
  description: 'Calculate provisional motion or continuous video storage for one UniFi UNVR and the smallest eligible priced drive. Include scoped doorbells. Default 62 days, 25% motion, 15% reserve. Set motionPercent to 100 for continuous. No web search, pricing change, order or quote edits. Requires Proposals edit and proposals:write.',
  input: {
    cameras: z.array(z.strictObject({sku:z.string().trim().regex(/^UVC-[a-z0-9-]{1,54}$/i),quantity:z.int().min(1).max(100)})).min(1).max(25),
    motionPercent:z.number().min(0.01).max(100).optional(),
    days:z.int().min(62).max(3660).optional(),
  },
  async handler({cameras,motionPercent,days},{db}) {
    const rows=await catalog(db,retentionSkus.map(s=>s.toLowerCase()),false,true,true);
    const pricing=await getBusinessRule(db,'proposalPricing');
    const active=[...rows.values()].filter(p=>p.supplier!==CLIENT_SUPPLIED && (productLinePrice(p,pricing)??0)>0);
    return sizeRetention(cameras,active,{motionPercent,days});
  },
});

registerTool({
  ...read, name: 'proposals_design_standards',
  description: 'Read the current ProTech estimating guide including doorbell wiring, alarm defaults, motion storage, network power, rack reserve, labor and catalog keys. Omit topic for the index or supply an exact topic from the index for its rules, lessons and conditional SKU hints. Hints are not scope or compatibility evidence. Requires Proposals edit and proposals:write. No paid run or changes.',
  input: { topic: z.string().trim().min(1).max(100).optional() },
  async handler({ topic }) {
    const { version, applications, principles, lessons } = designStandards;
    const index = {
      edition: version, designSkus, topics: applications.map(a => a.topic),
      principles: Object.keys(principles).length, lessons: Object.keys(lessons).length,
    };
    if (!topic) return index;
    const application = applications.find(a => a.topic.toLowerCase() === topic.toLowerCase());
    if (!application) throw badRequest('Choose a topic from the design standards index.');
    return { ...index, application: {
      topic: application.topic, rule: application.rule, catalogHints: application.skus,
      principles: application.principles.map(id => ({ id, rule: principles[id] })),
      lessons: application.lessons.map(id => ({ id, rule: lessons[id] })),
    } };
  },
});

registerTool({
  ...read, name: 'consultations_for_quote', prefix: 'consultations',
  description: 'Find the consultation behind a current or earlier proposal by quoteId. Returns its id, recorded date, open question count and whether this is the latest draft. Requires Proposals edit and proposals:write.',
  input: { quoteId: z.string().regex(/^[A-Za-z0-9_:.-]{1,100}$/) },
  async handler({ quoteId }, { db }) {
    const row = await consultationForQuote(db, quoteId);
    return { consultation: row ? {
      id: row.id, recordedAt: row.recordedAt, latest: row.latest, openQuestions: row.openQuestions.length,
    } : null };
  },
});

registerTool({
  ...read, name: 'proposals_list_estimates',
  description: 'List latest stored estimate status per consultation (native) or Studio transcript, newest first. Excludes blind calibration. Use kind and sourceId with proposals_estimate_result. Requires Proposals edit and proposals:write. No paid runs.',
  input: {
    kind: kind.optional(), status: z.enum(['running', 'completed', 'failed']).optional(),
    offset: z.number().int().min(0).max(2_000_000_000).optional(), limit: z.number().int().min(1).max(100).optional(),
  },
  async handler({ kind, status, offset = 0, limit = 25 }, { db }) {
    return listEstimates(db, kind, status, offset, limit);
  },
});

// Allowlist structured sell amounts and review counts only. Report text can contain
// transcript excerpts, contact information, URLs, or provider error details.
const numeric = (v: unknown) => typeof v === 'number' && Number.isFinite(v) ? v : null;
const count = (v: unknown) => Array.isArray(v) ? v.length : null;
function reportSummary(report: EstimateReport) {
  const c = report.completeness;
  const w = c?.wiring;
  const terms = report.commercial;
  const crew = report.crew;
  return {
    ...(report.designReview && { designReview: {
      checkedLines: numeric(report.designReview.checkedLines),
      findings: count(report.designReview.findings),
      corrections: count(report.designReview.corrections),
    }}),
    ...(report.laborMinutes && { laborMinutes: {
      installation: numeric(report.laborMinutes.installation), programming: numeric(report.laborMinutes.programming),
      hubs: numeric(report.laborMinutes.hubs), programmingRateCents: numeric(report.laborMinutes.programmingRateCents),
    }}),
    ...(report.staffingEstimate && { staffingEstimate: {
      people: numeric(report.staffingEstimate.people),
      estimatedPersonHours: numeric(report.staffingEstimate.estimatedPersonHours),
    }}),
    ...(Array.isArray(report.timeChecks) && { timeChecks: {
      matched: report.timeChecks.filter(t=>t?.status==='matches').length,
      review: report.timeChecks.filter(t=>t?.status==='review').length,
      context: report.timeChecks.filter(t=>t?.status==='context').length,
      staffing: report.timeChecks.filter(t=>t?.kind==='total' && t.status==='matches' && (t.crewSize || Array.isArray(t.blocks) && t.blocks.length))
        .slice(0,1).map(t=>({people:numeric(t.crewSize),elapsedHours:numeric(t.statedHours),personHours:numeric(t.personHours),
          ...(Array.isArray(t.blocks) && {blocks:t.blocks.slice(0,2).map(b=>({people:numeric(b?.people),elapsedHours:numeric(b?.hours)}))}),
        })),
    }}),
    ...(crew ? { crew: {
      deviceHours: numeric(crew.deviceHours), wiringHours: numeric(crew.wiringHours), otherHours: numeric(crew.otherHours),
      quotedHours: numeric(crew.quotedHours), extraHours: numeric(crew.extraHours), reserveHours: numeric(crew.reserveHours),
      scheduledHours: numeric(crew.scheduledHours), laborShare: numeric(crew.laborShare),
    } } : {}),
    commercial: terms ? {
      construction: terms.construction === 'existing' || terms.construction === 'new_construction' ? terms.construction : null,
      scheduleBps: Array.isArray(terms.scheduleBps) ? terms.scheduleBps.map(numeric) : null,
      support: Array.isArray(terms.support) ? terms.support.filter(p => PLAN_TIERS.some(t => t.key === p?.tier))
        .map(p => ({ tier: p.tier, annualCents: numeric(p.annualCents), recommended: p.recommended === true })) : null,
      monitoringOffer: ['intrusion','intrusion_fire','none'].includes(terms.monitoringOffer) ? terms.monitoringOffer : null,
      monitoringMonthlyCents: numeric(terms.monitoringMonthlyCents),
    } : null,
    sourceCounts: report.sourceCounts ? {
      transcriptExcerpts: numeric(report.sourceCounts.transcriptExcerpts),
      recorderSummaryExcerpts: numeric(report.sourceCounts.recorderSummaryExcerpts),
    } : null,
    standards: report.standards ? {
      edition: report.standards.edition === designStandards.version ? designStandards.version : null,
      topics: designStandards.applications.filter(a => Array.isArray(report.standards?.applications) &&
        report.standards.applications.some(b => b?.topic === a.topic)).map(a => a.topic),
    } : null,
    catalogCorrections: Array.isArray(report.revisions) ? {
      attempts: report.revisions.length,
      searches: report.revisions.reduce((total, revision) => total + (numeric(revision?.searches) ?? 0), 0),
      added: report.revisions.reduce((total, revision) => total + (count(revision?.added) ?? 0), 0),
    } : null,
    designReviewCount: Array.isArray(report.questions) ? report.questions.filter(q => typeof q === 'string' && q.startsWith('Design review ·')).length : null,
    version: numeric(report.version), totalCents: numeric(report.totalCents), hours: numeric(report.hours),
    equipmentCents: numeric(report.equipmentCents), laborCents: numeric(report.laborCents),
    feesCents: numeric(report.feesCents), taxCents: numeric(report.taxCents), taxPercent: numeric(report.taxPercent),
    itemCount: count(report.items), openQuestions: count(report.questions), engineeringFindings: count(report.engineering?.findings),
    ownerConfirmations: count(report.confirmations), fullReviewCount: count(report.technicalReview),
    criticalGaps: Array.isArray(report.gaps) ? report.gaps.filter(g => g?.critical === true).length : null,
    completeness: c ? {
      status: c.status === 'incomplete' || c.status === 'review' ? c.status : null,
      blockers: count(c.blockers), priorities: count(c.priorities), options: count(c.options), missingSystems: count(c.missingSystems),
      wiring: w ? {
        runs: numeric(w.runs), provisionalRuns: numeric(w.provisionalRuns), unresolved: numeric(w.unresolved), crewHours: numeric(w.crewHours),
        bulkCable: typeof w.bulkCable === 'boolean' ? w.bulkCable : null,
      } : null,
    } : null,
    previous: report.previous ? { totalCents: numeric(report.previous.totalCents), hours: numeric(report.previous.hours) } : null,
    benchmark: report.benchmark ? { totalCents: numeric(report.benchmark.totalCents), hours: numeric(report.benchmark.hours) } : null,
  };
}

registerTool({
  ...read, name: 'proposals_estimate_result',
  description: 'Read designReview counts for checked lines, corrections and findings, including separate security packages that may overlap the base price. Read laborMinutes for installation and programming, including hub allowances within programming. Read changed calculators, stored review counts, sell totals, elapsed crew hours by device, wiring and other work, unbilled scheduling reserve, private counts of matched and unresolved time statements and explicitly stated full-visit staffing or successive work periods, separate staffingEstimate for assigned people without agreed time, standards, corrections, prior totals and fresh-draft suggestions for the payment schedule, recommended service tier, upgrades and monitoring offer. Offers do not imply selection or enrollment. Revisions may retain negotiated terms. Native takes the consultation id, studio the transcript id. Requires Proposals edit and proposals:write. No paid run, calibration, transcript, supplier costs or provider messages.',
  input: { kind, sourceId: source },
  async handler({ kind, sourceId }, { db }) {
    const r = await latestEstimate(db, kind, sourceId, false);
    return { run: r ? {
      id: r.id, status: r.status, startedAt: r.startedAt, finishedAt: r.finishedAt,
      upgradeAvailable: r.upgradeAvailable ?? null, calculatorUpdates:r.calculatorUpdates,
      report: r.status === 'completed' && r.report ? reportSummary(r.report) : null,
    } : null };
  },
});

export function estimateRoutes(r: Router, db: Db) {
  const manage = requireModule('proposals', 'manage');
  // @mcp proposals_blind_result
  r.get(
    '/estimates/blind/:digest',
    manage,
    handler(async (req, res) => {
      if (!currentPrincipal(req).isAdmin) throw forbidden('Calibration requires an administrator.');
      res.set('Cache-Control', 'no-store');
      const valid = fingerprint.safeParse(req.params.digest);
      if (!valid.success) throw badRequest('Invalid calibration identifier.');
      const digest = valid.data;
      res.json({ run: await latestEstimate(db, 'studio', 'blind:' + digest, true) });
    }),
  );

  // @mcp skip Paid calibration requires private transcript submission outside tool audit logs.
  r.post(
    '/estimates/blind',
    manage,
    handler(async (req, res) => {
      const user = currentPrincipal(req);
      if (!user.isAdmin) throw forbidden('Calibration requires an administrator.');
      res.set('Cache-Control', 'no-store');
      const b = parseBody(blindInput, req);
      res.json(await runBlindEstimate(db, req, { ...b, recorderSummary: b.recorderSummary ?? null }));
    }),
  );

  // @mcp proposals_recheck_equipment
  r.get('/estimates/:kind/:id/recheck',handler(async(req,res)=>{
    res.set('Cache-Control','no-store');
    res.json(await recheck(db,kind.parse(req.params.kind),source.parse(req.params.id)));
  }));
  // @mcp proposals_estimate_result proposals_list_estimates
  r.get(
    '/estimates/:kind/:id',
    handler(async (req, res) => {
      res.set('Cache-Control', 'no-store');
      res.json({
        run: await latestEstimate(
          db,
          z.enum(['studio', 'native']).parse(req.params.kind),
          source.parse(req.params.id),
          currentPrincipal(req).isAdmin,
        ),
      });
    }),
  );
  // @mcp skip Starts paid AI replay of a private transcript. Read stored results with proposals_estimate_result.
  r.post(
    '/estimates/studio/:id',
    handler(async (req, res) => {
      const user = currentPrincipal(req);
      const id = source.parse(req.params.id);
      const b = parseBody(z.strictObject({ requestId: z.string().uuid() }), req);
      await rateLimit(db, 'estimate:' + user.userId, 6, 60000);
      const { ctx, tenantId } = await os();
      const recording = await getTranscriptRow(ctx, tenantId, id);
      if (!['plaud-export', 'plaud-mcp'].includes(recording.source_kind))
        throw badRequest('Choose an imported PLAUD transcript.');
      const previous = await priorWithdrawnRun(db, recording.transcript, id, b.requestId, user.isAdmin);
      if (previous) {
        res.json({ run: previous });
        return;
      }
      const apiKey = await salesKey(db);
      if (!apiKey) throw badRequest('Test the Sales OpenAI connection before estimating.');
      const claim = await claimEstimate(db, 'studio', id, b.requestId);
      if (claim) {
        const task = async () => {
          try {
            await audit(db, req, {
              module: 'proposals',
              action: 'estimating.replay',
              entity: 'transcript',
              entityId: id,
              after: { run: claim },
            });
            const deadline = Date.now() + 255000;
            const recordedAt = recordingTime(recording.source_name);
            // Use the consultation worker's contact/booking lookup, without an editor-provided title.
            const guess = await guessCustomer(db, {
              title: '',
              recordedAt,
              transcript: recording.transcript,
              segments: [],
            });
            const visit = await consultationVisit(db, recordedAt).catch(() => null);
            const match = await matchVisit(
              db,
              visit && corroborates(visit, recording.transcript) ? visit : null,
              guess.customerId,
              false,
            );
            const { report } = await estimate(db, {
              id: claim,
              apiKey,
              recordedAt,
              match,
              deadline,
              transcript: recording.transcript,
              excludeQuoteId: recording.applied_quote_id,
            });
            await attachComparison(db, report, recording.applied_quote_id, id);
            await finishEstimate(db, claim, report);
          } catch (e) {
            await finishEstimate(
              db,
              claim,
              null,
              e instanceof OpenAIDraftError
                ? e.message
                : 'Estimate unavailable. Check approved rules, catalog and connection settings.',
            );
          }
        };
        await schedule(task);
      }
      res.json({ run: await latestEstimate(db, 'studio', id, user.isAdmin) });
    }),
  );
}
