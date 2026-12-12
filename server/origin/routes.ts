// Origin Calculator API, ported from protech-origin-calculator `api/routes/*`.
// Who may do what comes from ProTech OS roles (D-14), checked here on the server:
//   view   - the calculator, the catalog, datasheets, PDF and opening one's own saved projects
//   edit   - also saving, duplicating, deleting and sharing one's own projects (the app's normal user)
//   manage - also the Database page (catalog edits), datasheet uploads and Analytics (the app's Admin
//            and Super Admin powers)
// The app's sign-in, sign-up, password reset, user admin and role-permission routes are replaced by
// ProTech OS login and roles (D-07, D-14).
import { randomBytes } from 'node:crypto';
import { Router, type Request } from 'express';
import multer from 'multer';
import { and, desc, eq, gte, sql } from 'drizzle-orm';
import { originAmplifierSpecs, originDatasheets, originSavedConfigs, originSpeakerSpecs, users } from '@shared/schema';
import type { Db } from '../db';
import { badRequest, HttpError } from '../lib/http';
import { rateLimit } from '../lib/rate-limit';
import { currentPrincipal, requireModule } from '../access/middleware';
import { getStorage } from '../platform/files';
import { checkMatching, calculateProject, findAmplifier, lookupSpeaker, type ProjectZone } from './engine';
import { datasheetEntries, datasheetFiles, findDatasheetForSpeaker, loadCatalog } from './catalog';
import { jobRefs } from '../spine/links';

/** The app answered errors as `{ error }` with its own status codes; HttpError keeps that shape. */
const fail = (status: number, message: string) => new HttpError(status, message);

function intParam(value: unknown, message = 'Invalid id'): number {
  const id = parseInt(String(value), 10);
  if (isNaN(id)) throw fail(400, message);
  return id;
}

/** ORG-002: the app's own checks for a project calculation request. */
function parseProjectRequest(body: any): { zones: ProjectZone[]; requireDante: boolean; optimizeFor: 'price' | 'consolidation' } {
  if (!body?.zones || !Array.isArray(body.zones) || body.zones.length === 0) {
    throw fail(400, 'At least one zone with speaker groups is required');
  }
  for (const zone of body.zones) {
    if (!zone.name || !Array.isArray(zone.speakerGroups)) {
      throw fail(400, 'Each zone must have a name and speakerGroups array');
    }
    for (const sg of zone.speakerGroups) {
      if (!sg.speakerId || typeof sg.quantity !== 'number' || !sg.impedanceMode) {
        throw fail(400, 'Each speaker group requires speakerId, quantity, and impedanceMode');
      }
    }
  }
  return {
    zones: body.zones,
    requireDante: body.requireDante === true,
    optimizeFor: body.optimizeFor === 'consolidation' ? 'consolidation' : 'price',
  };
}

/** ORG-064: zone and speaker counts for the project lists. */
function computeSummary(config: Record<string, unknown>) {
  const zones = Array.isArray((config as { zones?: unknown[] }).zones)
    ? (config as { zones: Array<{ speakerGroups?: Array<{ quantity?: number }> }> }).zones
    : [];
  const zoneCount = zones.length;
  const speakerCount = zones.reduce(
    (sum, z) => sum + (Array.isArray(z.speakerGroups) ? z.speakerGroups.reduce((s, g) => s + (g.quantity || 0), 0) : 0),
    0,
  );
  return { zoneCount, speakerCount };
}

/**
 * A-ORG-11: shared links recalculate with the same fields the builder sends (the app dropped the
 * Lo-Z wattage override and the 100ft+ flag, so a shared rack could differ from the owner's).
 */
export function zonesForCalculation(zones: Array<{ name: string; speakerGroups: any[] }>): ProjectZone[] {
  // Saved projects hold the form's raw values, where typed numbers are text ("4"). The builder turns
  // them into numbers before calculating (its zod schema), so the shared view does the same. (The
  // app's shared page sent the text on, and its calculate endpoint refused it, so no rack showed.)
  const num = (v: unknown) => (v === null || v === undefined || v === '' ? v : Number(v));
  return zones.map((z) => ({
    name: z.name,
    speakerGroups: (z.speakerGroups ?? []).filter((g) => g.speakerId).map((g) => ({
      speakerId: g.speakerId,
      quantity: num(g.quantity) as number,
      impedanceMode: g.impedanceMode,
      tapWattage: g.impedanceMode === 'hiZ' && num(g.tapWattage) ? (num(g.tapWattage) as number) : null,
      loZWattage: g.impedanceMode === 'lowZ' && num(g.loZWattage) ? (num(g.loZWattage) as number) : null,
      longWireRun: g.impedanceMode === 'lowZ' ? !!g.longWireRun : undefined,
    })),
  })).filter((z) => z.speakerGroups.length > 0);
}

const SPEAKER_FIELDS = ['name', 'manufacturer', 'series', 'category', 'powerRaw', 'powerWatts', 'impedanceRaw', 'impedanceOhms', 'hasLowZ', 'hasHiZ', 'hiZTaps', 'isSubwoofer', 'sensitivity', 'frequencyResponse', 'notes'] as const;
const AMP_FIELDS = [
  'model', 'manufacturer', 'series', 'formFactor', 'channelsRaw',
  'lowZChannels', 'hiZChannels', 'dante', 'price', 'danteBaseModel',
  'outputPower2Ohm', 'outputPower4Ohm', 'outputPower8Ohm', 'outputPowerHiZ',
  'wattsPerChannel2Ohm', 'wattsPerChannel4Ohm', 'wattsPerChannel8Ohm', 'wattsPerChannelHiZ',
  'btlWatts4Ohm', 'btlWatts8Ohm', 'btlWattsHiZ70V', 'btlWattsHiZ100V', 'notes',
] as const;

const DATASHEET_TYPES = new Set(['application/pdf', 'image/png', 'image/jpeg', 'image/webp']);
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024, files: 10 },
  fileFilter: (_req, file, cb) => {
    if (DATASHEET_TYPES.has(file.mimetype)) cb(null, true);
    else cb(new HttpError(400, `Unsupported file type: ${file.mimetype}`));
  },
});

export function originRoutes(db: Db) {
  const r = Router();
  const view = requireModule('origin', 'view');
  const edit = requireModule('origin', 'edit');
  const manage = requireModule('origin', 'manage');
  const me = (req: Request) => currentPrincipal(req).userId;

  // ---- catalog for the builder (ORG-044, ORG-045, ORG-046, ORG-047) ----
  r.get('/speakers', view, async (_req, res) => {
    const catalog = await loadCatalog(db);
    res.json([...catalog.speakers.values()].map((s) => ({
      id: s.id, name: s.name, category: s.category, powerWatts: s.powerWatts, hasLowZ: s.hasLowZ, hasHiZ: s.hasHiZ, hiZTaps: s.hiZTaps,
    })));
  });

  r.get('/speakers/datasheet/:filename', view, async (req, res) => {
    const filename = String(req.params.filename ?? '');
    if (!filename || filename.includes('..') || !filename.endsWith('.pdf')) throw fail(400, 'Invalid filename');
    const [row] = (await datasheetFiles(db)).filter((f) => f.filename === filename);
    const data = row ? await getStorage().get(row.storageKey) : null;
    if (!row || !data) throw fail(404, 'Datasheet not found');
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Length', String(data.length));
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Disposition', `inline; filename="${filename.replace(/[^\x20-\x7e]|"/g, '_')}"`);
    res.end(data);
  });

  r.get('/speakers/:id/specs', view, async (req, res) => {
    const id = intParam(req.params.id, 'Invalid ID');
    const [spec] = await db.select().from(originSpeakerSpecs).where(eq(originSpeakerSpecs.id, id)).limit(1);
    if (!spec) throw fail(404, 'Speaker not found');
    const datasheetFile = findDatasheetForSpeaker(spec.name, spec.series, datasheetEntries((await datasheetFiles(db)).map((f) => f.filename)));
    const datasheetUrl = datasheetFile ? `/api/origin/speakers/datasheet/${encodeURIComponent(datasheetFile)}` : null;
    res.json({
      id: String(spec.id), name: spec.name, manufacturer: spec.manufacturer, series: spec.series, category: spec.category,
      powerWatts: spec.powerWatts, powerRaw: spec.powerRaw, impedanceOhms: spec.impedanceOhms, impedanceRaw: spec.impedanceRaw,
      hasLowZ: spec.hasLowZ, hasHiZ: spec.hasHiZ, hiZTaps: spec.hiZTaps, isSubwoofer: spec.isSubwoofer, sensitivity: spec.sensitivity,
      frequencyResponse: spec.frequencyResponse, speakerType: spec.speakerType, woofer: spec.woofer, tweeter: spec.tweeter, mounting: spec.mounting,
      outdoor: spec.outdoor, cutout: spec.cutout, mountingDepth: spec.mountingDepth, dimensions: spec.dimensions, notes: spec.notes, datasheetUrl,
    });
  });

  r.get('/amplifiers', view, async (_req, res) => {
    const catalog = await loadCatalog(db);
    res.json(catalog.amps.map((a) => ({ id: a.id, name: a.name, dante: a.dante, formFactor: a.formFactor, series: a.series })));
  });

  // ---- calculator (ORG-001, ORG-002, ORG-042, ORG-043) ----
  r.post('/calculate/project', view, async (req, res) => {
    const { zones, requireDante, optimizeFor } = parseProjectRequest(req.body);
    res.json(calculateProject(await loadCatalog(db), zones, requireDante, optimizeFor));
  });

  r.post('/calculate/find-amplifier', view, async (req, res) => {
    const { speakerId, quantity, impedanceMode, tapWattage } = req.body ?? {};
    if (!speakerId || typeof quantity !== 'number' || !impedanceMode) throw fail(400, 'speakerId, quantity, and impedanceMode are required');
    if (!['lowZ', 'hiZ'].includes(impedanceMode)) throw fail(400, 'impedanceMode must be lowZ or hiZ');
    const results = findAmplifier(await loadCatalog(db), speakerId, quantity, impedanceMode, tapWattage ?? null);
    res.json(results.map((r) => ({
      amplifierName: r.amplifierName, amplifierDante: r.amplifierDante, quantity: r.quantity, totalChannels: r.totalChannels,
      channelAssignments: r.channelAssignments, powerUtilizationPercent: r.powerUtilizationPercent, status: r.status, totalCost: r.totalCost, danteWarning: r.danteWarning,
    })));
  });

  r.post('/calculate/check-matching', view, async (req, res) => {
    const { speakerId, amplifierId, impedanceMode, tapWattage } = req.body ?? {};
    if (!speakerId || !amplifierId || !impedanceMode) throw fail(400, 'speakerId, amplifierId, and impedanceMode are required');
    if (!['lowZ', 'hiZ'].includes(impedanceMode)) throw fail(400, 'impedanceMode must be lowZ or hiZ');
    const catalog = await loadCatalog(db);
    const speaker = lookupSpeaker(catalog, speakerId);
    const ampId = parseInt(String(amplifierId));
    const amplifier = isNaN(ampId) ? undefined : catalog.amps.find((a) => a.id === String(ampId));
    if (!speaker || !amplifier) throw fail(400, 'Speaker or amplifier not found');
    const result = checkMatching(speaker, amplifier, impedanceMode, tapWattage ?? null);
    res.json({ compatible: result.compatible, maxSpeakersPerChannel: result.maxSpeakersPerChannel, utilizationPercent: result.utilizationPercent, status: result.status });
  });

  // ---- Database page (ORG-049, ORG-050, ORG-051) ----
  r.get('/specs/speakers', view, async (_req, res) => {
    res.json(await db.select().from(originSpeakerSpecs).orderBy(sql`${originSpeakerSpecs.name} collate "C"`));
  });

  r.post('/specs/speakers', manage, async (req, res) => {
    const { name, manufacturer, series, category, powerRaw, powerWatts, impedanceRaw, impedanceOhms, hasLowZ, hasHiZ, hiZTaps, isSubwoofer, sensitivity, frequencyResponse, notes } = req.body ?? {};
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
    res.status(201).json(inserted);
  });

  r.put('/specs/speakers/:id', manage, async (req, res) => {
    const id = intParam(req.params.id);
    const b = req.body ?? {};
    const updates: Record<string, unknown> = { updatedAt: new Date() };
    for (const f of SPEAKER_FIELDS) if (b[f] !== undefined) updates[f] = b[f];
    const [updated] = await db.update(originSpeakerSpecs).set(updates).where(eq(originSpeakerSpecs.id, id)).returning();
    if (!updated) throw fail(404, 'Speaker spec not found');
    res.json(updated);
  });

  r.delete('/specs/speakers/:id', manage, async (req, res) => {
    const id = intParam(req.params.id);
    const deleted = await db.delete(originSpeakerSpecs).where(eq(originSpeakerSpecs.id, id)).returning();
    if (deleted.length === 0) throw fail(404, 'Speaker spec not found');
    res.json({ success: true });
  });

  r.get('/specs/amplifiers', view, async (_req, res) => {
    res.json(await db.select().from(originAmplifierSpecs).orderBy(sql`${originAmplifierSpecs.model} collate "C"`));
  });

  r.post('/specs/amplifiers', manage, async (req, res) => {
    const b = req.body ?? {};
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
    res.status(201).json(inserted);
  });

  r.put('/specs/amplifiers/:id', manage, async (req, res) => {
    const id = intParam(req.params.id);
    const b = req.body ?? {};
    const updates: Record<string, unknown> = { updatedAt: new Date() };
    for (const f of AMP_FIELDS) if (b[f] !== undefined) updates[f] = b[f];
    const [updated] = await db.update(originAmplifierSpecs).set(updates).where(eq(originAmplifierSpecs.id, id)).returning();
    if (!updated) throw fail(404, 'Amplifier spec not found');
    res.json(updated);
  });

  r.delete('/specs/amplifiers/:id', manage, async (req, res) => {
    const id = intParam(req.params.id);
    const deleted = await db.delete(originAmplifierSpecs).where(eq(originAmplifierSpecs.id, id)).returning();
    if (deleted.length === 0) throw fail(404, 'Amplifier spec not found');
    res.json({ success: true });
  });

  // ---- datasheet upload records (ORG-054; metadata only, as in the app) ----
  r.post('/datasheets/upload', manage, upload.array('files', 20), async (req, res) => {
    const uploaded = req.files as Express.Multer.File[] | undefined;
    if (!uploaded || uploaded.length === 0) throw fail(400, 'No files uploaded');
    const type = (req.body?.type as string) || 'speaker';
    const results: Array<{ id: number; filename: string; status: string }> = [];
    for (const file of uploaded) {
      const [inserted] = await db.insert(originDatasheets).values({ filename: file.originalname, type, status: 'completed' }).returning();
      results.push({ id: inserted!.id, filename: file.originalname, status: 'completed' });
    }
    res.json({ results });
  });

  r.get('/datasheets', view, async (_req, res) => {
    res.json(await db.select().from(originDatasheets).orderBy(originDatasheets.createdAt));
  });

  r.delete('/datasheets/:id', manage, async (req, res) => {
    const id = intParam(req.params.id);
    const deleted = await db.delete(originDatasheets).where(eq(originDatasheets.id, id)).returning();
    if (deleted.length === 0) throw fail(404, 'Datasheet not found');
    res.json({ success: true });
  });

  // ---- saved projects, private to their owner (ORG-061..066) ----
  const own = (req: Request, id: number) => and(eq(originSavedConfigs.id, id), eq(originSavedConfigs.userId, me(req)));

  r.get('/configs', view, async (req, res) => {
    const rows = await db
      .select({
        id: originSavedConfigs.id, name: originSavedConfigs.name, config: originSavedConfigs.config, shareToken: originSavedConfigs.shareToken,
        createdAt: originSavedConfigs.createdAt, updatedAt: originSavedConfigs.updatedAt, coreProjectId: originSavedConfigs.coreProjectId,
      })
      .from(originSavedConfigs)
      .where(eq(originSavedConfigs.userId, me(req)))
      .orderBy(desc(originSavedConfigs.updatedAt));
    // The job each design is for (DES-003), shown on the Dashboard cards.
    const jobs = await jobRefs(db, rows.map((c) => c.coreProjectId));
    res.json(rows.map((c) => ({ ...c, job: c.coreProjectId ? jobs.get(c.coreProjectId) ?? null : null, ...computeSummary(c.config as Record<string, unknown>) })));
  });

  r.post('/configs', edit, async (req, res) => {
    const { name, config } = req.body ?? {};
    if (!name || typeof name !== 'string' || name.trim().length === 0) throw fail(400, 'Name is required');
    if (!config || typeof config !== 'object') throw fail(400, 'Config is required');
    const [inserted] = await db.insert(originSavedConfigs).values({ name: name.trim(), config, userId: me(req) }).returning();
    res.status(201).json(inserted);
  });

  r.put('/configs/:id', edit, async (req, res) => {
    const id = intParam(req.params.id, 'Invalid ID');
    const { name, config } = req.body ?? {};
    const updates: Record<string, unknown> = { updatedAt: new Date() };
    if (name && typeof name === 'string') updates.name = name.trim();
    if (config && typeof config === 'object') updates.config = config;
    const [updated] = await db.update(originSavedConfigs).set(updates).where(own(req, id)).returning();
    if (!updated) throw fail(404, 'Config not found');
    res.json(updated);
  });

  r.post('/configs/:id/duplicate', edit, async (req, res) => {
    const id = intParam(req.params.id, 'Invalid ID');
    const [original] = await db.select().from(originSavedConfigs).where(own(req, id)).limit(1);
    if (!original) throw fail(404, 'Config not found');
    const [duplicate] = await db.insert(originSavedConfigs).values({ name: `${original.name} (Copy)`, config: original.config, userId: me(req) }).returning();
    res.status(201).json(duplicate);
  });

  r.post('/configs/:id/share', edit, async (req, res) => {
    const id = intParam(req.params.id, 'Invalid ID');
    const [existing] = await db.select().from(originSavedConfigs).where(own(req, id)).limit(1);
    if (!existing) throw fail(404, 'Config not found');
    if (existing.shareToken) {
      res.json({ shareToken: existing.shareToken });
      return;
    }
    const token = randomBytes(16).toString('hex');
    const [updated] = await db.update(originSavedConfigs).set({ shareToken: token }).where(eq(originSavedConfigs.id, id)).returning();
    res.json({ shareToken: updated!.shareToken });
  });

  r.delete('/configs/:id/share', edit, async (req, res) => {
    const id = intParam(req.params.id, 'Invalid ID');
    const [updated] = await db.update(originSavedConfigs).set({ shareToken: null }).where(own(req, id)).returning();
    if (!updated) throw fail(404, 'Config not found');
    res.json({ success: true });
  });

  r.delete('/configs/:id', edit, async (req, res) => {
    const id = intParam(req.params.id, 'Invalid ID');
    const [deleted] = await db.delete(originSavedConfigs).where(own(req, id)).returning();
    if (!deleted) throw fail(404, 'Config not found');
    res.json({ success: true });
  });

  // ---- Analytics (ORG-077), the app's Admin page ----
  r.get('/admin/analytics', manage, async (_req, res) => {
    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    // A-ORG-21: counted in SQL instead of loading every saved project into memory.
    const [[userCountRow], [projectCountRow], [monthlyRow], speakerRows, ampRows, recentActivity] = await Promise.all([
      db.select({ count: sql<number>`count(*)::int` }).from(users),
      db.select({ count: sql<number>`count(*)::int` }).from(originSavedConfigs),
      db.select({ count: sql<number>`count(*)::int` }).from(originSavedConfigs).where(gte(originSavedConfigs.createdAt, monthStart)),
      db.execute(sql`
        select sg->>'speakerId' as id,
               (array_agg(coalesce(sg->>'speakerName', sg->>'speakerId') order by c.id, z.ord, g.ord))[1] as name,
               sum(case when jsonb_typeof(sg->'quantity') = 'number' and (sg->>'quantity')::numeric > 0 then (sg->>'quantity')::numeric else 1 end)::float8 as count,
               min(c.id * 1000000 + z.ord * 1000 + g.ord) as first_seen
        from ${originSavedConfigs} c
        cross join lateral jsonb_array_elements(case when jsonb_typeof(c.config->'zones') = 'array' then c.config->'zones' else '[]'::jsonb end) with ordinality as z(zone, ord)
        cross join lateral jsonb_array_elements(case when jsonb_typeof(z.zone->'speakerGroups') = 'array' then z.zone->'speakerGroups' else '[]'::jsonb end) with ordinality as g(sg, ord)
        where coalesce(sg->>'speakerId', '') <> ''
        group by sg->>'speakerId'`),
      db.execute(sql`
        select amp->>'amplifierName' as model, count(*)::int as count, min(c.id * 1000 + a.ord) as first_seen
        from ${originSavedConfigs} c
        cross join lateral jsonb_array_elements(case when jsonb_typeof(c.config->'result'->'amplifierRack') = 'array' then c.config->'result'->'amplifierRack' else '[]'::jsonb end) with ordinality as a(amp, ord)
        where coalesce(amp->>'amplifierName', '') <> ''
        group by amp->>'amplifierName'`),
      db
        .select({ id: originSavedConfigs.id, name: originSavedConfigs.name, updatedAt: originSavedConfigs.updatedAt, userName: users.name, email: users.email })
        .from(originSavedConfigs)
        .innerJoin(users, eq(originSavedConfigs.userId, users.id))
        .orderBy(desc(originSavedConfigs.updatedAt))
        .limit(10),
    ]);

    // Same order as the app: highest count first, ties in the order first seen.
    const bySeen = (a: { count: number; first_seen: number }, b: { count: number; first_seen: number }) => b.count - a.count || Number(a.first_seen) - Number(b.first_seen);
    const topSpeakers = (speakerRows.rows as Array<{ id: string; name: string; count: number; first_seen: number }>)
      .sort(bySeen).slice(0, 10).map((s) => ({ id: s.id, name: s.name, count: Number(s.count) }));
    const topAmplifiers = (ampRows.rows as Array<{ model: string; count: number; first_seen: number }>)
      .sort(bySeen).slice(0, 5).map((a) => ({ model: a.model, count: Number(a.count) }));

    res.json({
      totalUsers: userCountRow?.count || 0,
      totalProjects: projectCountRow?.count || 0,
      projectsThisMonth: monthlyRow?.count || 0,
      topSpeakers,
      topAmplifiers,
      recentActivity: recentActivity.map((r) => ({ id: r.id, projectName: r.name, userName: r.userName, email: r.email, updatedAt: r.updatedAt })),
    });
  });

  return r;
}

/** ORG-067: the public, read-only view of a shared project (no login; rate limited per address). */
export function publicOriginRoutes(db: Db) {
  const r = Router();

  async function load(req: Request) {
    await rateLimit(db, `origin-shared:${req.ip ?? 'unknown'}`, 300, 10 * 60 * 1000);
    const token = String(req.params.token ?? '');
    if (!token || token.length < 10) throw fail(400, 'Invalid share token');
    const [row] = await db
      .select({
        name: originSavedConfigs.name, config: originSavedConfigs.config, createdAt: originSavedConfigs.createdAt,
        updatedAt: originSavedConfigs.updatedAt, ownerName: users.name,
      })
      .from(originSavedConfigs)
      .innerJoin(users, eq(originSavedConfigs.userId, users.id))
      .where(eq(originSavedConfigs.shareToken, token))
      .limit(1);
    if (!row) throw fail(404, 'Shared project not found');
    return row;
  }

  r.get('/shared/:token', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    const row = await load(req);
    res.json({ name: row.name, config: row.config, ownerName: row.ownerName || 'Unknown', createdAt: row.createdAt, updatedAt: row.updatedAt });
  });

  // The app's shared page called the open calculate endpoint; in ProTech OS the calculator needs a
  // login, so the shared page recalculates through its own link instead (price mode, no Dante).
  r.post('/shared/:token/calculate', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const row = await load(req);
    const zones = zonesForCalculation(((row.config as { zones?: any[] })?.zones) ?? []);
    if (zones.length === 0) throw badRequest('At least one zone with speaker groups is required');
    res.json(calculateProject(await loadCatalog(db), zones, false, 'price'));
  });

  return r;
}
