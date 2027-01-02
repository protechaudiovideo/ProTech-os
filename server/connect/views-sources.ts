import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { atLeast } from '@shared/modules';
import type { ViewContent, ViewKey, ViewPage, ViewRef, ViewSource, Viewport } from '@shared/connect-views';
import type { ReviewPage } from '@shared/schema/connect-views';
import type { PlanDoc } from '@shared/layout/types';
import { layoutPlanFiles, layoutPlans } from '@shared/schema/layout';
import type { QuoteContent } from '@shared/proposals/schemas';
import { isLineIncluded } from '@shared/proposals/calc';
import { QUOTE_STATUS_LABELS, type QuoteStatus } from '@shared/proposals/constants';
import type { Principal } from '../access/permissions';
import type { Db } from '../db';
import { conflict, notFound } from '../lib/http';
import { PROTECH_TENANT } from '../proposals/services/tenants';

export function sameRef(a: ViewRef, b: ViewRef) {
  return a.kind === b.kind && a.id === b.id && a.version === b.version;
}

export function samePage(a: ViewKey, b: ViewKey) {
  return sameRef(a, b) && a.pageId === b.pageId;
}

export function viewAccess(p: Principal, kind: ViewRef['kind'], required: 'edit' | 'view' = 'view') {
  const module = kind === 'proposal' ? 'proposals' : 'layout';
  return p.via === 'session' && atLeast(p.access[module] ?? 'none', required);
}

type Proposal = {
  id: string; name: string; number: string; version: number; revision: number;
  status: QuoteStatus; current: boolean; content: string | null;
};

// Resolve the opportunity or accepted proposal's exact job. A customer match
// cannot establish it. Conflicting project and handoff links fail closed.
async function proposals(db: Db, jobId: string, ids?: string[], lock = false) {
  return (await db.execute<Proposal>(sql`
    select q.id, o.name, q.number, q.version::float8 as version, q.rev::float8 as revision, q.status,
      ${ids ? sql`q.content` : sql`null`} as content,
      (q.status='accepted' or not exists (
        select from proposals.quotes newer where newer.opportunity_id=o.id and newer.tenant_id=q.tenant_id
        and newer.status <> 'declined' and (newer.status='accepted' or newer.version>q.version)
      )) as current
    from proposals.quotes q
    join proposals.opportunities o on o.id=q.opportunity_id and o.tenant_id=q.tenant_id and o.deleted_at is null
    join proposals.clients c on c.id=o.client_id and c.tenant_id=q.tenant_id
    join core.projects j on j.id=${jobId} and j.customer_id=c.customer_id
    left join proposals.projects p on p.quote_id=q.id and p.tenant_id=q.tenant_id
    where q.tenant_id=${PROTECH_TENANT} and q.status <> 'declined'
      and (o.core_project_id=j.id or p.core_project_id=j.id)
      and (o.core_project_id is null or o.core_project_id=j.id)
      and (p.id is null or (p.core_project_id=j.id and p.client_id=c.id and p.opportunity_id=o.id))
      and not exists (select from proposals.job_handoffs h where h.tenant_id=q.tenant_id
        and (h.quote_id=q.id or h.project_id=p.id)
        and (h.quote_id <> q.id or h.project_id is distinct from p.id or h.core_project_id is distinct from j.id))
      ${ids ? sql`and q.id in (${sql.join(ids.map(id => sql`${id}`), sql`,`)})` : sql``}
    order by q.updated_at desc, q.id
    ${lock ? sql`for share of q, o, c` : sql``}`)).rows;
}

function proposalSource(row: Proposal, p: Principal): ViewSource {
  return {
    kind: 'proposal', id: row.id, version: row.revision, name: row.name,
    label: `${row.number} · v${row.version} · ${QUOTE_STATUS_LABELS[row.status]}`,
    canSave: viewAccess(p, 'proposal', 'edit'),
  };
}

function planSource(row: { id: string; name: string; version: number }, p: Principal): ViewSource {
  return {
    kind: 'layout', id: row.id, name: row.name, version: row.version,
    label: `${row.name} · v${row.version}`, canSave: viewAccess(p, 'layout', 'edit'),
  };
}

/** Metadata for session creation. Never return raw proposal content or file keys. */
export async function viewSources(db: Db, jobId: string, p: Principal): Promise<ViewSource[]> {
  const [quotes, plans] = await Promise.all([
    viewAccess(p, 'proposal') ? proposals(db, jobId) : [],
    viewAccess(p, 'layout') ? db.select({ id: layoutPlans.id, name: layoutPlans.name, version: layoutPlans.version })
      .from(layoutPlans).where(and(eq(layoutPlans.coreProjectId, jobId), isNull(layoutPlans.deletedAt), eq(layoutPlans.status, 'current'),
        sql`jsonb_array_length(${layoutPlans.doc}->'floors') > 0`))
      .orderBy(desc(layoutPlans.updatedAt)) : [],
  ]);
  return [
    ...quotes.filter(q => q.current).map(q => proposalSource(q, p)),
    ...plans.map(plan => planSource(plan, p)),
  ];
}

type ProposalPage = Extract<ViewContent, { kind: 'proposal' }>;

/** Fixed page boundaries make room and sheet references independent of screen size.
 * Only the reviewed scope, model, description and quantity leave Proposals. */
function proposalPages(raw: string): Omit<ReviewPage, 'source'>[] {
  let content: QuoteContent;
  try { content = JSON.parse(raw); } catch { return []; }
  if (!content || !Array.isArray(content.lines)) return [];
  const pages: Omit<ReviewPage, 'source'>[] = [];
  const scope = [content.summary, content.scope,
    content.assumptions && `Assumptions\n${content.assumptions}`, content.exclusions && `Exclusions\n${content.exclusions}`]
    .filter(Boolean).join('\n\n');
  for (let i = 0; i < scope.length; i += 5000) {
    pages.push({
      page: { id: `scope-${i / 5000}`, name: i ? `Scope (${i / 5000 + 1})` : 'Scope', rooms: [] },
      content: { kind: 'proposal', scope: scope.slice(i, i + 5000), items: [] },
    });
  }
  const groups = new Map<string, ProposalPage['items']>();
  for (const line of content.lines) {
    if (!isLineIncluded(line) || (line.kind && line.kind !== 'equipment')) continue;
    const room = line.location?.trim() || 'General';
    const items = groups.get(room) ?? [];
    items.push({
      model: line.model || line.sku || line.name,
      description: [line.name, line.description].filter(Boolean).join(' · '),
      quantity: line.quantity,
    });
    groups.set(room, items);
  }
  let n = 0;
  for (const [name, items] of groups) {
    const id = `room-${n++}`;
    for (let i = 0; i < items.length; i += 60) {
      pages.push({
        page: { id: `${id}-${i / 60}`, name: i ? `${name} (${i / 60 + 1})` : name, rooms: [{ id, name }] },
        content: { kind: 'proposal', scope: '', items: items.slice(i, i + 60) },
      });
    }
  }
  return pages;
}

function floorPages(doc: PlanDoc): ViewPage[] {
  return doc.floors.map(floor => ({
    id: floor.id, name: floor.name,
    rooms: doc.rooms.filter(room => room.floorId === floor.id).map(({ id, name }) => ({ id, name })),
  }));
}

export function floorContent(doc: PlanDoc, pageId: string): ViewContent {
  const onFloor = (item: { floorId: string }) => item.floorId === pageId;
  return { kind: 'layout', doc: {
    ...doc, floors: doc.floors.filter(f => f.id === pageId),
    rooms: doc.rooms.filter(onFloor), cables: doc.cables.filter(onFloor),
    // Participant access to the drawing never grants access to other project
    // modules. Persist only drawing fields in a private review snapshot.
    devices: doc.devices.filter(onFloor).map(({ id, floorId, type, x, y, rot, size, stretchX, stretchY, label, wireLabel, status, flagged }) =>
      ({ id, floorId, type, x, y, rot, size, stretchX, stretchY, label, wireLabel, status, flagged })),
  } };
}

export interface Source {
  ref: ViewRef;
  source: ViewSource;
  current: boolean;
  pages: ViewPage[];
  read: (pageId: string) => ViewContent | undefined;
}

/** Always re-resolve the selected record against both the caller and the CRM
 * job. A newer save can expose an existing private copy, never a new source. */
export async function documents(db: Db, jobId: string, p: Principal, refs: ViewRef[], lock = false): Promise<Source[]> {
  const ids = (kind: ViewRef['kind']) => refs.filter(r => r.kind === kind && viewAccess(p, kind)).map(r => r.id);
  const quotes = ids('proposal');
  const plans = ids('layout');
  const layouts = db.select({ id: layoutPlans.id, name: layoutPlans.name, version: layoutPlans.version, status: layoutPlans.status, doc: layoutPlans.doc })
    .from(layoutPlans).where(and(eq(layoutPlans.coreProjectId, jobId), isNull(layoutPlans.deletedAt), inArray(layoutPlans.status, ['current', 'previous']), inArray(layoutPlans.id, plans)));
  const [quoteRows, planRows] = await Promise.all([
    quotes.length ? proposals(db, jobId, quotes, lock) : [],
    plans.length ? (lock ? layouts.for('share') : layouts) : [],
  ]);
  const out: Source[] = [];
  for (const ref of refs) {
    if (ref.kind === 'proposal') {
      const row = quoteRows.find(q => q.id === ref.id);
      if (!row) continue;
      const source = proposalSource(row, p);
      const current = row.current && sameRef(source, ref);
      const pages = current ? proposalPages(row.content!) : [];
      out.push({ ref, source, current, pages: pages.map(x => x.page), read: id => pages.find(x => x.page.id === id)?.content });
    } else {
      const row = planRows.find(plan => plan.id === ref.id);
      if (!row) continue;
      const source = planSource(row, p);
      // Superseded sheets may still own saved private reviews. Only the
      // current plan and exact version can be viewed or annotated live.
      const current = row.status === 'current' && sameRef(source, ref);
      out.push({ ref, source, current, pages: current ? floorPages(row.doc) : [], read: id => current ? floorContent(row.doc, id) : undefined });
    }
  }
  return out;
}

export function currentPage(sources: Source[], key: ViewKey): ReviewPage {
  const src = sources.find(d => sameRef(d.ref, key));
  if (!src) throw notFound();
  if (!src.current) throw conflict('This revision changed. Open a new working session for the latest version.', 'stale');
  const page = src.pages.find(page => page.id === key.pageId);
  const content = page && src.read(page.id);
  if (!page || !content) throw notFound();
  return { source: src.source, page, content };
}

/** Resolve only a ready file on the same permitted plan. Storage keys never go to the client. */
export async function floorFile(db: Db, key: ViewKey, content: ViewContent) {
  if (content.kind !== 'layout' || key.kind !== 'layout') throw notFound();
  const floor = content.doc.floors[0];
  if (!floor || floor.id !== key.pageId) throw notFound();
  const [file] = await db.select({ key: layoutPlanFiles.storageKey, pages: layoutPlanFiles.pageCount })
    .from(layoutPlanFiles).where(and(eq(layoutPlanFiles.planId, key.id),
      eq(layoutPlanFiles.id, floor.fileId), eq(layoutPlanFiles.status, 'ready')));
  if (!file || floor.pageIndex >= file.pages) throw notFound('This floor PDF is unavailable.');
  return file.key;
}

/** Poll with current permissions and metadata. Never load every plan, device
 * and proposal on every cursor movement. A peer's viewport was checked on that
 * peer's own request and is visible only while its exact revision still matches. */
export async function syncSources(db: Db, jobId: string, p: Principal, refs: ViewRef[], view: Viewport) {
  if (!viewAccess(p, view.kind) || !refs.some(ref => sameRef(ref, view))) throw notFound();
  const allowed = (await viewSources(db, jobId, p)).filter(source => refs.some(ref => sameRef(ref, source)));
  if (!allowed.some(source => sameRef(source, view))) {
    throw conflict('This revision changed. Open a new working session for the latest version.', 'stale');
  }
  if (view.kind === 'proposal') {
    const { page } = currentPage(await documents(db, jobId, p, [view]), view);
    if (view.roomId && !page.rooms.some(room => room.id === view.roomId)) throw notFound();
  } else {
    const floor = await db.execute(sql`
      select 1 from layout.plans p
      join lateral jsonb_array_elements(p.doc->'floors') f on f->>'id'=${view.pageId}
      join layout.plan_files pf on pf.plan_id=p.id and pf.id::text=f->>'fileId'
        and pf.status='ready' and pf.page_count>(f->>'pageIndex')::int
      where p.core_project_id=${jobId} and p.id=${view.id} and p.version=${view.version} and p.deleted_at is null and p.status='current'
        ${view.roomId ? sql`and exists (select from jsonb_array_elements(p.doc->'rooms') r
          where r->>'floorId'=${view.pageId} and r->>'id'=${view.roomId})` : sql``}`);
    if (!floor.rowCount) throw notFound();
  }
  return allowed;
}
