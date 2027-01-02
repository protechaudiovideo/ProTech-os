// Private, read-only source documents and a separate session drawing layer.
// Mounted at /api/jobs/:jobId/working-sessions/:sessionId/views.
import { Router, type Request } from 'express';
import { z } from 'zod';
import type { ViewIndex, ViewKey, ViewSync } from '@shared/connect-views';
import { currentPrincipal } from '../access/middleware';
import { loadPrincipal } from '../access/permissions';
import type { Db } from '../db';
import { badRequest, conflict, forbidden, notFound, parseBody, uuidParam } from '../lib/http';
import { getStorage } from '../platform/files';
import { eligible, isLive, requireDesktop, requireSession } from './access';
import { addStroke, listCopies, readBoard, roster, saveCopy, savedCopy, savedPage, syncPresence, undoStroke } from './views-board';
import { currentPage, documents, floorContent, floorFile, sameRef, syncSources, viewAccess } from './views-sources';

export { viewSources } from './views-sources';

const id = z.string().regex(/^[A-Za-z0-9_.:-]{1,100}$/);
const keyInput = z.strictObject({
  kind: z.enum(['layout', 'proposal']), id, version: z.int().nonnegative(), pageId: id,
});
const keyQuery = keyInput.extend({ version: z.string().regex(/^\d+$/).transform(Number).pipe(z.int().nonnegative()) });
const coordinate = z.number().min(0).max(1);
const point = z.strictObject({ x: coordinate, y: coordinate });
const syncInput = z.strictObject({
  view: keyInput.extend({
    ...point.shape, roomId: id.nullable(), zoom: z.number().min(0.1).max(32),
  }),
  pointer: point.nullable(), followingId: uuidParam.nullable().optional(),
  showId: uuidParam.optional(), knownVersion: z.int().nonnegative().optional(),
});
const strokeInput = z.strictObject({
  key: keyInput, requestId: uuidParam, points: z.array(point).min(2).max(2048),
});
const undoInput = z.strictObject({ key: keyInput, strokeId: uuidParam });
const copyInput = z.strictObject({ key: keyInput, requestId: uuidParam, expectedVersion: z.int().nonnegative() });

async function index(db: Db, req: Request): Promise<ViewIndex> {
  const { session, principal } = await requireSession(db, req, 'history');
  const { id, jobId } = session;
  const live = isLive(session);
  const refs = session.sources.filter(source => viewAccess(principal, source.kind));
  const [docs, members] = await Promise.all([documents(db, jobId, principal, refs), roster(db, id)]);
  const copies = await listCopies(db, id, members, docs.map(d => d.ref));
  const sources: ViewIndex['sources'] = [];
  for (const doc of docs) {
    if (live && doc.current) {
      if (doc.pages.length) sources.push({ ...doc.source, pages: doc.pages });
      continue;
    }
    // A review copy can outlive a meeting or an edit to the approved source.
    // Older sessions never acquire newer pages or a newer revision.
    const saved = copies.items.filter(copy => sameRef(copy.key, doc.ref)).map(c => copies.pages.get(c.id)!);
    if (!saved.length) continue;
    const pages = [...new Map(saved.map(s => [s.page.id, s.page])).values()];
    sources.push({ ...saved[0].source, canSave: false, readOnly: true, pages });
  }
  return {
    me: members.people.get(principal.userId)!, userId: principal.userId, live,
    sources, copies: copies.items, stale: docs.length !== refs.length || docs.some(s => !s.current),
  };
}

async function pageFor(db: Db, req: Request) {
  const { session, principal } = await requireSession(db, req, 'history');
  const parsed = keyQuery.safeParse(req.query);
  if (!parsed.success) throw badRequest('Choose a valid page and revision.');
  const key = parsed.data;
  const selected = session.sources.filter(ref => sameRef(ref, key));
  const sources = await documents(db, session.jobId, principal, selected);
  const src = sources[0];
  if (!src) throw notFound();
  if (isLive(session) && src.current) return { key, ...currentPage(sources, key) };
  const saved = await savedPage(db, session.id, key);
  if (saved) return { key, ...saved, content: saved.content.kind === 'layout'
    ? floorContent(saved.content.doc, key.pageId) : saved.content };
  if (!src.current) throw conflict('The source revision changed.', 'stale');
  throw notFound();
}

// Serialize changes on this session, not the original drawing. A shared lock on
// the selected source prevents a concurrent Layout save between verification
// and writing the private overlay or copy. No calls to the Layout save path.
async function writing(tx: Db, req: Request, key: ViewKey) {
  const { session, principal } = await requireSession(tx, req, 'live', true);
  const refs = session.sources.filter(ref => sameRef(ref, key));
  const page = currentPage(await documents(tx, session.jobId, principal, refs, true), key);
  if (page.content.kind === 'layout') await floorFile(tx, key, page.content);
  return { sessionId: session.id, userId: principal.userId, page };
}

export function viewsRoutes(db: Db) {
  const r = Router({ mergeParams: true });
  r.use((req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    requireDesktop(req);
    next();
  });

  // @mcp skip Private participant and revision index for the signed-in workspace.
  r.get('/', async (req, res) => {
    res.json(await index(db, req));
  });

  // @mcp skip Requires an explicit participant and source permissions.
  r.get('/page', async (req, res) => {
    const { key, content } = await pageFor(db, req);
    if (content.kind === 'layout') await floorFile(db, key, content);
    res.json(content);
  });

  // @mcp skip Protected floor PDFs require the participant's own browser session.
  r.get('/file', async (req, res) => {
    const { key, content } = await pageFor(db, req);
    const storageKey = await floorFile(db, key, content);
    const bytes = await getStorage().get(storageKey);
    if (!bytes) throw notFound('This floor PDF is unavailable.');
    // No transferable signed URLs. Recheck after fetching a potentially large PDF.
    const latest = await loadPrincipal(db, currentPrincipal(req).userId);
    if (!eligible(latest) || !viewAccess(latest, 'layout') || latest.email !== currentPrincipal(req).email) throw notFound();
    const checked = await pageFor(db, req);
    if (storageKey !== await floorFile(db, key, checked.content)) throw notFound();
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': 'inline; filename="plan.pdf"',
      'X-Content-Type-Options': 'nosniff' });
    res.write(bytes);
    res.end();
  });

  // @mcp skip Interactive participant presence and pointers are never sent to agents.
  r.post('/sync', async (req, res) => {
    const { session, principal } = await requireSession(db, req);
    const input = parseBody(syncInput, req);
    const { kind, id, version, pageId } = input.view;
    const key = { kind, id, version, pageId };
    const [sources, members] = await Promise.all([
      syncSources(db, session.jobId, principal, session.sources, input.view), roster(db, session.id),
    ]);
    const [peers, board, copies] = await Promise.all([
      syncPresence(db, session.id, principal.userId, members, sources, input),
      readBoard(db, session.id, key, members, input.knownVersion),
      listCopies(db, session.id, members, sources, key),
    ]);
    res.json({ peers, ...board, copies: copies.items } satisfies ViewSync);
  });

  // @mcp skip Human-authored marks stay on a private interactive overlay.
  r.post('/stroke', async (req, res) => {
    const { key, requestId, points } = parseBody(strokeInput, req);
    const id = await db.transaction(async tx => {
      const { sessionId, userId } = await writing(tx, req, key);
      return addStroke(tx, sessionId, userId, key, requestId, points);
    });
    res.json({ ok: true, id });
  });

  // @mcp skip Only the signed-in author can undo a private mark.
  r.post('/undo', async (req, res) => {
    const { key, strokeId } = parseBody(undoInput, req);
    const id = await db.transaction(async tx => {
      const { sessionId, userId } = await writing(tx, req, key);
      return undoStroke(tx, sessionId, userId, key, strokeId);
    });
    res.json({ ok: true, id });
  });

  // @mcp skip Saving a private review copy requires an editor to check the displayed marks.
  r.post('/copy', async (req, res) => {
    const { key, requestId, expectedVersion } = parseBody(copyInput, req);
    const id = await db.transaction(async tx => {
      const { sessionId, userId, page } = await writing(tx, req, key);
      if (!page.source.canSave) throw forbidden('Only an editor can save a review copy.');
      return saveCopy(tx, sessionId, userId, key, await roster(tx, sessionId), requestId, expectedVersion, page);
    });
    res.json({ ok: true, id });
  });

  // @mcp skip Review copies require current membership and original source access.
  r.get('/copies/:id', async (req, res) => {
    const { session, principal } = await requireSession(db, req, 'history');
    const id = uuidParam.safeParse(req.params.id);
    if (!id.success) throw notFound();
    const [sources, members] = await Promise.all([
      documents(db, session.jobId, principal, session.sources), roster(db, session.id),
    ]);
    res.json(await savedCopy(db, session.id, members, sources, id.data));
  });
  return r;
}
