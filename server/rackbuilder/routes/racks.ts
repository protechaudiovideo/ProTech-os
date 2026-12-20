// Racks and jobs (D-42, plan 5.10). Home: racks grouped by job. Job: its racks, "New rack" and the job's equipment.
// Builder: autosave, history, restore, lock/unlock for install, print. View = look and print (technician copy, no
// prices); edit = build and lock; manage = unlock, office copy with prices, settings.
import { Router, type Request } from 'express';
import { inArray } from 'drizzle-orm';
import { z } from 'zod';
import { env } from '../../env';
import { db, devices } from '../db';
import { requireRole, type AuthedRequest } from '../lib/auth';
import { InputError, id, parse } from '../lib/proposal-common';
import { autoLinkProjects, getJob, jobEquipment, searchJobs } from '../lib/job-link';
import {
  createRack, getRack, home, linkProject, lockRack, newRackSchema, rackDocSchema, racksForJob, restoreRack, saveRack, unlockRack, versions,
} from '../lib/racks';
import { renderRackPdf } from '../lib/print';
import { notifyRackLock } from '../../today/alerts';
import { getDb } from '../../db';
import { WIRING_LABEL_MAX } from '@shared/rack-wiring';
import type { RackDoc } from '@shared/rackbuilder-rules';

const router = Router();
const actor = (req: unknown) => (req as AuthedRequest).localUser;
const query = (v: unknown) => (typeof v === 'string' && v.length <= 100 ? v : undefined);

router.get('/home', requireRole('view'), async (req, res) => {
  await autoLinkProjects();
  res.json(await home(query(req.query.q)));
});
router.get('/jobs', requireRole('view'), async (req, res) => {
  res.json(await searchJobs(query(req.query.q)));
});
router.get('/jobs/:coreProjectId', requireRole('view'), async (req, res) => {
  const jobId = id(req.params.coreProjectId);
  await autoLinkProjects();
  const job = await getJob(jobId);
  if (!job) throw new InputError('Job not found', 404);
  res.json({ job, racks: await racksForJob(jobId), equipment: await jobEquipment(jobId) });
});
router.post('/jobs/:coreProjectId/racks', requireRole('edit'), async (req, res) => {
  const input = parse(newRackSchema, req.body);
  res.status(201).json(await createRack(id(req.params.coreProjectId), input, actor(req)));
});
router.put('/projects/:id/link', requireRole('edit'), async (req, res) => {
  const { coreProjectId } = parse(z.object({ coreProjectId: z.string().guid() }).strict(), req.body);
  res.json(await linkProject(id(req.params.id), coreProjectId));
});

router.get('/racks/:id', requireRole('view'), async (req, res) => {
  const version = req.query.version === undefined ? undefined : parse(z.coerce.number().int().min(1), req.query.version);
  await autoLinkProjects();
  const view = await getRack(id(req.params.id), version);
  res.json(view);
});
router.put('/racks/:id', requireRole('edit'), async (req, res) => {
  const body = parse(z.object({ expectedVersion: z.number().int().min(1), doc: rackDocSchema,
    swap: z.object({ deviceId: z.string().min(1).max(100), from: z.number().int().positive(), to: z.number().int().positive() }).strict().optional(),
    labelEdit: z.object({
      deviceId: z.string().min(1).max(100),
      number: z.number().int().positive(),
      label: z.string().trim().min(1).max(WIRING_LABEL_MAX).regex(/^[^\p{Cc}\p{Zl}\p{Zp}]+$/u, 'Use one line of text').nullable(),
    }).strict().optional(),
  }).strict().refine(b => !(b.swap && b.labelEdit), 'Move or rename one connection at a time'), req.body);
  res.json(await saveRack(id(req.params.id), body.expectedVersion, body.doc as RackDoc, actor(req), 'person', body.swap ?? body.labelEdit));
});
router.get('/racks/:id/versions', requireRole('view'), async (req, res) => {
  res.json(await versions(id(req.params.id)));
});
router.post('/racks/:id/restore', requireRole('edit'), async (req, res) => {
  const body = parse(z.object({ version: z.number().int().min(1), expectedVersion: z.number().int().min(1) }).strict(), req.body);
  res.json(await restoreRack(id(req.params.id), body.version, body.expectedVersion, actor(req)));
});
router.post('/racks/:id/lock', requireRole('edit'), async (req, res) => {
  const body = parse(z.object({ expectedVersion: z.number().int().min(1) }).strict(), req.body);
  const view = await lockRack(id(req.params.id), body.expectedVersion, actor(req));
  await lockNotice(req, view, true);
  res.json(view);
});
router.post('/racks/:id/unlock', requireRole('manage'), async (req, res) => {
  const view = await unlockRack(id(req.params.id));
  await lockNotice(req, view, false);
  res.json(view);
});

/** The notification feed hears about lock changes (TOD-034); a failed notice never fails the lock. */
async function lockNotice(req: Request, view: Awaited<ReturnType<typeof unlockRack>>, locked: boolean) {
  const p = req.principal;
  if (!p) return;
  await notifyRackLock(getDb(), { id: view.id, name: view.doc.rack.name || 'Rack', jobName: view.job?.name ?? view.project.name ?? null }, locked, { id: p.userId, name: p.name })
    .catch((err) => console.error('Rack Builder: lock notice failed', err instanceof Error ? err.message.slice(0, 200) : ''));
}

const base = (req: Request) => env().APP_URL ?? `${req.protocol}://${req.get('x-forwarded-host') ?? req.get('host')}`;
router.get('/racks/:id/print.pdf', requireRole('view'), async (req, res) => {
  const copy = req.query.copy === 'office' ? 'office' : 'technician';
  // Prices are business finances: the office copy is for Rack Builder managers only (checked here, not just hidden).
  if (copy === 'office' && actor(req).role !== 'admin') throw new InputError('The office copy with prices is for managers. Print the technician copy.', 403);
  const version = req.query.version === undefined ? undefined : parse(z.coerce.number().int().min(1), req.query.version);
  const view = await getRack(id(req.params.id), version);
  let prices: Map<string, number | null> | undefined;
  if (copy === 'office') {
    const ids = view.specs.filter((s) => !s.missing).map((s) => s.id);
    const rows = ids.length ? await db.select({ id: devices.id, msrp: devices.msrp }).from(devices).where(inArray(devices.id, ids)) : [];
    prices = new Map(rows.map((r) => [r.id, r.msrp]));
  }
  const bytes = await renderRackPdf({
    doc: view.doc, specs: view.specs, wiring: view.wiring, totals: view.totals, checks: view.checks, job: view.job, clientName: view.project.clientName,
    locked: view.viewingVersion === view.version ? view.locked : null, version: view.viewingVersion, printedAt: new Date(), copy, prices,
    qrUrl: `${base(req)}/rack-builder/${view.job ? `jobs/${view.job.id}` : `racks/${view.id}`}`,
  });
  const name = `${(view.job?.name ?? view.project.name)}-${view.doc.rack.name}`.replace(/[^a-z0-9_-]+/gi, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'rack';
  res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${name}-${copy}.pdf"`,
    'Content-Length': String(bytes.length), 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
  res.send(Buffer.from(bytes));
});

export default router;
