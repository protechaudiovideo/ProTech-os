// Static, invented selection tasks. No customer, catalog, transcript, prompt,
// price or expected answer is accepted from the caller.
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { routerModels, type RouterModel } from '@shared/openrouter';
import { hasScope } from '../access/middleware';
import type { Db } from '../db';
import { badRequest } from '../lib/http';
import { registerTool } from '../platform/mcp';
import { reserveSelection, testReserveMicros } from './research';
import { api, config, environment, usage } from './settings';

const examples = [
  'Job 1. Supply two indoor access points, actually three. Quote one outdoor unit as an option. Keep the existing gateway.',
  'Job 2. Supply one receiver. Keep both existing speakers. Drop the subwoofer entirely.',
  'Job 3. Supply two cameras and one recorder. Add a third identical camera as a separate option.',
];
const products = ['indoor AP', 'outdoor AP', 'gateway', 'receiver', 'speaker', 'subwoofer', 'camera', 'recorder'];
const expected = { base: [3,0,0,1,0,0,2,1], optional: [0,1,0,0,0,0,1,0], existing: [0,0,1,0,2,0,0,0] };
const counts = z.array(z.int().min(0).max(99)).length(products.length);
const selection = z.strictObject({ base: counts, optional: counts, existing: counts });
const score = z.strictObject({ matched: z.int().min(0).max(products.length), selected: selection });

function payload(model: RouterModel) {
  const body = JSON.stringify({
    model, max_tokens: 512, temperature: 0, store: false,
    provider: {
      data_collection: 'deny', zdr: true, allow_fallbacks: false, require_parameters: true,
      max_price: { prompt: 1, completion: 5, request: 0 },
    },
    messages: [
      { role: 'system', content: 'Return JSON only with integer arrays base, optional and existing. Count devices to supply now, quoted separately, and reused respectively. Use exactly the product order given, zero for absent or declined, and the final stated quantities.' },
      { role: 'user', content: JSON.stringify({ products, examples }) },
    ],
    response_format: {
      type: 'json_schema',
      json_schema: { name: 'fictional_devices', strict: true, schema: z.toJSONSchema(selection, { target: 'draft-7' }) },
    },
  });
  // The one-cent reservation covers 4,096 prompt bytes plus provider
  // framing and 512 completion tokens at the specified price ceilings.
  if (Buffer.byteLength(body) > 4096) throw badRequest('Fictional test exceeds the request budget.');
  return body;
}

type Claim = Awaited<ReturnType<typeof reserveSelection>>;
async function evaluate(db: Db, claim: Claim, model: RouterModel, body: string) {
  if (claim.prior) {
    const { id, status, costMicros, result } = claim.prior;
    return { id, model, status, costMicros, reused: true, score: score.safeParse(result).data ?? null };
  }
  let costMicros: number | null = null;
  let result: z.infer<typeof score> | null = null;
  try {
    const response = await fetch(api + '/chat/completions', {
      method: 'POST', body, redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(30000),
      headers: { Authorization: 'Bearer ' + claim.key, 'Content-Type': 'application/json', 'X-OpenRouter-Title': 'ProTech OS' },
    });
    if (response.ok) {
      const raw = await response.json();
      const receipt = z.number().nonnegative().safeParse(raw?.usage?.cost);
      if (receipt.success && Number.isSafeInteger(Math.ceil(receipt.data * 1e6)))
        costMicros = Math.ceil(receipt.data * 1e6);
      const choice = raw?.choices?.[0];
      if (raw?.model === model && choice?.finish_reason === 'stop') {
        const selected = selection.parse(JSON.parse(z.string().max(4096).parse(choice.message?.content)));
        const matched = products.filter((_, i) => selected.base[i] === expected.base[i] &&
          selected.optional[i] === expected.optional[i] && selected.existing[i] === expected.existing[i]).length;
        result = { matched, selected };
      }
    }
  } catch {
    // No raw provider response, payload, credential or exception is persisted.
  }
  const status = result ? 'completed' : 'failed';
  const error = result ? null : 'No valid fictional selection result.';
  await db.execute(sql`update core.openrouter_runs set status=${status},cost_micros=${costMicros},
    result=${result ? JSON.stringify(result) : null}::jsonb,error=${error}
    where id=${claim.id} and task='tests' and environment=${environment()} and status='running'`);
  return { id: claim.id, model, status, costMicros, reused: false, score: result };
}

registerTool({
  name: 'proposals_openrouter_estimate_test', module: 'proposals', access: 'write', strictInput: true,
  permitted: p => p.via !== 'device' && p.isAdmin && p.access.proposals === 'manage' && hasScope(p, 'proposals', 'manage'),
  description: 'Admin with Proposals manage. Free local readiness by default. Only with explicit paid approval, set confirmPaid and a stable requestId to test one or two OpenRouter models on three fixed fictional examples. Compare base, optional and reused quantities in product order. No client data, search, live estimates, price changes or sends.',
  input: {
    requestId: z.string().uuid().optional(),
    confirmPaid: z.literal(true).optional(),
    models: z.array(z.enum(routerModels)).min(1).max(2).refine(m => new Set(m).size === m.length).optional(),
  },
  async handler({ requestId, confirmPaid, models: chosen }, { db }) {
    if (confirmPaid && !requestId) throw badRequest('A stable request ID is required for paid testing.');
    const { key, settings } = await config(db);
    const models = (chosen ?? [settings.assignments.tests.model]).slice().sort();
    const bodies = models.map(payload);
    const reserveMicros = models.length * testReserveMicros;
    const info = { synthetic: true, models, products, examples, expected, reserveMicros };
    if (!confirmPaid || !requestId) {
      const u = await usage(db);
      const remainingMicros = Math.max(0, Math.min(
        settings.monthlyLimitCents * 10000 - u.spentMicros - u.reservedMicros,
        settings.assignments.tests.limitCents * 10000 - u.taskSpentMicros.tests,
      ));
      const status = !key || !settings.enabled ? 'disabled' : remainingMicros < reserveMicros ? 'budget' : 'ready';
      return { ...info, status, remainingMicros, paidRunStarted: false };
    }
    const claims = await db.transaction(async tx => {
      const all: Claim[] = [];
      for (let i = 0; i < models.length; i++) all.push(await reserveSelection(tx, requestId.toLowerCase(), models, i));
      return all;
    });
    const runs = await Promise.all(claims.map((claim, i) => evaluate(db, claim, models[i], bodies[i])));
    return { ...info, paidRunStarted: runs.some(run => !run.reused), runs };
  },
});
