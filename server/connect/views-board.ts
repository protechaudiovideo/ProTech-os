import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import type {
  SavedView, ViewCopy, ViewKey, ViewPage, ViewPeer, ViewPerson, ViewPoint, ViewRef, ViewSource, ViewStroke, ViewSyncInput, Viewport,
} from '@shared/connect-views';
import { connectMembers, roles, users } from '@shared/schema';
import { connectPresence as presence, connectReviewCopies as copies, connectStrokes as strokes,
  type ReviewPage } from '@shared/schema/connect-views';
import { canSignIn } from '../auth/invite-acceptance';
import type { Db } from '../db';
import { badRequest, conflict, forbidden, notFound } from '../lib/http';
import { allowedEmail, connectAudit } from './access';
import { floorFile, samePage, sameRef, type Source } from './views-sources';

export async function roster(db: Db, sessionId: string) {
  // Include past authors in the palette so revoking a participant cannot
  // relabel someone else's strokes. Only current members can share presence.
  const permitted = (module: 'layout' | 'proposals' | 'crm') => sql<boolean>`(${roles.isAdmin} or coalesce(
    (select level from core.user_permission_overrides where user_id=${users.id} and module=${module}),
    (select level from core.role_permissions where role_id=${users.roleId} and module=${module}), 'none') <> 'none')`;
  const members = await db.select({
    userId: users.id, name: users.name, isActive: users.isActive,
    authMethod: users.authMethod, inviteAcceptedAt: users.inviteAcceptedAt,
    crm: permitted('crm'), layout: permitted('layout'), proposal: permitted('proposals'),
    email: users.email, invitedEmail: connectMembers.email, revoked: connectMembers.revokedAt,
  }).from(connectMembers).innerJoin(users, eq(users.id, connectMembers.userId)).innerJoin(roles, eq(roles.id, users.roleId))
    .where(eq(connectMembers.sessionId, sessionId)).orderBy(connectMembers.role, connectMembers.userId);
  const active = new Map<string, { layout: boolean; proposal: boolean }>();
  const people = new Map<string, ViewPerson>();
  members.forEach((m, style) => {
    people.set(m.userId, { userId: m.userId, name: m.name, style });
    if (!m.revoked && m.crm && canSignIn(m) && m.invitedEmail.toLowerCase() === m.email.toLowerCase() && allowedEmail(m.email)) {
      active.set(m.userId, { layout: m.layout, proposal: m.proposal });
    }
  });
  return { active, people };
}
type Roster = Awaited<ReturnType<typeof roster>>;

export async function syncPresence(
  db: Db, sessionId: string, userId: string, members: Roster, sources: ViewRef[], input: ViewSyncInput,
) {
  const { view, pointer, showId, followingId } = input;
  if (!members.active.get(userId)?.[view.kind]) throw notFound();
  if (followingId && (followingId === userId || !members.active.has(followingId))) throw badRequest('Choose a participant.');
  // A Show offer is a snapshot, independent of the presenter's next move.
  // A retry neither moves that snapshot nor extends the offer.
  const newOffer = sql`excluded.show_id is not null and excluded.show_id is distinct from ${presence.showId}`;
  await db.insert(presence).values({
    sessionId, userId, viewport: view, pointer, followingId, showId,
    showView: showId ? view : null, shownAt: showId ? sql`clock_timestamp()` : null,
  }).onConflictDoUpdate({
    target: [presence.sessionId, presence.userId],
    set: {
      viewport: view, pointer, followingId: followingId ?? null, seenAt: sql`clock_timestamp()`,
      showId: sql`case when ${newOffer} then excluded.show_id else ${presence.showId} end`,
      showView: sql`case when ${newOffer} then excluded.show_view else ${presence.showView} end`,
      shownAt: sql`case when ${newOffer} then excluded.shown_at else ${presence.shownAt} end`,
    },
  });

  const others = await db.select({
    userId: presence.userId, view: presence.viewport, followingId: presence.followingId,
    showId: presence.showId, showView: presence.showView, pointer: presence.pointer,
    fresh: sql<boolean>`${presence.seenAt} > clock_timestamp() - interval '2 seconds'`,
    offered: sql<boolean>`${presence.shownAt} > clock_timestamp() - interval '60 seconds'`,
  }).from(presence).where(and(eq(presence.sessionId, sessionId), sql`${presence.userId} <> ${userId}`,
    sql`${presence.seenAt} > clock_timestamp() - interval '10 seconds'`));
  const visible = (id: string, v: Viewport) => members.active.get(id)?.[v.kind] && sources.some(s => sameRef(s, v));
  const peers: ViewPeer[] = [];
  for (const row of others) {
    if (!visible(row.userId, row.view)) continue;
    const offer = row.offered && row.showView && visible(row.userId, row.showView);
    peers.push({
      ...members.people.get(row.userId)!, view: row.view,
      followingId: row.followingId && members.active.has(row.followingId) ? row.followingId : null,
      pointer: row.fresh && samePage(row.view, view) ? row.pointer : null,
      showId: offer ? row.showId : null, showView: offer ? row.showView : null,
    });
  }
  return peers;
}

type Board = { version: number; strokes?: ViewStroke[] };

/** One MVCC snapshot gives consistent marks and version even if two people
 * submit together. Unchanged polls never transmit the point arrays. */
export async function readBoard(db: Db, sessionId: string, key: ViewKey, members: Roster, knownVersion?: number): Promise<Board> {
  const where = sql`session_id=${sessionId} and page_key=${JSON.stringify(key)}::jsonb`;
  const [row] = (await db.execute<{ version: number; marks: { id: string; userId: string; points: ViewPoint[] }[] | null }>(sql`
    select version, case when version <> ${knownVersion ?? -1} then (
      select coalesce(jsonb_agg(jsonb_build_object('id', id, 'userId', user_id, 'points', points)
        order by created_at, id), '[]'::jsonb)
      from core.connect_strokes where ${where} and undone_at is null
    ) end as marks
    from (select (count(*) + count(undone_at))::int as version from core.connect_strokes where ${where}) b
  `)).rows;
  if (!row.marks) return { version: row.version };
  return { version: row.version, strokes: row.marks.map(mark => ({ ...members.people.get(mark.userId)!, ...mark })) };
}

export async function listCopies(db: Db, sessionId: string, members: Roster, sources: ViewRef[], key?: ViewKey) {
  const records = await db.select({
    id: copies.id, key: copies.pageKey, userId: copies.userId, createdAt: copies.createdAt, version: copies.version,
    source: key ? sql<null>`null` : sql<ViewSource>`${copies.sourcePage}->'source'`,
    page: key ? sql<null>`null` : sql<ViewPage>`${copies.sourcePage}->'page'`,
  }).from(copies).where(and(eq(copies.sessionId, sessionId),
    // In a live poll the page itself has already been checked. In the
    // history index, exclude a sheet when its original PDF was removed.
    key ? eq(copies.pageKey, key) : sql`(${copies.pageKey}->>'kind'='proposal' or exists (
      select from layout.plan_files f where f.id::text=${copies.sourcePage}#>>'{content,doc,floors,0,fileId}'
        and f.plan_id::text=${copies.pageKey}->>'id' and f.status='ready'
    ))`)).orderBy(desc(copies.createdAt));
  const pages = new Map<string, { page: ViewPage; source: ViewSource }>();
  const items: ViewCopy[] = [];
  for (const row of records) {
    if (!sources.some(s => sameRef(s, row.key))) continue;
    if (row.page && row.source) pages.set(row.id, { page: row.page, source: row.source });
    items.push({
      ...members.people.get(row.userId)!, id: row.id, key: row.key,
      createdAt: row.createdAt.toISOString(), version: row.version,
    });
  }
  return { pages, items };
}

export async function savedCopy(db: Db, sessionId: string, members: Roster, sources: Source[], id: string): Promise<SavedView> {
  const [row] = await db.select().from(copies).where(and(eq(copies.sessionId, sessionId), eq(copies.id, id)));
  if (!row || !sources.some(s => sameRef(s.ref, row.pageKey))) throw notFound();
  if (row.pageKey.kind === 'layout') await floorFile(db, row.pageKey, row.sourcePage.content);
  return {
    ...members.people.get(row.userId)!, id, key: row.pageKey, createdAt: row.createdAt.toISOString(),
    version: row.version, strokes: row.strokes,
  };
}

export async function savedPage(db: Db, sessionId: string, key: ViewKey) {
  const [row] = await db.select({ page: copies.sourcePage }).from(copies)
    .where(and(eq(copies.sessionId, sessionId), eq(copies.pageKey, key))).orderBy(desc(copies.createdAt)).limit(1);
  return row?.page;
}

export async function addStroke(
  db: Db, sessionId: string, userId: string, key: ViewKey, requestId: string, points: ViewPoint[],
) {
  const [previous] = await db.select().from(strokes)
    .where(and(eq(strokes.sessionId, sessionId), eq(strokes.userId, userId), eq(strokes.requestId, requestId)));
  if (previous) {
    if (previous.undoneAt && samePage(previous.pageKey, key)) return previous.id;
    if (!samePage(previous.pageKey, key) || previous.points.length !== points.length ||
        points.some(({ x, y }, i) => x !== previous.points[i].x || y !== previous.points[i].y)) {
      throw conflict('That drawing request has already been used.', 'request_conflict');
    }
    return previous.id;
  }
  // Bound reconnect payloads even if long drags are repeatedly submitted.
  const [size] = await db.select({
    count: sql<number>`count(*)::int`,
    points: sql<number>`coalesce(sum(jsonb_array_length(${strokes.points})),0)::int`,
  }).from(strokes).where(and(eq(strokes.sessionId, sessionId), eq(strokes.pageKey, key), isNull(strokes.undoneAt)));
  if (size.count >= 1000 || size.points + points.length > 50000) {
    throw conflict('This sheet is full. Save a review copy and start a new session.');
  }
  const [result] = await db.insert(strokes).values({ sessionId, userId, requestId, pageKey: key, points }).returning({ id: strokes.id });
  await connectAudit(db, sessionId, userId, 'stroke_added', { strokeId: result.id });
  return result.id;
}

export async function undoStroke(db: Db, sessionId: string, userId: string, key: ViewKey, id: string) {
  const [existing] = await db.select({ author: strokes.userId, undone: strokes.undoneAt }).from(strokes)
    .where(and(eq(strokes.id, id), eq(strokes.sessionId, sessionId), eq(strokes.pageKey, key)));
  if (!existing) throw notFound();
  if (existing.author !== userId) throw forbidden('You can undo only your own marks.');
  if (existing.undone) return id;
  await db.update(strokes).set({ undoneAt: new Date(), points: [] }).where(eq(strokes.id, id));
  await connectAudit(db, sessionId, userId, 'stroke_undone', { strokeId: id });
  return id;
}

export async function saveCopy(
  db: Db, sessionId: string, userId: string, key: ViewKey, members: Roster,
  requestId: string, expectedVersion: number, sourcePage: ReviewPage,
) {
  const [previous] = await db.select({ id: copies.id, key: copies.pageKey, version: copies.version })
    .from(copies).where(and(eq(copies.sessionId, sessionId), eq(copies.userId, userId), eq(copies.requestId, requestId)));
  if (previous) {
    if (!samePage(previous.key, key) || previous.version !== expectedVersion) {
      throw conflict('That review request has already been used.', 'request_conflict');
    }
    return previous.id;
  }
  const board = await readBoard(db, sessionId, key, members);
  if (board.version !== expectedVersion) throw conflict('The marks changed. Check the latest sheet before saving.', 'stale');
  if (!board.strokes?.length) throw badRequest('Draw a mark before saving a private copy.');
  const [result] = await db.insert(copies).values({
    sessionId, userId, pageKey: key, requestId, version: board.version, sourcePage, strokes: board.strokes,
  }).returning({ id: copies.id });
  await connectAudit(db, sessionId, userId, 'review_copy_saved', { copyId: result.id, sourceVersion: key.version });
  return result.id;
}
