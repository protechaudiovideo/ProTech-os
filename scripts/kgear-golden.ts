// Same-data comparison for the KGEAR Calculator (plan §7): runs a KGEAR matching engine on a fixed set of
// cases and writes the answers as JSON. Run it once against the Replit app's own engine to make the golden
// file the tests compare ProTech OS against:
//   npx tsx scripts/kgear-golden.ts /path/to/protech-kgear-calculator/artifacts/api-server/src/lib/kgear-engine.ts tests/server/fixtures/kgear-golden.json
// With no arguments it runs ProTech OS's copy (server/kgear/engine.ts) and prints the JSON.
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type * as Engine from '../server/kgear/engine';

type ZoneInput = Engine.ProjectZoneInput;

/** The fixed cases: every amp × speaker × application type, a spread of speaker counts, and projects. */
export function kgearCases(engine: typeof Engine) {
  const appTypes = engine.applicationTypeOrder;
  const counts = [1, 2, 5, 8, 17, 64];

  const projects: { label: string; zones: ZoneInput[] }[] = [
    { label: 'one zone, 6 × GH8, bar', zones: [{ name: 'Bar', appType: 'bar-restaurant', speakers: [{ speakerId: 'gh8', count: 6 }] }] },
    {
      label: 'restaurant: ceiling, columns and subs in three zones',
      zones: [
        { name: 'Dining', appType: 'background-music', speakers: [{ speakerId: 'gc6', count: 12 }, { speakerId: 'gs12', count: 2 }] },
        { name: 'Bar', appType: 'bar-restaurant', speakers: [{ speakerId: 'gf82', count: 4 }, { speakerId: 'gs18', count: 1 }] },
        { name: 'Patio', appType: 'outdoor', speakers: [{ speakerId: 'gh12', count: 4 }] },
      ],
    },
    {
      label: 'same speaker in two zones shares amp units',
      zones: [
        { name: 'Room A', appType: 'speech', speakers: [{ speakerId: 'gc3', count: 5 }] },
        { name: 'Room B', appType: 'speech', speakers: [{ speakerId: 'gc3', count: 5 }] },
      ],
    },
    { label: 'channels spill across several units', zones: [{ name: 'Club', appType: 'dj-dance', speakers: [{ speakerId: 'gh12', count: 14 }, { speakerId: 'gs218', count: 6 }] }] },
    {
      label: '70V speakers and an unknown model are warned, the rest matched',
      zones: [
        { name: 'Lobby', appType: 'speech', speakers: [{ speakerId: 'gc6t', count: 8 }, { speakerId: 'gc8t', count: 2 }, { speakerId: 'gc8', count: 4 }] },
        { name: 'Office', appType: 'background-music', speakers: [{ speakerId: 'nope-123', count: 3 }] },
      ],
    },
    { label: 'only warnings: empty result', zones: [{ name: 'Hall', appType: 'live-band', speakers: [{ speakerId: 'gc6t', count: 4 }] }] },
    {
      label: 'same zone name with two application types stays two zones',
      zones: [
        { name: 'Main', appType: 'speech', speakers: [{ speakerId: 'gf42', count: 3 }] },
        { name: 'Main', appType: 'live-band', speakers: [{ speakerId: 'gh4', count: 2 }] },
      ],
    },
    { label: 'live band, big subs', zones: [{ name: 'Stage', appType: 'live-band', speakers: [{ speakerId: 'gs218', count: 4 }, { speakerId: 'gh412', count: 4 }, { speakerId: 'gu210', count: 2 }] }] },
    {
      label: 'every speaker once in one bar zone (greedy fallback: over 500,000 combinations)',
      zones: [{ name: 'Everything', appType: 'bar-restaurant', speakers: engine.speakers.map((s) => ({ speakerId: s.id, count: 3 })) }],
    },
    {
      label: 'twelve zones (greedy fallback)',
      zones: Array.from({ length: 12 }, (_, i) => ({
        name: `Zone ${i + 1}`,
        appType: appTypes[i % appTypes.length]!,
        speakers: [{ speakerId: engine.speakers[(i * 5) % engine.speakers.length]!.id, count: 2 + i }],
      })),
    },
    { label: 'large count', zones: [{ name: 'Arena', appType: 'outdoor', speakers: [{ speakerId: 'gf162', count: 250 }] }] },
    { label: 'zero count is skipped by the engine', zones: [{ name: 'Z', appType: 'speech', speakers: [{ speakerId: 'gc6', count: 0 }, { speakerId: 'gc8s', count: 2 }] }] },
  ];

  // Seeded random projects (a fixed LCG, so the same inputs every run).
  let seed = 20240524;
  const rnd = (n: number) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed % n;
  };
  for (let p = 0; p < 40; p++) {
    const zones: ZoneInput[] = [];
    const zoneCount = 1 + rnd(4);
    for (let z = 0; z < zoneCount; z++) {
      const rows = 1 + rnd(3);
      zones.push({
        name: `Zone ${z + 1}`,
        appType: appTypes[rnd(appTypes.length)]!,
        speakers: Array.from({ length: rows }, () => ({ speakerId: engine.speakers[rnd(engine.speakers.length)]!.id, count: 1 + rnd(20) })),
      });
    }
    projects.push({ label: `random #${p + 1}`, zones });
  }

  return {
    catalog: { amplifiers: engine.amplifiers, speakers: engine.speakers, applicationTypes: engine.applicationTypes, applicationTypeOrder: engine.applicationTypeOrder },
    match: engine.amplifiers.flatMap((amp) =>
      engine.speakers.flatMap((speaker) =>
        appTypes.map((appType) => ({ ampId: amp.id, speakerId: speaker.id, appType, result: engine.calculateMatch(amp, speaker, appType) })),
      ),
    ),
    // Each recommendation is kept as the fields that decide it; `digest` covers the complete answers
    // (amplifier objects and every impedance setting included), so nothing else can differ either.
    recommend: engine.speakers.flatMap((speaker) =>
      counts.flatMap((count) =>
        appTypes.map((appType) => {
          const full = engine.getAmpsForSpeaker(speaker.id, count, appType);
          return {
            speakerId: speaker.id,
            count,
            appType,
            result: full.map((r) => ({
              ampId: r.amp.id,
              impedanceSetting: r.bestMatch.impedanceSetting,
              status: r.bestMatch.statusAtRec ?? r.bestMatch.statusAtMax,
              perChannel: r.bestMatch.recommended ?? r.bestMatch.maxByImpedance,
              channelsNeeded: r.channelsNeeded,
              ampsNeeded: r.ampsNeeded,
              settings: r.allMatches.length,
            })),
            digest: createHash('sha256').update(JSON.stringify(full)).digest('hex').slice(0, 16),
          };
        }),
      ),
    ),
    projects: projects.map((p) => ({ ...p, result: engine.optimizeProject(p.zones) })),
  };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const enginePath = path.resolve(process.argv[2] ?? 'server/kgear/engine.ts');
  const engine = (await import(pathToFileURL(enginePath).href)) as typeof Engine;
  const data: Record<string, unknown> = { source: path.basename(enginePath), ...kgearCases(engine) };
  // One case per line, so a difference shows up as a readable diff.
  const json = '{\n' + Object.entries(data).map(([k, v]) => Array.isArray(v)
    ? `${JSON.stringify(k)}: [\n${v.map((x) => JSON.stringify(x)).join(',\n')}\n]`
    : `${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(',\n') + '\n}';
  if (process.argv[3]) writeFileSync(process.argv[3], json + '\n');
  else process.stdout.write(json + '\n');
}
