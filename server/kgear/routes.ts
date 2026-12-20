// KGEAR Calculator API, ported from the KGEAR app's routes/kgear.ts and routes/projects.ts.
// The calculator endpoints keep the app's paths, query names, input cleaning and error messages
// (KGR-001..018); they now need a ProTech OS login and KGEAR access ("view") instead of being open to
// guests. Saved projects (KGR-023/024) move from /api/projects to /api/kgear/projects, stay private to
// the user who saved them, and need KGEAR "edit" to change. The app's sign-up, sign-in, password reset,
// user admin and welcome/reset emails are replaced by ProTech OS login (D-07), so they are not ported.
import { Router } from 'express';
import { and, desc, eq, sql } from 'drizzle-orm';
import { kgearProjects, type KgearProject } from '@shared/schema';
import type { Db } from '../db';
import { badRequest, notFound } from '../lib/http';
import { currentPrincipal, requireModule } from '../access/middleware';
import { audit } from '../core/audit';
import { jobRefs } from '../spine/links';
import {
  amplifiers,
  speakers,
  applicationTypes,
  applicationTypeOrder,
  calculateMatch,
  getAmpsForSpeaker,
  optimizeProject,
  type ApplicationType,
  type ProjectZoneInput,
} from './engine';

const validAppTypes = new Set<string>([
  'speech', 'background-music', 'bar-restaurant',
  'dj-dance', 'live-band', 'outdoor',
]);

/** KGR-004: an unknown application type falls back to Bar / Restaurant. */
export function parseAppType(raw: unknown): ApplicationType {
  if (typeof raw === 'string' && validAppTypes.has(raw)) return raw as ApplicationType;
  return 'bar-restaurant';
}

/** KGR-003: the public speaker list hides the impedance numbers the matching rules use. */
export function publicSpeakers() {
  return speakers.map(({ impedanceOhms: _o, impedanceOptions: _io, ...rest }) => rest);
}

/** KGR-011, also the `kgear_match` agent tool. */
export function matchFor(q: { ampId?: unknown; speakerId?: unknown; appType?: unknown }) {
  const { ampId, speakerId, appType } = q;
  if (!ampId || !speakerId) throw badRequest('ampId and speakerId are required');
  const amp = amplifiers.find((a) => a.id === ampId);
  const speaker = speakers.find((s) => s.id === speakerId);
  if (!amp || !speaker) throw notFound('Amplifier or speaker not found');
  return { matches: calculateMatch(amp, speaker, parseAppType(appType)) };
}

/** KGR-012, also the `kgear_recommend` agent tool. */
export function recommendFor(q: { speakerId?: unknown; count?: unknown; appType?: unknown }) {
  const { speakerId, count, appType } = q;
  if (!speakerId || !count) throw badRequest('speakerId and count are required');
  const numCount = parseInt(count as string, 10);
  if (isNaN(numCount) || numCount <= 0) throw badRequest('count must be a positive number');
  return { recommendations: getAmpsForSpeaker(speakerId as string, numCount, parseAppType(appType)) };
}

/** KGR-013: the app's input cleaning for POST /project, unchanged. */
export function cleanZones(zones: unknown): ProjectZoneInput[] {
  if (!Array.isArray(zones) || zones.length === 0) throw badRequest('zones array is required');
  const validZones: ProjectZoneInput[] = [];
  for (const zone of zones as any[]) {
    if (!zone.name || !Array.isArray(zone.speakers) || zone.speakers.length === 0) continue;
    const appType = parseAppType(zone.appType);
    const validSpeakers = zone.speakers
      .filter((s: any) => s.speakerId && typeof s.count === 'number' && s.count > 0)
      .map((s: any) => ({ speakerId: String(s.speakerId), count: Number(s.count) }));
    if (validSpeakers.length > 0) {
      validZones.push({ name: String(zone.name), appType, speakers: validSpeakers });
    }
  }
  if (validZones.length === 0) throw badRequest('No valid zones with speakers provided');
  return validZones;
}

/** The app's project row shape (snake_case), which its Project Builder page reads. */
function out(p: KgearProject) {
  return { id: p.id, user_id: p.userId, name: p.name, data: p.data, created_at: p.createdAt, updated_at: p.updatedAt };
}

function projectId(raw: unknown): number {
  const id = parseInt(String(raw), 10);
  if (isNaN(id)) throw badRequest('Invalid project ID');
  return id;
}

// Saved designs always belong to one user, even for administrators.
export const ownedDesigns = (userId: string) => eq(kgearProjects.userId, userId);

export function kgearRoutes(db: Db) {
  const r = Router();
  const read = requireModule('kgear', 'view');
  const edit = requireModule('kgear', 'edit');

  // @mcp kgear_catalog
  r.get('/speakers', read, (_req, res) => {
    res.json(publicSpeakers());
  });

  // @mcp kgear_catalog
  r.get('/amplifiers', read, (_req, res) => {
    res.json(amplifiers);
  });

  // @mcp kgear_catalog
  r.get('/application-types', read, (_req, res) => {
    res.json({ types: applicationTypes, order: applicationTypeOrder });
  });

  // @mcp kgear_match
  r.get('/match', read, (req, res) => {
    res.json(matchFor(req.query));
  });

  // @mcp kgear_recommend
  r.get('/recommend', read, (req, res) => {
    res.json(recommendFor(req.query));
  });

  // @mcp kgear_calculate
  r.post('/project', read, (req, res) => {
    res.json(optimizeProject(cleanZones(req.body?.zones)));
  });

  // ---------- Saved projects (KGR-023, KGR-024): each user's own ----------

  // @mcp kgear_designs kgear_design
  r.get('/projects', read, async (req, res) => {
    const p = currentPrincipal(req);
    const rows = await db.select().from(kgearProjects).where(ownedDesigns(p.userId)).orderBy(desc(kgearProjects.updatedAt));
    // The job each design is for (DES-003), shown in the Load list.
    const jobs = await jobRefs(db, rows.map((r) => r.coreProjectId));
    res.json({ projects: rows.map((r) => ({ ...out(r), core_project_id: r.coreProjectId, job: r.coreProjectId ? jobs.get(r.coreProjectId) ?? null : null })) });
  });

  r.post('/projects', edit, async (req, res) => {
    const p = currentPrincipal(req);
    const { name, data } = req.body ?? {};
    if (!name) throw badRequest('Project name is required');
    const [row] = await db.insert(kgearProjects).values({ userId: p.userId, name: String(name), data: data || {} }).returning();
    await audit(db, req, { module: 'kgear', action: 'project.created', entity: 'kgear_project', entityId: String(row!.id), after: { name: row!.name } });
    res.json({ project: out(row!) });
  });

  r.put('/projects/:id', edit, async (req, res) => {
    const p = currentPrincipal(req);
    const id = projectId(req.params.id);
    const { name, data } = req.body ?? {};
    if (!name) throw badRequest('Project name is required');
    const [row] = await db
      .update(kgearProjects)
      .set({ name: String(name), data: data || {}, updatedAt: sql`now()` })
      .where(and(eq(kgearProjects.id, id), ownedDesigns(p.userId)))
      .returning();
    if (!row) throw notFound('Project not found');
    await audit(db, req, { module: 'kgear', action: 'project.updated', entity: 'kgear_project', entityId: String(id), after: { name: row.name } });
    res.json({ project: out(row) });
  });

  r.delete('/projects/:id', edit, async (req, res) => {
    const p = currentPrincipal(req);
    const id = projectId(req.params.id);
    const [row] = await db.delete(kgearProjects).where(and(eq(kgearProjects.id, id), ownedDesigns(p.userId))).returning({ name: kgearProjects.name });
    if (!row) throw notFound('Project not found');
    await audit(db, req, { module: 'kgear', action: 'project.deleted', entity: 'kgear_project', entityId: String(id), before: { name: row.name } });
    res.json({ ok: true });
  });

  return r;
}
