import { Router } from 'express';
import { z } from 'zod';
import { env } from '../../env';
import { renderMediaBoxLabels } from '../lib/media-box-labels';
import { currentPrincipal } from '../../access/middleware';
import { parseBody } from '../../lib/http';
import { db } from '../db';
import { requireRole } from '../lib/auth';
import { id, parse } from '../lib/proposal-common';
import { mediaBoxLibrary } from '../lib/media-box-library';
import {
  changeLock, changeMediaBox, copyBox, getMediaBox, listMediaBoxes, mediaBoxHistory,
  newBox, restoreBox, saveBox, version,
} from '../lib/media-boxes';

const router = Router();
const job = z.strictObject({ jobId: z.string().uuid().optional() });
router.use((_req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });

// @mcp rackbuilder_media_boxes
router.get('/', requireRole('view'), async (req, res) => {
  const { jobId, q } = parse(job.extend({ q: z.string().trim().max(100).optional() }), req.query);
  res.json(await listMediaBoxes(db, jobId, q));
});
// @mcp rackbuilder_media_box_library
router.get('/library', requireRole('view'), async (req, res) => {
  res.json(await mediaBoxLibrary(db, currentPrincipal(req), parse(job, req.query).jobId));
});
// @mcp rackbuilder_media_box_get
router.get('/:id', requireRole('view'), async (req, res) => {
  const number = req.query.version === undefined ? undefined : parse(z.coerce.number().pipe(version), req.query.version);
  res.json(await getMediaBox(db, id(req.params.id), number));
});
// @mcp rackbuilder_media_box_get
router.get('/:id/versions', requireRole('view'), async (req, res) => {
  res.json(await mediaBoxHistory(db, id(req.params.id)));
});
// @mcp rackbuilder_media_box_get
router.get('/:id/labels.pdf', requireRole('view'), async (req, res) => {
  const number = req.query.version === undefined ? undefined : parse(z.coerce.number().pipe(version), req.query.version);
  const view = await getMediaBox(db, id(req.params.id), number);
  const bytes = await renderMediaBoxLabels(view, env().APP_URL ?? 'https://os.protechaudiovideo.com');
  res.set({
    'Content-Type': 'application/pdf',
    'Content-Disposition': 'inline; filename="media-box-' + view.id + '-v' + view.viewingVersion + '-labels.pdf"',
    'X-Content-Type-Options': 'nosniff',
  }).send(Buffer.from(bytes));
});
// @mcp rackbuilder_media_box_create
router.post('/', requireRole('edit'), async (req, res) => {
  res.status(201).json(await changeMediaBox(db, req, { action: 'create', input: parseBody(newBox, req) }));
});
// @mcp rackbuilder_media_box_save
router.put('/:id', requireRole('edit'), async (req, res) => {
  res.json(await changeMediaBox(db, req, { action: 'save', id: id(req.params.id), input: parseBody(saveBox, req) }));
});
// @mcp rackbuilder_media_box_restore
router.post('/:id/restore', requireRole('edit'), async (req, res) => {
  res.json(await changeMediaBox(db, req, { action: 'restore', id: id(req.params.id), input: parseBody(restoreBox, req) }));
});
// @mcp rackbuilder_media_box_duplicate
router.post('/:id/duplicate', requireRole('edit'), async (req, res) => {
  res.status(201).json(await changeMediaBox(db, req, { action: 'duplicate', id: id(req.params.id), input: parseBody(copyBox, req) }));
});
// @mcp rackbuilder_media_box_lock
router.post('/:id/lock', requireRole('edit'), async (req, res) => {
  res.json(await changeMediaBox(db, req, { action: 'lock', id: id(req.params.id), input: parseBody(changeLock, req) }));
});
// @mcp rackbuilder_media_box_unlock
router.post('/:id/unlock', requireRole('manage'), async (req, res) => {
  res.json(await changeMediaBox(db, req, { action: 'unlock', id: id(req.params.id), input: parseBody(changeLock, req) }));
});
export default router;
