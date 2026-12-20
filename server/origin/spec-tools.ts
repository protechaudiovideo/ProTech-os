import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { auditLog, originSpeakerSpecs as speakers, originAmplifierSpecs as amps, type OriginSpeakerSpec, type OriginAmplifierSpec } from '@shared/schema';
import type { Principal } from '../access/permissions';
import { audit } from '../core/audit';
import type { Db } from '../db';
import { sha256 } from '../lib/crypto';
import { badRequest, conflict, notFound } from '../lib/http';
import { registerTool, type ToolContext } from '../platform/mcp';
import { createSpeakerSpec, createAmplifierSpec, updateSpeakerSpec, updateAmplifierSpec } from './specs';

const id = z.string().regex(/^[1-9]\d{0,9}$/).refine(v => Number(v) <= 2147483647);
const label = z.string().trim().min(1).max(200);
const text = z.string().trim().max(500).nullish();
const watts = z.number().int().positive().max(100000).nullish();
const channels = z.number().int().min(0).max(128);
const common = { manufacturer: label.optional(), series: z.string().trim().max(200).optional(), notes: z.string().trim().max(3000).nullish() };
const speaker = z.strictObject({
  ...common, name: label, category: z.string().trim().max(200).optional(), powerRaw: text, powerWatts: watts,
  impedanceRaw: text, impedanceOhms: z.number().min(1).max(128).nullish(),
  hasLowZ: z.boolean().optional(), hasHiZ: z.boolean().optional(), isSubwoofer: z.boolean().optional(),
  hiZTaps: z.array(z.strictObject({
    wattage: z.number().positive().max(10000),
    voltage: z.enum(['70V', '100V', '70V Sub', '100V Sub', '70V Sat', '100V Sat']),
  })).max(100).optional(), sensitivity: text, frequencyResponse: text,
});
const amplifier = z.strictObject({
  ...common, model: label, formFactor: text, channelsRaw: text, lowZChannels: channels.min(1), hiZChannels: channels.optional(),
  dante: z.boolean().optional(), danteBaseModel: text, price: z.number().positive().max(1000000),
  outputPower2Ohm: text, outputPower4Ohm: text, outputPower8Ohm: text, outputPowerHiZ: text,
  wattsPerChannel2Ohm: watts, wattsPerChannel4Ohm: watts, wattsPerChannel8Ohm: watts, wattsPerChannelHiZ: watts,
  btlWatts4Ohm: watts, btlWatts8Ohm: watts, btlWattsHiZ70V: watts, btlWattsHiZ100V: watts,
});

type Spec = OriginSpeakerSpec | OriginAmplifierSpec;
type Kind = 'speaker' | 'amplifier';
type Changes = Partial<z.infer<typeof speaker>> | Partial<z.infer<typeof amplifier>>;

function validate(kind: Kind, values: Changes) {
  if (kind === 'speaker') {
    const s = values as Partial<OriginSpeakerSpec>;
    if (s.hasLowZ === false && !s.hasHiZ) throw badRequest('Enable at least one impedance mode.');
    if (s.hasLowZ !== false && (!s.powerWatts || !s.impedanceOhms)) throw badRequest('Low-Z requires watts and impedance.');
    if (!!s.hasHiZ !== !!s.hiZTaps?.length) throw badRequest('Supply taps only for Hi-Z speakers. Hi-Z requires at least one tap.');
  } else {
    const a = values as Partial<OriginAmplifierSpec>;
    if (!a.lowZChannels || !(a.wattsPerChannel4Ohm || a.wattsPerChannel8Ohm)) throw badRequest('Specify channels and 4 or 8 ohm power.');
    if (a.hiZChannels && (a.hiZChannels > a.lowZChannels || !(a.wattsPerChannelHiZ || a.btlWattsHiZ70V)))
      throw badRequest('Check Hi-Z channel count and power.');
  }
}

async function getSpec(db: Db, kind: Kind, id: number, lock = false) {
  const query = kind === 'speaker'
    ? db.select().from(speakers).where(eq(speakers.id, id))
    : db.select().from(amps).where(eq(amps.id, id));
  const [row] = await (lock ? query.for('update') : query);
  if (!row) throw notFound('Spec not found.');
  return row;
}

function detail(row: Spec) {
  const { id, createdAt, updatedAt, ...fields } = row;
  return { id: String(id), fields, updatedAt, version: sha256(JSON.stringify(row)) };
}

const manager = { module: 'origin', access: 'write', strictInput: true, permitted: (p: Principal) => p.access.origin === 'manage' } as const;
const requestId = z.string().uuid();
const expectedVersion = z.string().regex(/^[a-f0-9]{64}$/);
type Operation = { requestId: string } | { id: string; expectedVersion: string };

async function saveSpec(kind: Kind, args: Operation, changes: Changes, { db, principal, req }: ToolContext) {
  if (!Object.keys(changes).length) throw badRequest('Supply at least one change.');
  return db.transaction(async tx => {
    const entity = kind + '_spec';
    const requestKey = 'requestId' in args ? sha256(principal.userId + ':' + args.requestId.toLowerCase()) : null;
    const fingerprint = sha256(JSON.stringify([kind, changes]));
    let before: Spec | undefined;
    if (requestKey) {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${'origin-spec:' + requestKey}))`);
      const [prior] = await tx.select({ entityId: auditLog.entityId, after: auditLog.after }).from(auditLog)
        .where(and(eq(auditLog.actorUserId, principal.userId), eq(auditLog.module, 'origin'), eq(auditLog.entity, entity),
          sql`${auditLog.after}->>'requestKey' = ${requestKey}`)).limit(1);
      if (prior) {
        if ((prior.after as { fingerprint: string }).fingerprint !== fingerprint) throw conflict('Request ID already used with different inputs.');
        return { ...detail(await getSpec(tx, kind, Number(prior.entityId))), replayed: true };
      }
    } else if ('id' in args) {
      before = await getSpec(tx, kind, Number(args.id), true);
      if (detail(before).version !== args.expectedVersion) throw conflict('Spec changed. Read origin_spec again.');
    }
    validate(kind, { ...before, ...changes } as Changes);
    let row: Spec;
    try {
      if (kind === 'speaker') {
        const values = changes as Partial<OriginSpeakerSpec>;
        row = before ? await updateSpeakerSpec(tx, before.id, values) : await createSpeakerSpec(tx, values);
      } else {
        const values = changes as Partial<OriginAmplifierSpec>;
        row = before ? await updateAmplifierSpec(tx, before.id, values) : await createAmplifierSpec(tx, values);
      }
    } catch (error) {
      if ((error as { cause?: { code?: string } }).cause?.code === '23505') throw conflict('This model already exists.');
      throw error;
    }
    const result = detail(row);
    await audit(tx, req, { module: 'origin', action: entity + (before ? '.updated' : '.created'), entity, entityId: result.id,
      before: before && { version: detail(before).version },
      after: { version: result.version, fields: Object.keys(changes), requestKey, fingerprint } });
    return { ...result, replayed: false };
  });
}

registerTool({
  name: 'origin_spec', module: 'origin', access: 'read', strictInput: true,
  description: 'Read one full speaker or amplifier spec and its edit version by string ID from origin_catalog.',
  input: { kind: z.enum(['speaker', 'amplifier']), id },
  async handler({ kind, id }, { db }) { return detail(await getSpec(db, kind, Number(id))); },
});
registerTool({
  ...manager, name: 'origin_create_speaker',
  description: 'Origin managers can add one speaker. Low-Z defaults on and requires watts and impedance. Hi-Z requires taps. Reuse requestId on retries.',
  input: { requestId, spec: speaker },
  handler: (args, ctx) => saveSpec('speaker', args, args.spec, ctx),
});
registerTool({
  ...manager, name: 'origin_create_amplifier',
  description: 'Origin managers can add one amplifier with price in dollars, channel counts and 4 or 8 ohm watts. Changes affect calculator results immediately. Reuse requestId on retries.',
  input: { requestId, spec: amplifier },
  handler: (args, ctx) => saveSpec('amplifier', args, args.spec, ctx),
});
registerTool({
  ...manager, name: 'origin_update_speaker',
  description: 'Origin managers can edit selected speaker specs with the version from origin_spec. Supplied taps replace all taps. Changes affect calculations immediately.',
  input: { id, expectedVersion, changes: speaker.partial() },
  handler: (args, ctx) => saveSpec('speaker', args, args.changes, ctx),
});
registerTool({
  ...manager, name: 'origin_update_amplifier',
  description: 'Origin managers can edit selected amplifier specs including price in dollars with the version from origin_spec. Changes affect calculations immediately.',
  input: { id, expectedVersion, changes: amplifier.partial() },
  handler: (args, ctx) => saveSpec('amplifier', args, args.changes, ctx),
});
