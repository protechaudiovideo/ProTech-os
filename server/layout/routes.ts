// Layout REST, mounted at /api/layout (D-49; docs/features/layout.md). Access is checked on the server for every
// route: view = open plans read-only and export; edit = create, draw, upload; manage = delete plans. Nothing here
// sends anything outside ProTech OS.
//   GET    /home?q=                         plans grouped by job
//   GET    /jobs?q=                         job picker (Rack Builder's job search)
//   GET    /jobs/:coreProjectId             a job and its plans;  POST /jobs/:coreProjectId/plans {name?}  new plan
//   GET    /plans/:id                       the plan: document, version, PDFs, job
//   PUT    /plans/:id {expectedVersion, doc}  save; 409 {code: 'stale', current} when someone saved since
//   PATCH  /plans/:id {name}                rename;  DELETE /plans/:id  (manage)
//   GET    /plans/:id/revisions             saved opening revisions for recovery
//   POST   /plans/:id/save-as               copy a saved revision or unsaved edits into a draft
//   POST   /plans/:id/folder                move a plan within its project
//   POST   /plans/:id/make-current          preview a switch or issue the reviewed drawing
//   POST   /plans/:id/duplicate             copy the saved drawing and its floor PDFs to a new plan on this job
//   POST   /plans/:id/files {name, size, contentType, pageCount}  how to send a PDF (through the server, or to Blob)
//   PUT    /plans/:id/files/:fileId/content  small PDFs;  POST /plans/:id/files/:fileId/complete  big PDFs
//   DELETE /plans/:id/files/:fileId         give up an upload or remove an unused PDF
//   GET    /plans/:id/files/:fileId/content the PDF
import { Router, raw, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { LAYOUT_SERVER_UPLOAD_BYTES, type PlanView } from '@shared/layout/types';
import type { Db } from '../db';
import { notFound, parseBody, uuidParam } from '../lib/http';
import { currentPrincipal, requireModule } from '../access/middleware';
import { audit } from '../core/audit';
import { getStorage } from '../platform/files';
import { searchJobs } from '../rackbuilder/lib/job-link';
import {
  completeUpload, createPlan, deleteFile, deletePlan, duplicatePlan, home, inspectPlan, openPlan, planUpload, plansForJob, receiveUpload, renamePlan, savePlan, sendFile,
  StaleSaveError, filePlan, makeCurrent, revisions,
} from './service';

import { fileFields, issueFields, saveAsFields } from './versions';
import { planPhotosRouter, canSeePhotos } from './photos';
import { equipmentRouter } from './equipment';
import './tools';
import './equipment-tools';

const MODULE = 'layout';
/** Local and test storage have no request limit; on Vercel the server takes at most 4 MB (bigger PDFs go to Blob). */
const LOCAL_UPLOAD_LIMIT = 256 * 1024 * 1024;
const smallBody = raw({ type: () => true, limit: LAYOUT_SERVER_UPLOAD_BYTES + 1 });
const localBody = raw({ type: () => true, limit: LOCAL_UPLOAD_LIMIT });

const view = requireModule(MODULE, 'view');
const edit = requireModule(MODULE, 'edit');
const manage = requireModule(MODULE, 'manage');
const param = (req: Request, name: string) => {
  const v = uuidParam.safeParse(req.params[name]);
  if (!v.success) throw notFound();
  return v.data;
};
const query = (v: unknown) => (typeof v === 'string' && v.length <= 100 ? v : undefined);

function visiblePlan(req: Request, plan: PlanView) {
  if (!canSeePhotos(currentPrincipal(req))) for (const d of plan.doc.devices) delete d.photoIds;
  return plan;
}

export function layoutRoutes(db: Db) {
  const r = Router();
  r.use(view);
  r.use(planPhotosRouter(db));
  r.use(equipmentRouter(db));

  // @mcp layout_list_plans
  r.get('/home', async (req, res) => {
    res.json(await home(db, query(req.query.q)));
  });
  // @mcp layout_find_jobs
  r.get('/jobs', async (req, res) => {
    res.json(await searchJobs(query(req.query.q)));
  });
  // @mcp layout_list_plans
  r.get('/jobs/:coreProjectId', async (req, res) => {
    res.json(await plansForJob(db, param(req, 'coreProjectId')));
  });
  // @mcp layout_create_plan
  r.post('/jobs/:coreProjectId/plans', edit, async (req, res) => {
    const body = parseBody(z.object({ name: z.string().max(120).optional() }).strict(), req);
    const plan = await createPlan(db, currentPrincipal(req), param(req, 'coreProjectId'), body);
    await audit(db, req, { module: MODULE, action: 'layout.plan_created', entity: 'layout_plan', entityId: plan.id, after: { name: plan.name, jobId: plan.job?.id } });
    res.status(201).json(plan);
  });

  // @mcp layout_get_plan
  r.get('/plans/:id', async (req, res) => {
    res.json(visiblePlan(req, await openPlan(db, param(req, 'id'))));
  });
  // @mcp layout_edit_item
  r.put('/plans/:id', edit, async (req, res) => {
    const body = parseBody(z.object({ expectedVersion: z.number().int().min(1), openingVersion: z.number().int().min(1).optional(), doc: z.unknown() }).strict(), req);
    try {
      res.json(await savePlan(db, currentPrincipal(req), param(req, 'id'), body.expectedVersion, body.doc, body.openingVersion));
    } catch (err) {
      if (err instanceof StaleSaveError) return void res.status(409).json({ error: err.message, code: err.code, current: err.current });
      throw err;
    }
  });
  // @mcp layout_rename_plan
  r.patch('/plans/:id', edit, async (req, res) => {
    const body = parseBody(z.object({ name: z.string().trim().min(1, 'The plan needs a name.').max(120) }).strict(), req);
    res.json(await renamePlan(db, currentPrincipal(req), param(req, 'id'), body.name));
  });
  // @mcp layout_duplicate_plan
  r.post('/plans/:id/duplicate', edit, async (req, res) => {
    parseBody(z.strictObject({}), req);
    const copy = await duplicatePlan(db, req, currentPrincipal(req), param(req, 'id'));
    res.status(201).json(visiblePlan(req, await inspectPlan(db, copy.id)));
  });
  // @mcp layout_plan_revisions
  r.get('/plans/:id/revisions', async (req, res) => {
    res.json(await revisions(db, param(req, 'id')));
  });
  // @mcp layout_save_as
  r.post('/plans/:id/save-as', edit, async (req, res) => {
    const body = parseBody(z.strictObject({ ...saveAsFields, doc: z.unknown().optional() }), req);
    try {
      const copy = await duplicatePlan(db, req, currentPrincipal(req), param(req, 'id'), body);
      res.status(copy.created ? 201 : 200).json(visiblePlan(req, await inspectPlan(db, copy.id)));
    } catch (err) {
      if (err instanceof StaleSaveError) return void res.status(409).json({ error: err.message, code: err.code, current: err.current });
      throw err;
    }
  });
  // @mcp layout_file_plan
  r.post('/plans/:id/folder', edit, async (req, res) => {
    const body = parseBody(z.strictObject(fileFields), req);
    res.json(await filePlan(db, req, param(req, 'id'), body.expectedVersion, body.folder, body.expectedFolder));
  });
  // @mcp layout_make_current
  r.post('/plans/:id/make-current', edit, async (req, res) => {
    const body = parseBody(z.strictObject(issueFields), req);
    res.json(await makeCurrent(db, req, currentPrincipal(req), param(req, 'id'), body));
  });
  // @mcp layout_delete_plan
  r.delete('/plans/:id', manage, async (req, res) => {
    await deletePlan(db, req, param(req, 'id'));
    res.status(204).end();
  });

  r.post('/plans/:id/files', edit, async (req, res) => {
    const body = parseBody(z.object({
      name: z.string().min(1).max(300), size: z.number().int().min(0), contentType: z.string().max(200), pageCount: z.number().int().min(1).max(2000),
    }).strict(), req);
    res.status(201).json(await planUpload(db, currentPrincipal(req), param(req, 'id'), body));
  });
  r.put('/plans/:id/files/:fileId/content', edit,
    (req: Request, res: Response, next: NextFunction) => (getStorage().kind === 'local' ? localBody : smallBody)(req, res, next),
    async (req, res) => {
      const data = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      res.json(await receiveUpload(db, currentPrincipal(req), param(req, 'id'), param(req, 'fileId'), data));
    });
  r.post('/plans/:id/files/:fileId/complete', edit, async (req, res) => {
    res.json(await completeUpload(db, currentPrincipal(req), param(req, 'id'), param(req, 'fileId')));
  });
  r.delete('/plans/:id/files/:fileId', edit, async (req, res) => {
    await deleteFile(db, currentPrincipal(req), param(req, 'id'), param(req, 'fileId'));
    res.status(204).end();
  });
  r.get('/plans/:id/files/:fileId/content', async (req, res) => {
    await sendFile(db, res, param(req, 'id'), param(req, 'fileId'));
  });

  return r;
}
