import type { Request } from 'express';
import { and, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { auditLog } from '@shared/schema';
import type { EngineeringContext, EngineeringSample } from '@shared/engineering';
import type { Db } from '../db';
import { audit } from '../core/audit';
import { badRequest, clientIp, conflict } from '../lib/http';
import { credentials, environment } from './settings';
import { MODEL, research, ResearchValidationError } from './research';

// One atomic claim per confirmation. The initial ID is unchanged so previously
// consumed attempts cannot replay. Two explicit follow-ups are available only
// after a completed test that failed or supplied no usable citations.
const attempts = [
  '31dfb2ff-105f-4a23-a657-614347ca466f',
  '12a5d0ef-751f-4146-a7bc-f8a13b68afe3',
  '97d05d3a-77a8-493d-88d4-a9ac5cd63722',
];
const completed = 'engineering.sample.finished';
const sample: EngineeringContext = {
  tenantId: 'sample',
  quoteId: 'sample',
  opportunityId: 'sample',
  jobId: null,
  version: 1,
  title: 'Wireless zone',
  // No private extraction request. Only public catalog identity and a fixed
  // technical question can leave the server.
  sources: [],
  warnings: [],
  lines: [
    {
      id: 'streamer',
      productId: 'sample',
      name: 'Episode Lynk',
      manufacturer: 'Episode',
      model: 'EA-300-LYNK',
      sku: 'EA-300-LYNK',
      quantity: 1,
      category: 'Audio',
      system: 'Audio',
      location: 'Upstairs',
      selected: true,
      optional: false,
      optionGroup: '',
      description: '',
      manualIds: [],
    },
  ],
};

export async function lastSample(db: Db): Promise<EngineeringSample | null> {
  const claims = await db.select({ id: auditLog.id, at: auditLog.at }).from(auditLog).where(inArray(auditLog.id, attempts));
  const claim = claims.sort((a, b) => attempts.indexOf(b.id) - attempts.indexOf(a.id))[0];
  if (!claim) return null;
  const [done] = await db
    .select({ result: auditLog.after })
    .from(auditLog)
    .where(and(eq(auditLog.entity, 'engineering_sample'), eq(auditLog.entityId, claim.id), eq(auditLog.action, completed)));
  if (!done) return initial(claim.at);
  return withRetry(done.result as EngineeringSample, claim.id);
}

function withRetry(out: EngineeringSample, id: string) {
  return (out.status === 'uncited' || out.status === 'failed') && attempts.indexOf(id) < attempts.length - 1
    ? { ...out, retryOf: id }
    : out;
}

function primarySource(url: string | undefined): url is string {
  if (!url || url.length > 1000) return false;
  try {
    const u = new URL(url);
    return (
      u.protocol === 'https:' &&
      !u.port &&
      !u.username &&
      !u.password &&
      /(^|\.)(control4\.com|snapav\.com|snapone\.com|episodeaudio\.com)$/i.test(u.hostname)
    );
  } catch {
    return false;
  }
}

function initial(at: Date): EngineeringSample {
  return {
    status: 'started',
    startedAt: at.toISOString(),
    searches: 0,
    sources: 0,
    inputCount: 0,
    outputCount: 0,
    citations: [],
  };
}

// Count actual completed web tools separately from citations retained by Engineering.
// No provider messages, credentials, request bodies or rejected passages in diagnostics.
const metadata = z.object({
  usage: z.object({ input_tokens: z.number(), output_tokens: z.number(), input_tokens_details: z.object({ cached_tokens: z.number() }).nullish() }).nullish(),
  output: z
    .array(
      z.object({
        type: z.string(),
        status: z.string().nullish(),
        action: z.object({ sources: z.array(z.object({ url: z.string().optional() })).nullish() }).nullish(),
      }),
    )
    .optional(),
  incomplete_details: z.object({ reason: z.string() }).nullish(),
  error: z.object({ param: z.string().nullish(), code: z.string().nullish() }).nullish(),
});
export async function paidSample(db: Db, req: Request, retryOf?: string): Promise<EngineeringSample> {
  let attempt = attempts[0];
  if (retryOf) {
    const previous = await lastSample(db);
    if (previous?.retryOf !== retryOf || !attempts.includes(retryOf)) throw conflict('This test cannot be repeated.');
    attempt = attempts[attempts.indexOf(retryOf) + 1];
  }
  const { apiKey } = await credentials(db);
  if (!apiKey) throw badRequest('The Engineering connection is unavailable.');
  const [claim] = await db
    .insert(auditLog)
    .values({
      id: attempt,
      actorUserId: req.principal!.userId,
      actorLabel: req.principal!.name,
      actorKind: 'user',
      ip: clientIp(req),
      module: 'proposals',
      entity: 'engineering_sample',
      entityId: attempt,
      action: 'engineering.sample.started',
      after: { model: MODEL, product: 'EA-300-LYNK', environment: environment() },
    })
    .onConflictDoNothing()
    .returning({ at: auditLog.at });
  if (!claim) throw conflict('This one-time test has already started. Refresh to see its result.');
  const out = initial(claim.at);
  let sent = false;
  const signal = AbortSignal.timeout(150000);
  try {
    const result = await research(sample, {
      apiKey,
      signal,
      fetch: async (url, init) => {
        if (sent || url !== 'https://api.openai.com/v1/responses' || !JSON.parse(String(init?.body)).tools) throw Error();
        sent = true;
        const response = await fetch(url, init);
        out.http = response.status;
        const parsed = metadata.safeParse(
          await response
            .clone()
            .json()
            .catch(() => null),
        );
        if (parsed.success) {
          const data = parsed.data;
          const calls = (data.output ?? []).filter((o) => o.type === 'web_search_call' && o.status === 'completed');
          out.searches = calls.length;
          const sources = new Set(calls.flatMap((c) => (c.action?.sources ?? []).map((s) => s.url).filter(Boolean)));
          out.sources = sources.size;
          out.primarySources = [...sources].filter(primarySource).slice(0, 6);
          out.inputCount = data.usage?.input_tokens ?? 0;
          out.cachedCount = data.usage?.input_tokens_details?.cached_tokens ?? 0;
          out.outputCount = data.usage?.output_tokens ?? 0;
          const code = data.error?.code;
          if (data.incomplete_details?.reason === 'max_output_tokens') out.diagnostic = 'The response reached its token limit.';
          else if (code === 'insufficient_quota') out.diagnostic = 'OpenAI reported insufficient quota.';
          else if (code === 'model_not_found') out.diagnostic = 'The configured model is unavailable to this key.';
          else if (code === 'invalid_api_key') out.diagnostic = 'OpenAI rejected the saved key.';
          else if (code === 'rate_limit_exceeded') out.diagnostic = 'OpenAI rate limit reached.';
        }
        return response;
      },
    });
    out.citations = result.findings.flatMap((f) =>
      f.evidence.flatMap((e) => (e.url ? [{ url: e.url, excerpt: e.excerpt, detail: f.detail, nextStep: f.nextStep }] : [])),
    );
    out.status = out.searches && out.citations.length ? 'cited' : 'uncited';
  } catch (error) {
    out.status = 'failed';
    if (error instanceof ResearchValidationError) out.diagnostic ??= error.reason;
    out.diagnostic ??= signal.aborted
      ? 'The test timed out.'
      : out.http === 403
        ? 'OpenAI denied the research request.'
        : out.http === 200
          ? 'Engineering could not validate the response.'
          : 'The request did not complete.';
  }
  await audit(db, req, { module: 'proposals', entity: 'engineering_sample', entityId: attempt, action: completed, after: out });
  return withRetry(out, attempt);
}
