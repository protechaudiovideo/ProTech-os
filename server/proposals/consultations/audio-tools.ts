import { z } from 'zod';
import { atLeast } from '@shared/modules';
import { CLIENT_SUPPLIED } from '@shared/proposals/catalogPricing';
import { productLinePrice } from '@shared/proposals/pricing-rules';
import { getBusinessRule } from '../../rules/store';
import { registerTool } from '../../platform/mcp';
import { hasScope } from '../../access/middleware';
import { catalog } from './openai-draft';
import { loadCatalog } from '../../origin/catalog';
import { ampSkus, audioSpeaker, matchAudio } from './audio-matching';

registerTool({
  name: 'proposals_audio_match',
  module: 'proposals',
  access: 'read',
  strictInput: true,
  permitted: (p) => atLeast(p.access.proposals ?? 'none', 'edit') && hasScope(p, 'proposals', 'edit'),
  description:
    'Check a new Origin Acoustics or KGEAR speaker design by proposal SKU and room. Use quantity in proposal units (a named pair counts as two speakers). Select application for KGEAR. Each room is an independent zone, with one shared wiring mode. Returns exact eligible amp SKUs, design notes and unresolved constraints. No draft changes, purchases or paid research. Requires Proposals edit and proposals:write.',
  input: {
    speakers: z
      .array(
        z.strictObject({
          sku: z.string().trim().min(1).max(100),
          quantity: z.int().min(1).max(500),
          room: z.string().trim().min(1).max(100),
        }),
      )
      .min(1)
      .max(50),
    application: z
      .enum(['speech', 'background-music', 'bar-restaurant', 'dj-dance', 'live-band', 'outdoor'])
      .optional(),
    tapWatts: z
      .number()
      .positive()
      .max(1500)
      .optional()
      .describe('Origin 70V tap watts per speaker. Leave unset for a low impedance design.'),
    dante: z.boolean().optional(),
    stereo: z.boolean().optional(),
    longWireRun: z.boolean().optional(),
  },
  async handler({ speakers, ...options }, { db }) {
    const origin = await loadCatalog(db);
    const [rows, pricing] = await Promise.all([
      catalog(
        db,
        [...ampSkus, ...origin.amps.map(a => a.name), ...speakers.map((s) => s.sku)].map((s) => s.toLowerCase()),
        false,
        true,
        true,
      ),
      getBusinessRule(db, 'proposalPricing'),
    ]);
    const products = [...rows.values()].flatMap((p) => {
      const priceCents = productLinePrice(p, pricing);
      if (p.supplier === CLIENT_SUPPLIED || !priceCents || priceCents < 0) return [];
      return [{ ...p, priceCents, laborHoursPerUnit: Number(p.labor) }];
    });
    const lines = [];
    for (const [i, line] of speakers.entries()) {
      const active = products.filter((p) => p.sku.trim().toLowerCase() === line.sku.toLowerCase() && audioSpeaker(p));
      if (active.length !== 1)
        return {
          amplifiers: [],
          notes: [],
          questions: ['Resolve the active priced Origin or KGEAR speaker SKU for ' + line.sku + '.'],
        };
      lines.push({ ...active[0], quantity: line.quantity, room: line.room, key: String(i + 1) });
    }
    const result = matchAudio(lines, products, origin, options.tapWatts ? '' : 'low impedance', options);
    return { ...result, amplifiers: result.amplifiers.map(({ sku, quantity }) => ({ sku, quantity })) };
  },
});
