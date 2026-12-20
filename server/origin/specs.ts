import { eq } from 'drizzle-orm';
import { originSpeakerSpecs, originAmplifierSpecs } from '@shared/schema';
import type { Db } from '../db';
import { HttpError } from '../lib/http';

const fail = (status: number, message: string) => new HttpError(status, message);

const SPEAKER_FIELDS = ['name', 'manufacturer', 'series', 'category', 'powerRaw', 'powerWatts', 'impedanceRaw', 'impedanceOhms', 'hasLowZ', 'hasHiZ', 'hiZTaps', 'isSubwoofer', 'sensitivity', 'frequencyResponse', 'notes'] as const;
const AMP_FIELDS = [
  'model', 'manufacturer', 'series', 'formFactor', 'channelsRaw',
  'lowZChannels', 'hiZChannels', 'dante', 'price', 'danteBaseModel',
  'outputPower2Ohm', 'outputPower4Ohm', 'outputPower8Ohm', 'outputPowerHiZ',
  'wattsPerChannel2Ohm', 'wattsPerChannel4Ohm', 'wattsPerChannel8Ohm', 'wattsPerChannelHiZ',
  'btlWatts4Ohm', 'btlWatts8Ohm', 'btlWattsHiZ70V', 'btlWattsHiZ100V', 'notes',
] as const;

export async function createSpeakerSpec(db: Db, input: Partial<typeof originSpeakerSpecs.$inferInsert>) {
  const { name, manufacturer, series, category, powerRaw, powerWatts, impedanceRaw, impedanceOhms, hasLowZ, hasHiZ, hiZTaps, isSubwoofer, sensitivity, frequencyResponse, notes } = input;
  if (!name || typeof name !== 'string' || name.trim().length === 0) throw fail(400, 'Name is required');
  const [inserted] = await db.insert(originSpeakerSpecs).values({
    name: name.trim(),
    manufacturer: manufacturer || 'Origin Acoustics',
    series: series || '',
    category: category || '',
    powerRaw: powerRaw || null,
    powerWatts: powerWatts ?? null,
    impedanceRaw: impedanceRaw || null,
    impedanceOhms: impedanceOhms ?? null,
    hasLowZ: hasLowZ ?? true,
    hasHiZ: hasHiZ ?? false,
    hiZTaps: hiZTaps || [],
    isSubwoofer: isSubwoofer ?? false,
    sensitivity: sensitivity || null,
    frequencyResponse: frequencyResponse || null,
    notes: notes || null,
  }).returning();
  return inserted!;
}

export async function updateSpeakerSpec(db: Db, id: number, input: Partial<typeof originSpeakerSpecs.$inferInsert>) {
  const updates: Record<string, unknown> = { updatedAt: new Date() };
  for (const f of SPEAKER_FIELDS) if (input[f] !== undefined) updates[f] = input[f];
  const [updated] = await db.update(originSpeakerSpecs).set(updates).where(eq(originSpeakerSpecs.id, id)).returning();
  if (!updated) throw fail(404, 'Speaker spec not found');
  return updated;
}

export async function createAmplifierSpec(db: Db, input: Partial<typeof originAmplifierSpecs.$inferInsert>) {
  const b = input;
  if (!b.model || typeof b.model !== 'string' || b.model.trim().length === 0) throw fail(400, 'Model is required');
  const [inserted] = await db.insert(originAmplifierSpecs).values({
    model: b.model.trim(),
    manufacturer: b.manufacturer || 'Origin Acoustics',
    series: b.series || '',
    formFactor: b.formFactor || null,
    channelsRaw: b.channelsRaw || null,
    lowZChannels: b.lowZChannels ?? 0,
    hiZChannels: b.hiZChannels ?? 0,
    dante: b.dante ?? false,
    price: b.price ?? null,
    danteBaseModel: b.danteBaseModel || null,
    outputPower2Ohm: b.outputPower2Ohm || null,
    outputPower4Ohm: b.outputPower4Ohm || null,
    outputPower8Ohm: b.outputPower8Ohm || null,
    outputPowerHiZ: b.outputPowerHiZ || null,
    wattsPerChannel2Ohm: b.wattsPerChannel2Ohm ?? null,
    wattsPerChannel4Ohm: b.wattsPerChannel4Ohm ?? null,
    wattsPerChannel8Ohm: b.wattsPerChannel8Ohm ?? null,
    wattsPerChannelHiZ: b.wattsPerChannelHiZ ?? null,
    btlWatts4Ohm: b.btlWatts4Ohm ?? null,
    btlWatts8Ohm: b.btlWatts8Ohm ?? null,
    btlWattsHiZ70V: b.btlWattsHiZ70V ?? null,
    btlWattsHiZ100V: b.btlWattsHiZ100V ?? null,
    notes: b.notes || null,
  }).onConflictDoNothing().returning();
  if (!inserted) throw fail(409, 'An amplifier with this model already exists');
  return inserted!;
}

export async function updateAmplifierSpec(db: Db, id: number, input: Partial<typeof originAmplifierSpecs.$inferInsert>) {
  const updates: Record<string, unknown> = { updatedAt: new Date() };
  for (const f of AMP_FIELDS) if (input[f] !== undefined) updates[f] = input[f];
  const [updated] = await db.update(originAmplifierSpecs).set(updates).where(eq(originAmplifierSpecs.id, id)).returning();
  if (!updated) throw fail(404, 'Amplifier spec not found');
  return updated;
}
