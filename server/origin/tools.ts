import { z } from 'zod';
import { badRequest, notFound } from '../lib/http';
import { registerTool } from '../platform/mcp';
import { loadCatalog, speakerDetails } from './catalog';
import { calculateProject, checkMatching, findAmplifier, type Catalog } from './engine';

const productId = z.string().regex(/^[1-9]\d{0,9}$/).refine(id => Number(id) <= 2147483647)
  .describe('Exact string ID returned by origin_catalog.');
const quantity = z.number().int().min(1).max(500);
const selection = {
  speakerId: productId,
  impedanceMode: z.enum(['lowZ', 'hiZ']),
  tapWattage: z.number().positive().max(10000).nullish().describe('Required for hiZ. Use a listed transformer tap in watts.'),
};
const group = z.strictObject({
  ...selection, quantity,
  loZWattage: z.number().positive().max(10000).nullish().describe('Optional lowZ watts per speaker override.'),
  longWireRun: z.boolean().optional().describe('For lowZ runs of at least 100 feet.'),
});

// The engine skips unknown IDs and supplies a default tap. Fail closed for agents so
// an obsolete ID or incomplete request cannot silently produce an undersized design.
function selectedSpeaker(catalog: Catalog, input: Omit<z.infer<typeof group>, 'quantity'>) {
  const speaker = catalog.speakers.get(input.speakerId);
  if (!speaker) throw notFound('Speaker not found. Refresh origin_catalog.');
  if (input.impedanceMode === 'hiZ') {
    if (!speaker.hasHiZ || input.tapWattage == null || !speaker.hiZTaps.some(t => t.wattage === input.tapWattage))
      throw badRequest('Choose a supported hiZ tap from origin_catalog for speaker ' + speaker.id + '.');
    if (input.loZWattage != null || input.longWireRun) throw badRequest('Lo-Z overrides require lowZ mode.');
  } else if (!speaker.hasLowZ || input.tapWattage != null) {
    throw badRequest('Use a lowZ speaker without a transformer tap.');
  }
  return speaker;
}

const read = { module: 'origin', access: 'read', strictInput: true } as const;

registerTool({
  ...read, name: 'origin_catalog',
  description: 'Search Origin speakers or ProA amplifiers by model, series or manufacturer. Page using nextOffset. Supply id alone with kind for exact specs including a private datasheet path when available for a speaker.',
  input: {
    kind: z.enum(['speaker', 'amplifier']), id: productId.optional(), q: z.string().trim().min(1).max(120).optional(),
    offset: z.number().int().min(0).max(1_000_000).optional(), limit: z.number().int().min(1).max(50).optional(),
  },
  async handler({ kind, id, q, offset, limit }, { db }) {
    if (id && (q || offset !== undefined || limit !== undefined)) throw badRequest('Use kind and id alone for exact lookup.');
    if (id && kind === 'speaker') return { kind, item: await speakerDetails(db, Number(id)) };
    const catalog = await loadCatalog(db);
    if (id) {
      const item = catalog.amps.find(a => a.id === id);
      if (!item) throw notFound('Amplifier not found.');
      return { kind, item };
    }
    const products = kind === 'speaker' ? [...catalog.speakers.values()] : catalog.amps;
    const needle = q?.toLowerCase();
    const matches = products.filter(p => !needle || [p.name, p.series, p.manufacturer].some(s => s?.toLowerCase().includes(needle)))
      .sort((a, b) => a.name.localeCompare(b.name) || Number(a.id) - Number(b.id));
    const start = offset ?? 0;
    const items = matches.slice(start, start + (limit ?? 20));
    const next = start + items.length;
    return { kind, items, total: matches.length, nextOffset: next < matches.length ? next : null };
  },
});

registerTool({
  ...read, name: 'origin_match',
  description: 'Check a specific Origin speaker against a ProA amplifier. Returns channel capacity, utilization, status and engine notes. Use origin_catalog IDs.',
  input: { ...selection, amplifierId: productId },
  async handler(args, { db }) {
    const catalog = await loadCatalog(db);
    const speaker = selectedSpeaker(catalog, args);
    const amp = catalog.amps.find(a => a.id === args.amplifierId);
    if (!amp) throw notFound('Amplifier not found.');
    return checkMatching(speaker, amp, args.impedanceMode, args.tapWattage ?? null);
  },
});

registerTool({
  ...read, name: 'origin_find_amplifier',
  description: 'Size a ProA amplifier rack for a single group of Origin speakers, with channel assignments and cost. For Dante, long runs or multiple groups use origin_calculate_project.',
  input: { ...selection, quantity },
  async handler(args, { db }) {
    const catalog = await loadCatalog(db);
    selectedSpeaker(catalog, args);
    return findAmplifier(catalog, args.speakerId, args.quantity, args.impedanceMode, args.tapWattage ?? null);
  },
});

registerTool({
  ...read, name: 'origin_calculate_project',
  description: 'Calculate an unsaved Origin multi-zone design with ProA channel assignments, loads, warnings and cost. Up to 500 speakers total. Use origin_catalog IDs. Defaults to price optimization without Dante.',
  input: {
    zones: z.array(z.strictObject({
      name: z.string().trim().min(1).max(120), speakerGroups: z.array(group).min(1).max(50),
    })).min(1).max(50),
    requireDante: z.boolean().optional(), optimizeFor: z.enum(['price', 'consolidation']).optional(),
  },
  async handler(args, { db }) {
    const groups = args.zones.flatMap(z => z.speakerGroups);
    if (groups.reduce((n, g) => n + g.quantity, 0) > 500) throw badRequest('At most 500 speakers per calculation.');
    const catalog = await loadCatalog(db);
    for (const g of groups) selectedSpeaker(catalog, g);
    const zones = args.zones.map(zone => ({
      name: zone.name, speakerGroups: zone.speakerGroups.map(g => ({ ...g, tapWattage: g.tapWattage ?? null })),
    }));
    return calculateProject(catalog, zones, args.requireDante, args.optimizeFor);
  },
});
