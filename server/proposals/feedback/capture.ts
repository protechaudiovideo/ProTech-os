import type { DraftPlan } from '@shared/schema/consultations';
import { isLineIncluded } from '@shared/proposals/calc';
import type { Quote, QuoteLine } from '@shared/proposals/schemas';
import { sha256Hex } from '../ids';
import type { WriteEnv } from '../services/env';
import { PROTECH_TENANT } from '../services/tenants';

type Family = keyof typeof families;
const families = {
  wireless: /\b(?:access points?|aps?|wi[ -]?fi|waps?)\b/i,
  cameras: /\b(?:cameras?|surveillance|turrets?|nvr)\b/i,
  network: /\b(?:network\w*|routers?|gateways?|switch(?:es)?|poe)\b/i,
  rack: /\b(?:racks?|lacing|wattbox|rackmount|vented panels?)\b/i,
  alarm: /\b(?:alarm\w*|proseries|security|intrusion|doorbells?|sensors?|contacts?)\b/i,
  wiring: /\b(?:wiring|cabl\w*|pre[ -]?wir\w*|cat ?[56]a?|keystone\w*|drops?)\b/i,
  video: /\b(?:tv[s]?|display\w*|projectors?|televisions?|video|wall mount)\b/i,
  audio: /\b(?:speakers?|music|audio|soundbars?|amplifiers?|subwoofers?)\b/i,
  control: /\b(?:lighting|dimmers?|shades?|automation|control ?4|controllers?)\b/i,
  programming: /\b(?:programming|configuration|setup|commissioning)\b/i,
};
export const relevant = (family: Family | 'other', transcript: string) =>
  family !== 'other' && families[family].test(transcript);

function classify(name: string, category: string): Family | 'other' {
  return (Object.keys(families) as Family[]).find((k) => families[k].test(name + ' ' + category)) ?? 'other';
}

export function selection(lines: QuoteLine[]) {
  return lines
    .filter((l) => isLineIncluded(l) && l.kind !== 'allowance' && (!l.ruleKey || l.ruleKey === 'unifi_markup'))
    .map((l) => {
      const family = classify(l.name, l.category);
      const labor = l.kind === 'labor';
      return {
        id: l.id,
        productId: l.productId,
        family,
        labor,
        sku: labor ? '' : l.sku.trim().toUpperCase(),
        room: l.location.trim(),
        quantity: labor ? 1 : l.quantity,
        hours: labor ? l.quantity : l.laborHours,
      };
    })
    .sort((a, b) => a.id.localeCompare(b.id));
}

type Line = ReturnType<typeof selection>[number];
type Kind = 'swap' | 'add' | 'remove' | 'quantity' | 'labor' | 'room';
export interface Correction {
  key: string;
  kind: Kind;
  family: Family | 'other';
  summary: string;
  before?: Line;
  after?: Line;
}

function label(l: Line) {
  return l.labor ? (l.family === 'other' ? 'standalone labor' : l.family + ' labor') : l.sku || 'unidentified item';
}

// A change is a reason to check a familiar use case, never authority to set a
// price, infer a count or copy a customer's room or allowance to another job.
export function diff(before: Line[], after: Line[]) {
  const changes: Correction[] = [];
  const add = (kind: Kind, a: Line | undefined, b: Line | undefined, summary: string) => {
    const family = (b ?? a)!.family;
    const key = sha256Hex(JSON.stringify([family, kind, summary, a?.productId, b?.productId]));
    changes.push({ key, kind, family, summary, before: a, after: b });
  };
  const next = new Map(after.map((l) => [l.id, l]));
  const prev = new Set(before.map((l) => l.id));
  const removed = before.filter((l) => !next.has(l.id));
  const added = after.filter((l) => !prev.has(l.id));
  for (const a of before) {
    let b = next.get(a.id);
    // Some editors replace a row by removing and adding. Only pair unambiguous
    // substitutions in the same application and room.
    if (!b && a.family !== 'other' && !a.labor) {
      const same = (l: Line) => !l.labor && l.family === a.family && a.room.toLowerCase() === l.room.toLowerCase();
      const candidates = added.filter(same);
      if (candidates.length === 1 && removed.filter(same).length === 1) b = candidates[0];
    }
    if (!b) {
      add(a.labor ? 'labor' : 'remove', a, undefined, 'Removed ' + label(a));
      continue;
    }
    next.delete(b.id);
    if (a.sku !== b.sku || a.productId !== b.productId || a.labor !== b.labor) {
      add('swap', a, b, 'Replaced ' + label(a) + ' with ' + label(b));
      continue;
    }
    if (a.room.toLowerCase() !== b.room.toLowerCase())
      add('room', a, b, 'Reassigned ' + label(a) + ' to a different location');
    if (a.quantity !== b.quantity)
      add('quantity', a, b, (b.quantity > a.quantity ? 'Increased' : 'Reduced') + ' quantity of ' + label(a));
    if (a.hours !== b.hours)
      add('labor', a, b, (b.hours > a.hours ? 'Increased' : 'Reduced') + ' hours for ' + label(a));
  }
  for (const b of next.values()) add(b.labor ? 'labor' : 'add', undefined, b, 'Added ' + label(b));
  return changes;
}

export async function startTracking(env: WriteEnv, quote: Quote) {
  if (env.tenantId !== PROTECH_TENANT) return;
  const db = env.ctx.db;
  if (
    quote.sourceTranscriptId ||
    (env.principal.userId === 'system' && env.principal.displayName === 'Consultation drafter')
  ) {
    if (quote.lines.length)
      await db
        .prepare(
          `
      insert into proposals.estimating_baselines (quote_id,origin_id,lines,revision)
      values (?,?,?::jsonb,?)
      on conflict (quote_id) do update set lines=excluded.lines, origin_id=excluded.origin_id,
        corrections='[]'::jsonb, revision=excluded.revision`,
        )
        .run(quote.id, quote.id, JSON.stringify(selection(quote.lines)), env.newRevision);
  } else if (quote.parentQuoteId) {
    await db
      .prepare(
        `
      insert into proposals.estimating_baselines (quote_id,origin_id,lines,corrections,revision)
      select ?,origin_id,lines,corrections,? from proposals.estimating_baselines b
      join proposals.quotes q on q.id=b.quote_id where b.quote_id=? and q.tenant_id=? and q.opportunity_id=?`,
      )
      .run(quote.id, env.newRevision, quote.parentQuoteId, env.tenantId, quote.opportunityId);
  }
}

// An older materialized draft has no tracking snapshot. Reconstruct its
// equipment and labor only when both the completed run and saved consultation
// identify this exact quote. Never infer the source from customer or recency.
async function recoverNative(env: WriteEnv, quote: Quote, before: Line[]) {
  const db = env.ctx.db;
  const row = await db
    .prepare(
      `
    select c.draft->'lines' as items, c.draft->'labor' as labor
    from proposals.consultations c join proposals.consultation_runs r on r.consultation_id=c.id
       and r.quote_id=c.quote_id and r.id::text=c.draft->>'runId'
    where c.quote_id=? and c.draft->>'materializedQuoteId'=c.quote_id
      and r.kind='draft' and r.status in ('ok','needs_person')`,
    )
    .get<{ items: DraftPlan['lines']; labor: DraftPlan['labor'] }>(quote.id);
  if (!row || !Array.isArray(row.items) || !Array.isArray(row.labor)) return;
  const remaining = new Set(before);
  const lines: Line[] = [];
  const match = (
    name: string,
    category: string,
    room: string,
    sku: string,
    productId: string | null,
    labor: boolean,
    quantity: number,
    hours: number,
  ) => {
    if (
      typeof name !== 'string' ||
      typeof room !== 'string' ||
      typeof sku !== 'string' ||
      !Number.isFinite(quantity) ||
      !Number.isFinite(hours)
    )
      return;
    const family = classify(name, category);
    const matches = Array.from(remaining).filter(
      (x) =>
        x.labor === labor &&
        x.sku === sku.trim().toUpperCase() &&
        x.productId === productId &&
        (!labor || x.family === family),
    );
    const found = matches.find((l) => l.room === room.trim()) ?? (matches.length === 1 ? matches[0] : undefined);
    if (found) remaining.delete(found);
    lines.push({
      id: found?.id ?? 'original:' + lines.length,
      productId,
      sku: sku.trim().toUpperCase(),
      family,
      labor,
      quantity,
      hours,
      room: room.trim(),
    });
  };
  for (const l of row.items)
    if (l)
      match(
        l.name,
        l.category,
        l.room,
        l.sku,
        l.source === 'pricelist' ? l.productId : null,
        false,
        l.quantity,
        l.laborHoursPerUnit,
      );
  for (const l of row.labor) if (l) match(l.description, 'Labor', l.room, '', null, true, 1, l.hours);
  if (!lines.length) return;
  await db
    .prepare(
      `insert into proposals.estimating_baselines (quote_id,origin_id,lines,revision)
    values (?,?,?::jsonb,?)`,
    )
    .run(quote.id, quote.id, JSON.stringify(lines), env.newRevision);
  return { lines, corrections: [] as Correction[] };
}

/** Runs in the existing proposal transaction after validation and repricing.
 * Keep the full signed-in edit trail, but learn only the surviving net changes. */
export async function trackSave(env: WriteEnv, quote: Quote, next: Quote, agentEdit: boolean) {
  if (env.tenantId !== PROTECH_TENANT) return;
  if (env.principal.userId === 'system' && env.principal.displayName === 'Consultation drafter') {
    await startTracking(env, next);
    return;
  }
  const before = selection(quote.lines),
    after = selection(next.lines);
  if (JSON.stringify(before) === JSON.stringify(after)) return;
  const db = env.ctx.db;
  let state = await db
    .prepare('select lines, corrections from proposals.estimating_baselines where quote_id=?')
    .get<{ lines: Line[]; corrections: Correction[] }>(quote.id);
  const human = env.principal.via === 'session' && env.principal.userId !== 'system' && !agentEdit;
  if (!state && human) state = await recoverNative(env, quote, before);
  if (!state) return;
  const changes = diff(before, after);
  if (!changes.length) return;

  if (human)
    await db
      .prepare(
        `
    insert into proposals.estimating_edits (quote_id,revision,actor_id,changes) values (?,?,?,?::jsonb)`,
      )
      .run(quote.id, env.newRevision, env.principal.userId, JSON.stringify(changes));

  const identity = (c: Correction) => JSON.stringify([c.key, c.before?.id, c.after?.id]);
  const retained = new Set(state.corrections.map(identity));
  const previousAdds = new Set(state.corrections.filter((c) => c.kind === 'add').map((c) => c.after?.id));
  const previousRemovals = new Set(state.corrections.filter((c) => c.kind === 'remove').map((c) => c.before?.id));
  const edited = new Set(changes.map((c) => [c.kind, c.after?.id ?? c.before?.id].join(':')));
  const net = diff(state.lines, after).filter((c) => {
    if (edited.has([c.kind, c.after?.id ?? c.before?.id].join(':'))) return human;
    // Autosave may split a swap into two requests. Both halves must
    // have been made by a human, and neither may be an unrelated move.
    if (human && c.kind === 'swap' && c.before && c.after) {
      if (edited.has('add:' + c.after.id) && previousRemovals.has(c.before.id)) return true;
      if (edited.has('remove:' + c.before.id) && previousAdds.has(c.after.id)) return true;
    }
    if (human && c.kind === 'add' && c.after && edited.has('swap:' + c.after.id) && previousAdds.has(c.after.id))
      return true;
    return retained.has(identity(c));
  });
  await db
    .prepare('update proposals.estimating_baselines set corrections=?::jsonb, revision=? where quote_id=?')
    .run(JSON.stringify(net), env.newRevision, quote.id);
}
