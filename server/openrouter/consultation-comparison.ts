// Isolated replay of a completed blind run. Never put source material,
// customer references, credentials, historical answers or prompts in the ledger.
import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { hasScope } from '../access/middleware';
import type { Db } from '../db';
import { badRequest } from '../lib/http';
import { registerTool } from '../platform/mcp';
import { estimate } from '../proposals/consultations/estimate';
import { getConsultationRow } from '../proposals/consultations/views';
import { transcriptFromSegments } from '../proposals/consultations/intake';
import { quoteWithdrawalReason } from '../proposals/consultations/quote-withdrawal';
import { PROTECH_TENANT } from '../proposals/services/tenants';
import { os } from '../proposals/os/context';
import { api, config, environment, usage } from './settings';
import { reserveReplay, replayReservation } from './research';

const model = 'google/gemini-3.1-flash-lite';
const digest = (x: string) => createHash('sha256').update(x).digest('hex');
const sha = z.string().regex(/^[0-9a-f]{64}$/);
const input = {
  runId: z.string().uuid().transform(v => v.toLowerCase()),
  consultationId: z.string().uuid().optional(),
  transcript: z.string().trim().min(30).max(150000).optional(),
  recorderSummary: z.string().trim().min(1).max(100000).optional(),
  confirmPaid: z.literal(true).optional(),
};
type Input = z.infer<z.ZodObject<typeof input>>;

async function verifiedSource(db: Db, args: Input, userId: string) {
  const [ref] = (await db.execute<{ source: string; request: string; audit: string | null }>(sql`
    select source_id as source, request_id as request,
      (select "after"->>'digest' from core.audit_log where entity_id=r.id::text
       and module='proposals' and action='estimating.sandbox' limit 1) as audit
    from proposals.estimate_runs r where r.id=${args.runId} and tenant_id=${PROTECH_TENANT}
    and kind='studio' and status='completed' and source_id like 'blind:%'`)).rows;
  const reject = () => badRequest('Use the unmodified source of a completed blind test.');
  if (!ref) throw reject();
  let { transcript, recorderSummary } = args;
  if (args.consultationId) {
    if (transcript || recorderSummary || ref.source !== 'blind:sandbox:' +
        digest(JSON.stringify([userId, args.consultationId, ref.request]))) throw reject();
    const row = await getConsultationRow(db, args.consultationId);
    transcript = row?.transcript?.trim() || transcriptFromSegments(row?.segments ?? []);
    recorderSummary = row?.summary?.trim() || undefined;
  }
  if (!transcript || transcript.length < 30 || !recorderSummary || quoteWithdrawalReason(transcript)) throw reject();
  const source = digest('plaud-preview-v1:' + JSON.stringify([transcript, recorderSummary]));
  if ((args.consultationId ? ref.audit : ref.source.slice(6)) !== source || !sha.safeParse(source).success) throw reject();
  return { transcript, recorderSummary };
}

// Restrict the comparison to the production estimator's own request shape.
// No custom instructions, supplied evidence lists or model endpoints.
function requestBody(prompt: string, format: 'structured' | 'json' | 'text') {
  const { input, text, instructions } = JSON.parse(prompt);
  const schema = text.format.schema;
  // Some model hosts reject numeric bounds and large repeated sections
  // when compiling a constrained decoder. Still validate the full schema
  // locally and supply every limit as an instruction in all three modes.
  const compact = JSON.parse(JSON.stringify(schema, (k,v) =>
    ['minimum','maximum','minLength','maxLength','minItems','maxItems'].includes(k) ? undefined : v));
  const body = JSON.stringify({
    model, store: false, max_tokens: 12000, ...(format !== 'text' && {reasoning: { effort: 'medium' }}),
    provider: { data_collection: 'deny', zdr: true, allow_fallbacks: false,
      max_price: { prompt: 0.3, completion: 1.8, request: 0 } },
    messages: [
      { role: 'system', content: instructions + '\nReturn only one JSON object matching this schema. Fill every required key. Use empty arrays for absent lists, never invent citations. Use a short anchor copied exactly from the transcript. No Markdown.\n' + JSON.stringify(schema) },
      { role: 'user', content: input },
    ],
    response_format: format === 'structured' ? { type: 'json_schema', json_schema: { name: 'protech_estimate', strict: true, schema: compact } }
      : format === 'json' ? { type: 'json_object' } : undefined,
  });
  if (Buffer.byteLength(body) > 325000) throw new Error('size');
  return body;
}

type Receipt = { costMicros: number | null; inputTokens: number; outputTokens: number; status: string };
async function compare(db: Db, claim: { key: string; id: string }, source: { transcript: string; recorderSummary: string }) {
  const receipts: Receipt[] = [];
  const timeout = AbortSignal.timeout(175000);
  async function generate(prompt: string) {
    if (receipts.length >= 3) throw new Error('pass limit');
    const meter: Receipt = { costMicros: null, inputTokens: 0, outputTokens: 0, status: 'unconfirmed' };
    receipts.push(meter);
    for (const format of ['structured', 'json', 'text'] as const) {
      const response = await fetch(api + '/chat/completions', {
        method: 'POST', cache: 'no-store', redirect: 'error', signal: timeout,
        headers: { Authorization: 'Bearer ' + claim.key, 'Content-Type': 'application/json', 'X-OpenRouter-Title': 'ProTech OS' },
        body: requestBody(prompt, format),
      });
      const r = await response.json();
      // A rejected schema can be retried in JSON mode only before generation.
      if (format !== 'text' && response.status === 400 && !r?.id && !r?.usage) continue;
      if (!response.ok) {
        meter.status = 'HTTP ' + response.status;
        if ([400,401,402,403,404,429].includes(response.status) && !r?.id && !r?.usage) meter.costMicros = 0;
        throw new Error('rejected');
      }
      const usage = z.object({ cost: z.number().nonnegative(), prompt_tokens: z.int().nonnegative(), completion_tokens: z.int().nonnegative() }).parse(r.usage);
      meter.costMicros = Math.ceil(usage.cost * 1e6);
      meter.inputTokens = usage.prompt_tokens;
      meter.outputTokens = usage.completion_tokens;
      const choice = r.choices?.[0];
      if (r.model !== model || choice?.finish_reason !== 'stop') {
        meter.status = choice?.finish_reason === 'length' ? 'output limit' : 'incomplete';
        throw new Error('incomplete');
      }
      meter.status = 'invalid JSON';
      const json = z.string().max(120000).parse(choice.message.content).trim();
      const reading = JSON.parse(json.replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,''));
      meter.status = format;
      return reading;
    }
    throw new Error('format');
  }
  let error: string | null = null;
  let result: object | null = null;
  try {
    const { report } = await estimate(db, {
      id: claim.id, apiKey: '', blind: true, recordedAt: null, excludeQuoteId: null, ...source,
      match: { customerId: null, name: null, site: '', reason: 'Blind comparison' },
      deadline: Date.now() + 185000, rehearsal: generate,
      fetch: async () => { throw new Error('Unexpected external lookup'); },
    });
    const correctionHeld = report.revisions?.some(r => r.notes.some(n => /Invalid synthetic|Correction unavailable/.test(n))) ?? false;
    result = { version: report.version, correctionHeld, items: report.items.map(({ sku, name, room, quantity, clientSupplied }) =>
      ({ sku, name, room, quantity, ...(clientSupplied && { clientSupplied }) })) };
  } catch (e) {
    const issue = e instanceof Error && /^Invalid synthetic response at [\w.]+ \([a-z_]+\)\.$/.test(e.message);
    error = issue ? (e as Error).message.replace('synthetic', 'structured') : 'Comparison did not produce a valid item list.';
  }
  const cost = receipts.some(r => r.costMicros === null) ? null : receipts.reduce((n,r) => n + (r.costMicros ?? 0), 0);
  await db.execute(sql`update core.openrouter_runs set status=${error ? 'failed' : 'completed'}, cost_micros=${cost},
    result=${JSON.stringify({ report: result, receipts })}::jsonb, error=${error}
    where id=${claim.id} and environment=${environment()} and task='tests' and status='running'`);
}

registerTool({
  name: 'proposals_openrouter_compare', module: 'proposals', access: 'write', strictInput: true,
  permitted: p => p.via !== 'device' && p.isAdmin && p.access.proposals === 'manage' && hasScope(p,'proposals','manage'),
  description: 'Admin with Proposals manage. Replay a completed blind estimate on Gemini 3.1 Flash-Lite with zero data retention. Supply its runId plus the same saved consultationId or the exact prior transcript and recorderSummary. Free by default. Only with express approval for paid processing of those records by OpenRouter set confirmPaid. Read a started result with runId only. One comparison per baseline. Returns private item counts, usage and costs. No CRM, quotes or sends.',
  input,
  async handler(args, { db, principal }) {
    let key = 'estimate-test:blind:' + args.runId;
    const read = async () => (await db.execute(sql`select id, model,
      case when status='running' and started_at<now()-interval '5 minutes' then 'failed' else status end as status,
      cost_micros::int as "costMicros", error, result->'receipts' as receipts, result->'report' as report
      from core.openrouter_runs where environment=${environment()} and task='tests' and request_key=${key}`)).rows[0];
    let previous = await read();
    // Earlier deployments could reject the schema before inference. Keep
    // the original receipt. Never retry a billed, timed-out or unknown run.
    if (previous?.status === 'failed' && previous.costMicros === 0 &&
        Array.isArray(previous.receipts) && previous.receipts.length === 1 &&
        previous.receipts[0]?.status === 'HTTP 400' && previous.receipts[0]?.inputTokens === 0 &&
        previous.receipts[0]?.outputTokens === 0) {
      key += ':format2';
      previous = await read();
    }
    if (previous) return { ...previous, paidRunStarted: false };
    const source = await verifiedSource(db, args, principal.userId);
    if (!args.confirmPaid) {
      const c = await config(db), u = await usage(db);
      const remaining = Math.min(c.settings.monthlyLimitCents*10000-u.spentMicros-u.reservedMicros,
        c.settings.assignments.tests.limitCents*10000-u.taskSpentMicros.tests);
      const status = !c.key || !c.settings.enabled ? 'disabled' : remaining < replayReservation ? 'budget' : 'ready';
      return { status, model, paidRunStarted: false, remainingMicros: remaining, reserveMicros: replayReservation };
    }
    await os();
    const claim = await db.transaction(tx => reserveReplay(tx, key, model));
    if (claim.prior) return { ...await read(), paidRunStarted: false };
    const context = (globalThis as unknown as Record<symbol, { get?: () => { waitUntil?: (task: Promise<void>) => void } }>)
      [Symbol.for('@vercel/request-context')]?.get?.();
    const task = compare(db, claim, source);
    if (context?.waitUntil) context.waitUntil(task);
    else await task;
    return { ...await read(), paidRunStarted: true };
  },
});
