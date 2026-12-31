// Origin catalog: the speaker and ProA amplifier lists, the start-up seed and datasheet matching.
// Ported from protech-origin-calculator `api/lib/seedData.ts`, `api/lib/speakers.ts`,
// `api/lib/amplifiers.ts` and `api/lib/datasheetMapping.ts`.
import { and, asc, eq, sql } from 'drizzle-orm';
import { files, originAmplifierSpecs, originSpeakerSpecs } from '@shared/schema';
import type { Db } from '../db';
import { HttpError } from '../lib/http';
import { toAmplifierData, toSpeakerData, type Catalog } from './engine';
import speakerSeed from './data/speakers_seed.json';
import ampSeed from './data/amps_seed.json';

type Conn = Pick<Db, 'select' | 'insert' | 'execute'>;

/**
 * ORG-053: seed the catalog on an empty database, as the app did at start-up. Speakers and amplifiers
 * are checked separately (audit A-ORG-20: the app only looked at the speaker count). An advisory lock
 * keeps two cold starts from seeding twice. Rows go in in seed order, so ids match the app's.
 */
export async function ensureOriginCatalog(db: Db): Promise<{ speakers: number; amplifiers: number }> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('origin_catalog_seed'))`);
    const [{ n: speakerCount }] = (await tx.select({ n: sql<number>`count(*)::int` }).from(originSpeakerSpecs)) as [{ n: number }];
    const [{ n: ampCount }] = (await tx.select({ n: sql<number>`count(*)::int` }).from(originAmplifierSpecs)) as [{ n: number }];
    let speakers = 0;
    let amplifiers = 0;
    // These are default reference rows, not changes made by staff.
    if (!speakerCount || !ampCount) await tx.execute(sql`set local protech.seeding_origin = 'on'`);
    if (speakerCount === 0) {
      for (const s of speakerSeed as Array<Record<string, any>>) {
        await tx.insert(originSpeakerSpecs).values({
          name: s.name, category: s.category, powerWatts: s.power_watts, impedanceOhms: s.impedance_ohms, hasLowZ: s.has_low_z, hasHiZ: s.has_hi_z,
          hiZTaps: s.hi_z_taps ?? null, isSubwoofer: s.is_subwoofer, sensitivity: s.sensitivity, frequencyResponse: s.frequency_response, notes: s.notes,
          manufacturer: s.manufacturer, series: s.series, powerRaw: s.power_raw, impedanceRaw: s.impedance_raw, speakerType: s.speaker_type, woofer: s.woofer,
          tweeter: s.tweeter, mounting: s.mounting, outdoor: s.outdoor, cutout: s.cutout, mountingDepth: s.mounting_depth, dimensions: s.dimensions,
        });
        speakers++;
      }
    }
    if (ampCount === 0) {
      for (const a of ampSeed as Array<Record<string, any>>) {
        await tx.insert(originAmplifierSpecs).values({
          model: a.model, manufacturer: a.manufacturer, series: a.series, formFactor: a.form_factor, channelsRaw: a.channels_raw, lowZChannels: a.low_z_channels,
          hiZChannels: a.hi_z_channels, dante: a.dante, outputPower2Ohm: a.output_power_2ohm, outputPower4Ohm: a.output_power_4ohm, outputPower8Ohm: a.output_power_8ohm,
          outputPowerHiZ: a.output_power_hiz, wattsPerChannel2Ohm: a.watts_per_channel_2ohm, wattsPerChannel4Ohm: a.watts_per_channel_4ohm,
          wattsPerChannel8Ohm: a.watts_per_channel_8ohm, wattsPerChannelHiZ: a.watts_per_channel_hiz, totalSystemPower: a.total_system_power,
          powerConsumption: a.power_consumption, outputCircuitry: a.output_circuitry, thd: a.thd, snr: a.snr, frequencyResponse: a.frequency_response,
          protection: a.protection, operatingVoltage: a.operating_voltage, operatingTemp: a.operating_temp, dimensions: a.dimensions, weight: a.weight, notes: a.notes,
          price: a.price, danteBaseModel: a.dante_base_model, btlWatts4Ohm: a.btl_watts_4ohm, btlWatts8Ohm: a.btl_watts_8ohm, btlWattsHiZ70V: a.btl_watts_hiz_70v,
          btlWattsHiZ100V: a.btl_watts_hiz_100v,
        });
        amplifiers++;
      }
    }
    if (speakers || amplifiers) console.log(`Origin catalog seeded: ${speakers} speakers, ${amplifiers} amplifiers.`);
    return { speakers, amplifiers };
  });
}

/**
 * The whole catalog for one request (audit A-ORG-15: one read instead of a query per speaker group).
 * There is no in-memory cache any more (audit A-ORG-14: catalog edits showed up only after 10 s, per
 * server instance), so prices and specs edited on the Database page are used at once.
 */
export async function loadCatalog(db: Conn): Promise<Catalog> {
  const [ampRows, speakerRows] = await Promise.all([
    db.select().from(originAmplifierSpecs).orderBy(sql`${originAmplifierSpecs.model} collate "C"`),
    db.select().from(originSpeakerSpecs).orderBy(sql`${originSpeakerSpecs.name} collate "C"`),
  ]);
  return {
    amps: ampRows.map(toAmplifierData),
    speakers: new Map(speakerRows.map((s) => [String(s.id), toSpeakerData(s)])),
  };
}

// ---- datasheets (ORG-046) --------------------------------------------------------------------
// The app read the PDFs from its `attached_assets` folder. ProTech OS keeps them in private file
// storage as `files` rows (module "origin", entity "datasheet"), named as they were on Replit.

export const DATASHEET_ENTITY = 'datasheet';

interface DatasheetEntry {
  filename: string;
  keywords: string[];
}

export function datasheetEntries(filenames: string[]): DatasheetEntry[] {
  return filenames.filter((f) => f.endsWith('.pdf') && !f.startsWith('0_')).map((filename) => {
    const base = filename.replace(/_\d+\.pdf$/, '');
    const keywords = base
      .replace(/[_-]/g, ' ')
      .replace(/\(.*?\)/g, '')
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .filter((w) => w.length > 1);
    return { filename, keywords };
  });
}

/** Name tokens score 2, series tokens 1; the best file with a score of 2 or more wins. */
export function findDatasheetForSpeaker(speakerName: string, series: string, datasheets: DatasheetEntry[]): string | null {
  if (datasheets.length === 0) return null;

  const nameLower = speakerName.toLowerCase().replace(/[_-]/g, ' ');
  const seriesLower = (series || '').toLowerCase().replace(/[_-]/g, ' ');

  const nameTokens = nameLower.split(/[\s-]+/).filter((t) => t.length > 1);

  let bestMatch: DatasheetEntry | null = null;
  let bestScore = 0;

  for (const entry of datasheets) {
    let score = 0;

    for (const token of nameTokens) {
      for (const kw of entry.keywords) {
        if (kw.includes(token) || token.includes(kw)) {
          score += 2;
          break;
        }
      }
    }

    if (seriesLower) {
      const seriesTokens = seriesLower.split(/\s+/).filter((t) => t.length > 2);
      for (const st of seriesTokens) {
        if (entry.keywords.some((kw) => kw.includes(st) || st.includes(kw))) {
          score += 1;
        }
      }
    }

    if (score > bestScore) {
      bestScore = score;
      bestMatch = entry;
    }
  }

  if (bestMatch && bestScore >= 2) {
    return bestMatch.filename;
  }

  return null;
}

export async function datasheetFiles(db: Conn) {
  return db.select().from(files).where(and(eq(files.module, 'origin'), eq(files.entity, DATASHEET_ENTITY)));
}

export async function speakerDetails(db: Conn, id: number) {
  const [spec] = await db.select().from(originSpeakerSpecs).where(eq(originSpeakerSpecs.id, id)).limit(1);
  if (!spec) throw new HttpError(404, 'Speaker not found');
  const datasheetFile = findDatasheetForSpeaker(spec.name, spec.series, datasheetEntries((await datasheetFiles(db)).map((f) => f.filename)));
  const datasheetUrl = datasheetFile ? `/api/origin/speakers/datasheet/${encodeURIComponent(datasheetFile)}` : null;
  return {
    id: String(spec.id), name: spec.name, manufacturer: spec.manufacturer, series: spec.series, category: spec.category,
    powerWatts: spec.powerWatts, powerRaw: spec.powerRaw, impedanceOhms: spec.impedanceOhms, impedanceRaw: spec.impedanceRaw,
    hasLowZ: spec.hasLowZ, hasHiZ: spec.hasHiZ, hiZTaps: spec.hiZTaps, isSubwoofer: spec.isSubwoofer, sensitivity: spec.sensitivity,
    frequencyResponse: spec.frequencyResponse, speakerType: spec.speakerType, woofer: spec.woofer, tweeter: spec.tweeter, mounting: spec.mounting,
    outdoor: spec.outdoor, cutout: spec.cutout, mountingDepth: spec.mountingDepth, dimensions: spec.dimensions, notes: spec.notes, datasheetUrl,
  };
}
