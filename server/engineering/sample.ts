import type { Request } from 'express';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { auditLog } from '@shared/schema';
import type { EngineeringContext, EngineeringSample } from '@shared/engineering';
import type { Db } from '../db';
import { audit } from '../core/audit';
import { badRequest, clientIp, conflict } from '../lib/http';
import { credentials } from './settings';
import { MODEL, research } from './research';

// One explicit admin-authorized diagnostic per installation, even on a double
// click, concurrent requests or a lost response. Ordinary review settings stay off.
// This fixed primary key claims the attempt atomically in the existing audit log.
const attempt = '31dfb2ff-105f-4a23-a657-614347ca466f';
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
  const [claim] = await db.select({ at: auditLog.at }).from(auditLog).where(eq(auditLog.id, attempt));
  if (!claim) return null;
  const [done] = await db
    .select({ result: auditLog.after })
    .from(auditLog)
    .where(and(eq(auditLog.entity, 'engineering_sample'), eq(auditLog.entityId, attempt), eq(auditLog.action, completed)));
  return done ? (done.result as EngineeringSample) : initial(claim.at);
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
  usage: z.object({ input_tokens: z.number(), output_tokens: z.number() }).nullish(),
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
export async function paidSample(db: Db, req: Request): Promise<EngineeringSample> {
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
      after: { model: MODEL, product: 'EA-300-LYNK' },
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
          out.sources = new Set(calls.flatMap((c) => (c.action?.sources ?? []).map((s) => s.url).filter(Boolean))).size;
          out.inputCount = data.usage?.input_tokens ?? 0;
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
  } catch {
    out.status = 'failed';
    out.diagnostic ??= signal.aborted
      ? 'The test timed out.'
      : out.http === 403
        ? 'OpenAI denied the research request.'
        : out.http === 200
          ? 'Engineering could not validate the response.'
          : 'The request did not complete.';
  }
  await audit(db, req, { module: 'proposals', entity: 'engineering_sample', entityId: attempt, action: completed, after: out });
  return out;
}
