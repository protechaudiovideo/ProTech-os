// Catalog import from Origin's master spreadsheet (ORG-081), ported from protech-origin-calculator
// `scripts/src/import-from-xlsx.ts`. Like the app's script it replaces the whole catalog: sheet
// "All Speakers" becomes origin.speaker_specs and sheet "ProA Amplifiers" origin.amplifier_specs.
// Run it with `npx tsx scripts/origin-import-xlsx.ts <file.xlsx>`; it is not a screen in the app.
import XLSX from 'xlsx';
import { sql } from 'drizzle-orm';
import { originAmplifierSpecs, originSpeakerSpecs } from '@shared/schema';
import type { Db } from '../db';

export function parseWatts(raw: string | undefined | null): number | null {
  if (!raw) return null;
  const s = raw.toString().trim();
  const match = s.match(/^(\d+)/);
  return match ? parseInt(match[1]!) : null;
}

export function parseImpedanceOhms(raw: string | undefined | null): number | null {
  if (!raw) return null;
  const s = raw.toString().trim();
  if (s.includes('70V') || s.includes('100V')) return null;
  const match = s.match(/^(\d+)/);
  return match ? parseInt(match[1]!) : null;
}

function parseBool(val: string | undefined | null): boolean {
  return val?.toString().trim().toLowerCase() === 'yes';
}

export function parseHiZTaps(raw: string | undefined | null): { wattage: number; voltage: string }[] {
  if (!raw) return [];
  const s = raw.toString().trim();
  if (!s || s === '70V:') return [];

  const taps: { wattage: number; voltage: string }[] = [];
  const parts = s.split(';').map((p) => p.trim()).filter(Boolean);

  for (const part of parts) {
    let voltage = '70V';
    let wattStr = part;

    if (part.startsWith('100V:')) {
      voltage = '100V';
      wattStr = part.replace(/^100V:\s*/, '');
    } else if (part.startsWith('70V:')) {
      voltage = '70V';
      wattStr = part.replace(/^70V:\s*/, '');
    }

    if (wattStr.includes('(Sub)') || wattStr.includes('(Sat)')) {
      const subMatch = wattStr.match(/(\d+)W?\s*\(Sub\)/);
      const satMatch = wattStr.match(/(\d+)W?\s*\(Sat\)/);
      if (subMatch) taps.push({ wattage: parseInt(subMatch[1]!), voltage: `${voltage} Sub` });
      if (satMatch) taps.push({ wattage: parseInt(satMatch[1]!), voltage: `${voltage} Sat` });
    } else {
      const watts = wattStr.split(',').map((w) => w.trim()).filter(Boolean);
      for (const w of watts) {
        const m = w.match(/(\d+(?:\.\d+)?)W?/);
        if (m) taps.push({ wattage: parseFloat(m[1]!), voltage });
      }
    }
  }

  return taps;
}

function isBiAmpSpeaker(power: string | undefined): boolean {
  if (!power) return false;
  return power.includes('Sub') && power.includes('Sat');
}

function parseBiAmpPower(raw: string): { subWatts: number; satWatts: number } | null {
  if (!raw) return null;
  const subMatch = raw.match(/(\d+)\s*-?\s*W?\s*\(?Sub\)?/i);
  const satMatch = raw.match(/(\d+)\s*-?\s*W?\s*\(?Sat\)?/i);
  if (subMatch && satMatch) return { subWatts: parseInt(subMatch[1]!), satWatts: parseInt(satMatch[1]!) };
  return null;
}

function parseBiAmpImpedance(raw: string): { subOhms: number; satOhms: number } | null {
  if (!raw) return null;
  const subMatch = raw.match(/(\d+)Ω?\s*\(Sub\)/i);
  const satMatch = raw.match(/(\d+)Ω?\s*\(Sat\)/i);
  if (subMatch && satMatch) return { subOhms: parseInt(subMatch[1]!), satOhms: parseInt(satMatch[1]!) };
  return null;
}

export function parseAmpChannels(raw: string): { lowZ: number; hiZ: number } {
  const result = { lowZ: 0, hiZ: 0 };
  if (!raw) return result;
  const lowMatch = raw.match(/(\d+)\s*x?\s*Lo-?Z/i);
  const hiMatch = raw.match(/(\d+)\s*x?\s*Hi-?Z/i);
  if (lowMatch) result.lowZ = parseInt(lowMatch[1]!);
  if (hiMatch) result.hiZ = parseInt(hiMatch[1]!);
  return result;
}

function parseAmpWattsPerChannel(raw: string | undefined | null): number | null {
  if (!raw || raw === 'N/A') return null;
  const s = raw.toString().trim();
  const match = s.match(/(\d+)\s*W/);
  return match ? parseInt(match[1]!) : null;
}

function parseBtlWatts(raw: string | undefined | null): number | null {
  if (!raw || raw === 'N/A' || raw === '-') return null;
  const s = raw.toString().trim();
  const match = s.match(/(\d+)\s*W/);
  return match ? parseInt(match[1]!) : null;
}

export async function importOriginXlsx(db: Db, data: Buffer, log: (line: string) => void = () => {}) {
  const workbook = XLSX.read(data, { type: 'buffer' });
  const spkSheet = workbook.Sheets['All Speakers'];
  const ampSheet = workbook.Sheets['ProA Amplifiers'];
  if (!spkSheet || !ampSheet) throw new Error('The spreadsheet needs the sheets "All Speakers" and "ProA Amplifiers".');

  return db.transaction(async (tx) => {
    const spkData = XLSX.utils.sheet_to_json(spkSheet) as any[];
    log(`Found ${spkData.length} speakers in spreadsheet`);
    await tx.execute(sql`TRUNCATE TABLE origin.speaker_specs RESTART IDENTITY CASCADE`);

    let speakerCount = 0;
    for (const row of spkData) {
      const name = row['Model Name']?.toString().trim();
      if (!name) continue;

      const powerRaw = row['Power (W)']?.toString().trim() || '';
      const impedanceRaw = row['Impedance']?.toString().trim() || '';
      const biAmp = isBiAmpSpeaker(powerRaw);
      const hasHiZ = parseBool(row['Hi-Z']);
      const isSubwoofer = parseBool(row['Subwoofer']);

      let powerWatts: number | null;
      let impedanceOhms: number | null;
      let notes: string | null = null;

      if (biAmp) {
        const bp = parseBiAmpPower(powerRaw);
        const bi = parseBiAmpImpedance(impedanceRaw);
        powerWatts = bp ? bp.subWatts + bp.satWatts : parseWatts(powerRaw);
        impedanceOhms = bi ? Math.min(bi.subOhms, bi.satOhms) : parseImpedanceOhms(impedanceRaw);
        notes = `Bi-amp Sub/Sat combo. Sub: ${bp?.subWatts ?? '?'}W @ ${bi?.subOhms ?? '?'}Ω, Sat: ${bp?.satWatts ?? '?'}W @ ${bi?.satOhms ?? '?'}Ω`;
      } else {
        powerWatts = parseWatts(powerRaw);
        impedanceOhms = parseImpedanceOhms(impedanceRaw);
        if (impedanceRaw.includes('70V') || impedanceRaw.includes('100V')) impedanceOhms = null;
        if (impedanceRaw.includes('/') && !impedanceRaw.includes('Sub')) {
          const match = impedanceRaw.match(/(\d+)Ω\s*\/\s*(\d+)Ω/);
          if (match) {
            impedanceOhms = Math.min(parseInt(match[1]!), parseInt(match[2]!));
            notes = `Dual impedance: ${impedanceRaw.trim()}`;
          }
        }
      }

      await tx.insert(originSpeakerSpecs).values({
        name,
        manufacturer: 'Origin Acoustics',
        series: row['Series']?.toString().trim() || '',
        category: row['Category']?.toString().trim() || '',
        powerRaw,
        powerWatts,
        impedanceRaw,
        impedanceOhms,
        hasLowZ: parseBool(row['Low-Z']),
        hasHiZ,
        hiZTaps: parseHiZTaps(row['Hi-Z Taps']),
        isSubwoofer,
        sensitivity: row['Sensitivity (dB)']?.toString().trim() || null,
        frequencyResponse: row['Frequency Response']?.toString().trim() || null,
        notes,
      });
      speakerCount++;
    }
    log(`Imported ${speakerCount} speakers`);

    const ampData = XLSX.utils.sheet_to_json(ampSheet) as any[];
    log(`Found ${ampData.length} amplifiers in spreadsheet`);
    await tx.execute(sql`TRUNCATE TABLE origin.amplifier_specs RESTART IDENTITY CASCADE`);

    let ampCount = 0;
    for (const row of ampData) {
      const model = row['Model']?.toString().trim();
      if (!model) continue;

      const channels = parseAmpChannels(row['Channels']?.toString() || '');
      const danteVal = row['Dante']?.toString().trim();
      const isDante = danteVal === 'Yes' || model.endsWith('D');
      const price = row['Price:'] != null ? parseFloat(row['Price:']) : null;
      const danteBaseModel = isDante ? model.replace(/D$/, '') : null;

      await tx.insert(originAmplifierSpecs).values({
        model,
        manufacturer: row['Manufacturer']?.toString().trim() || 'Origin Acoustics',
        series: row['Series']?.toString().trim() || '',
        formFactor: row['Form Factor']?.toString().trim() || null,
        channelsRaw: row['Channels']?.toString().trim() || null,
        lowZChannels: channels.lowZ,
        hiZChannels: channels.hiZ,
        dante: isDante,
        price,
        danteBaseModel,
        outputPower2Ohm: row['Output Power @ 2Ω (per ch)']?.toString().trim() || null,
        outputPower4Ohm: row['Output Power @ 4Ω (per ch)']?.toString().trim() || null,
        outputPower8Ohm: row['Output Power @ 8Ω (per ch)']?.toString().trim() || null,
        outputPowerHiZ: row['Output Power Hi-Z (70V)']?.toString().trim() || row['Output Power Hi-Z (70V/100V)']?.toString().trim() || null,
        wattsPerChannel2Ohm: parseAmpWattsPerChannel(row['Output Power @ 2Ω (per ch)']),
        wattsPerChannel4Ohm: parseAmpWattsPerChannel(row['Output Power @ 4Ω (per ch)']),
        wattsPerChannel8Ohm: parseAmpWattsPerChannel(row['Output Power @ 8Ω (per ch)']),
        wattsPerChannelHiZ: parseAmpWattsPerChannel(row['Output Power Hi-Z (70V)'] || row['Output Power Hi-Z (70V/100V)']),
        btlWatts4Ohm: parseBtlWatts(row['Output Power @ 4Ω (BTL)']),
        btlWatts8Ohm: parseBtlWatts(row['Output Power @ 8Ω (BTL)']),
        btlWattsHiZ70V: parseBtlWatts(row['Output Power Hi-Z (70V - BTL)']),
        btlWattsHiZ100V: parseBtlWatts(row['Output Power Hi-Z (100V - BTL)']),
        totalSystemPower: row['Total System Power (W)'] != null ? parseInt(row['Total System Power (W)']) : null,
        powerConsumption: row['Power Consumption (W)'] != null ? parseInt(row['Power Consumption (W)']) : null,
        outputCircuitry: row['Output Circuitry']?.toString().trim() || null,
        thd: row['THD+N']?.toString().trim() || null,
        snr: row['SNR']?.toString().trim() || null,
        frequencyResponse: row['Frequency Response']?.toString().trim() || null,
        protection: row['Protection']?.toString().trim() || null,
        operatingVoltage: row['Operating Voltage']?.toString().trim() || null,
        operatingTemp: row['Operating Temp']?.toString().trim() || null,
        dimensions: row['Dimensions']?.toString().trim() || null,
        weight: row['Weight']?.toString().trim() || null,
        notes: row['Notes']?.toString().trim() || null,
      });
      log(`  ${model}: $${price ?? 'N/A'}, Dante=${isDante}, Lo-Z ch=${channels.lowZ}, Hi-Z ch=${channels.hiZ}`);
      ampCount++;
    }
    log(`Imported ${ampCount} amplifiers`);
    return { speakers: speakerCount, amplifiers: ampCount };
  });
}
