// Read-only KGEAR tools use the app's public catalog and matching rules. Saved designs are private to their owner.
import { and, desc, eq, ilike } from 'drizzle-orm';
import { kgearProjects as designs } from '@shared/schema';
import { badRequest, notFound } from '../lib/http';
import { z } from 'zod';
import { registerTool } from '../platform/mcp';
import { amplifiers, applicationTypeOrder, applicationTypes, optimizeProject, speakers } from './engine';
import { cleanZones, matchFor, ownedDesigns, publicSpeakers, recommendFor } from './routes';

const ampIds = amplifiers.map((a) => a.id).join(', ');
const speakerIds = speakers.map((s) => s.id).join(', ');
const appTypes = applicationTypeOrder.join(', ');

registerTool({
  name: 'kgear_match',
  module: 'kgear',
  access: 'read',
  description:
    `KGEAR Calculator: how one KGEAR amplifier drives one KGEAR speaker for an application type — for each impedance setting, the most speakers per channel, the recommended number, power per speaker and its share of the speaker's rating, and the status (optimal / not-full-power / not-recommended). ` +
    `Amplifiers: ${ampIds}. Speakers: ${speakerIds}. Application types: ${appTypes} (default bar-restaurant).`,
  input: {
    ampId: z.string().describe('Amplifier id, e.g. ga41'),
    speakerId: z.string().describe('Speaker id, e.g. gh8'),
    appType: z.string().optional().describe('Application type; unknown values mean bar-restaurant'),
  },
  async handler(args) {
    return matchFor(args);
  },
});

registerTool({
  name: 'kgear_recommend',
  module: 'kgear',
  access: 'read',
  description:
    `KGEAR Calculator: every KGEAR amplifier for a number of one speaker model, best first — its best impedance setting, channels needed and amplifiers needed. ` +
    `Speakers: ${speakerIds}. Application types: ${appTypes} (default bar-restaurant).`,
  input: {
    speakerId: z.string().describe('Speaker id, e.g. gc6'),
    count: z.union([z.number(), z.string()]).describe('How many of that speaker (a positive whole number)'),
    appType: z.string().optional().describe('Application type; unknown values mean bar-restaurant'),
  },
  async handler(args) {
    return recommendFor({ ...args, count: String(args.count) });
  },
});

registerTool({
  name: 'kgear_catalog', module: 'kgear', access: 'read', strictInput: true,
  description: 'Browse KGEAR speakers, amplifiers and application types. Optionally filter products by model or speaker category. Use the returned IDs in kgear_match, kgear_recommend or kgear_calculate.',
  input: { query: z.string().trim().min(1).max(80).optional() },
  async handler({ query }) {
    const term = query?.toLowerCase() ?? '';
    return {
      speakers: publicSpeakers().filter(s => [s.id, s.name, s.category].some(v => v.toLowerCase().includes(term))),
      amplifiers: amplifiers.filter(a => [a.id, a.name].some(v => v.toLowerCase().includes(term))),
      applicationTypes, applicationTypeOrder,
    };
  },
});

const designFields = {
  id: designs.id, name: designs.name, jobId: designs.coreProjectId,
  createdAt: designs.createdAt, updatedAt: designs.updatedAt,
};

registerTool({
  name: 'kgear_designs', module: 'kgear', access: 'read', strictInput: true,
  description: 'List only your saved KGEAR designs, newest edits first. Filter by design name and/or CRM job ID. Use the numeric design ID in kgear_design to load the zones.',
  input: {
    query: z.string().trim().min(1).max(255).optional(),
    jobId: z.string().uuid().optional(),
    limit: z.number().int().min(1).max(100).optional(),
    offset: z.number().int().min(0).max(2_147_483_647).optional(),
  },
  async handler({ query, jobId, limit = 30, offset = 0 }, { db, principal }) {
    const rows = await db.select(designFields).from(designs).where(and(
      ownedDesigns(principal.userId),
      jobId ? eq(designs.coreProjectId, jobId) : undefined,
      query ? ilike(designs.name, `%${query.replace(/[\\%_]/g, c => '\\' + c)}%`) : undefined,
    )).orderBy(desc(designs.updatedAt), desc(designs.id)).limit(limit + 1).offset(offset);
    return { designs: rows.slice(0, limit), nextOffset: rows.length > limit ? offset + limit : null };
  },
});

// The original calculator stores quantities as typed text and allows unfinished drafts.
// Project data is arbitrary JSON in legacy rows. Project only the fields the builder uses.
const savedData = z.object({
  zones: z.array(z.object({
    name: z.string().max(255), appType: z.string().max(80),
    speakers: z.array(z.object({ speakerId: z.string().max(80), count: z.union([z.string().max(40), z.number()]) })).max(100),
  })).max(100),
});

registerTool({
  name: 'kgear_design', module: 'kgear', access: 'read', strictInput: true,
  description: 'Read one of your saved KGEAR designs by numeric ID. Counts can be text or empty in drafts. Review the zones before using kgear_calculate.',
  input: { id: z.number().int().min(1).max(2_147_483_647) },
  async handler({ id }, { db, principal }) {
    const [row] = await db.select({ ...designFields, data: designs.data }).from(designs)
      .where(and(ownedDesigns(principal.userId), eq(designs.id, id))).limit(1);
    if (!row) throw notFound('Project not found');
    const { data, ...summary } = row;
    const parsed = savedData.safeParse(data);
    if (!parsed.success) return { ...summary, zones: null, warning: 'Saved inputs are incomplete, unsupported or too large to display.' };
    return { ...summary, zones: parsed.data.zones };
  },
});

registerTool({
  name: 'kgear_calculate', module: 'kgear', access: 'read', strictInput: true,
  description: 'Calculate a multi-zone KGEAR amplifier configuration, channel assignments and warnings without saving or purchasing. Use model and application IDs from kgear_catalog. Up to 512 speakers total. Check warnings for unresolved models.',
  input: {
    zones: z.array(z.strictObject({
      name: z.string().trim().min(1).max(255),
      appType: z.enum(applicationTypeOrder),
      speakers: z.array(z.strictObject({
        speakerId: z.string().trim().min(1).max(80),
        count: z.union([z.number().int().min(1).max(512), z.string().regex(/^[1-9]\d{0,2}$/)]),
      })).min(1).max(32),
    })).min(1).max(32),
  },
  async handler({ zones }) {
    const inputs = zones.map(zone => ({
      ...zone, speakers: zone.speakers.map(s => ({ ...s, count: Number(s.count) })),
    }));
    const total = inputs.reduce((sum, zone) => sum + zone.speakers.reduce((n, s) => n + s.count, 0), 0);
    if (total > 512) throw badRequest('Calculate at most 512 speakers at a time.');
    return optimizeProject(cleanZones(inputs));
  },
});
