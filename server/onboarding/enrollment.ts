// Paths: assigning one snapshots its steps and the content versions published at that moment (Launchpad decision 9).
// Publishing new content never rewrites history; reassigning is an explicit choice that supersedes (never deletes)
// the old step, which keeps its evidence.
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import {
  onbAppAccess, onbApps, onbContentItems, onbContentVersions, onbDocuments, onbEnrollments, onbPeople, onbTasks, onbTemplateItems,
  onbTemplateVersions, onbTemplates, users,
} from '@shared/schema';
import { badRequest, notFound } from '../lib/http';
import { addDays, type Conn } from './common';

export async function resolveTemplate(db: Conn, templateId: string) {
  const [tpl] = await db
    .select({ id: onbTemplates.id, name: onbTemplates.name, versionId: onbTemplateVersions.id, version: onbTemplateVersions.version })
    .from(onbTemplates)
    .innerJoin(onbTemplateVersions, and(eq(onbTemplateVersions.templateId, onbTemplates.id), eq(onbTemplateVersions.status, 'published')))
    .where(eq(onbTemplates.id, templateId))
    .limit(1);
  if (!tpl) throw notFound('That path has no published version.');
  const items = await db.select().from(onbTemplateItems).where(eq(onbTemplateItems.templateVersionId, tpl.versionId)).orderBy(onbTemplateItems.phase, onbTemplateItems.sortOrder);
  return { template: tpl, items };
}

/**
 * Put a person on a path. Idempotent: one enrollment per person and path, so a second call is a no-op.
 * Contractors never get employee-only policies; retired or missing apps are skipped.
 */
export async function enrollUser(db: Conn, args: { userId: string; templateId: string; assignedBy: { userId: string | null; name: string } }) {
  const { template, items } = await resolveTemplate(db, args.templateId);
  const [person] = await db.select().from(onbPeople).where(eq(onbPeople.userId, args.userId)).limit(1);
  if (!person) throw notFound('Set up the person first.');
  const [u] = await db.select({ id: users.id }).from(users).where(eq(users.id, args.userId));
  if (!u) throw notFound('Person not found.');

  const inserted = await db
    .insert(onbEnrollments)
    .values({ userId: args.userId, templateId: template.id, templateVersionId: template.versionId, assignedById: args.assignedBy.userId, assignedByName: args.assignedBy.name })
    .onConflictDoNothing()
    .returning({ id: onbEnrollments.id });
  if (!inserted.length) return { enrollmentId: null, created: false };
  const enrollmentId = inserted[0]!.id;

  const contentKeys = [...new Set(items.map((i) => i.contentKey).filter(Boolean))] as string[];
  const appKeys = [...new Set(items.map((i) => i.appKey).filter(Boolean))] as string[];
  const docKeys = [...new Set(items.map((i) => i.documentKey).filter(Boolean))] as string[];
  const contentRows = contentKeys.length
    ? await db
      .select({ key: onbContentItems.key, itemId: onbContentItems.id, versionId: onbContentVersions.id })
      .from(onbContentItems)
      .leftJoin(onbContentVersions, and(eq(onbContentVersions.contentItemId, onbContentItems.id), eq(onbContentVersions.status, 'published')))
      .where(inArray(onbContentItems.key, contentKeys))
    : [];
  const appRows = appKeys.length ? await db.select({ id: onbApps.id, key: onbApps.key, status: onbApps.status }).from(onbApps).where(inArray(onbApps.key, appKeys)) : [];
  const docRows = docKeys.length ? await db.select({ id: onbDocuments.id, key: onbDocuments.key, appliesTo: onbDocuments.appliesTo }).from(onbDocuments).where(inArray(onbDocuments.key, docKeys)) : [];
  const cMap = new Map(contentRows.map((r) => [r.key, r]));
  const aMap = new Map(appRows.map((r) => [r.key, r]));
  const dMap = new Map(docRows.map((r) => [r.key, r]));

  const rows: (typeof onbTasks.$inferInsert)[] = [];
  for (const it of items) {
    const c = it.contentKey ? cMap.get(it.contentKey) : undefined;
    const a = it.appKey ? aMap.get(it.appKey) : undefined;
    const d = it.documentKey ? dMap.get(it.documentKey) : undefined;
    if (it.appKey && (!a || a.status !== 'active')) continue;
    if (d && d.appliesTo !== 'all' && d.appliesTo !== person.employmentType) continue;
    if (person.employmentType === 'contractor' && it.kind === 'external_doc') continue;
    rows.push({
      enrollmentId, userId: args.userId, itemKey: it.key, phase: it.phase, sortOrder: it.sortOrder, kind: it.kind, title: it.title,
      description: it.description, required: it.required, actor: it.actor, helperLabel: it.helperLabel,
      contentItemId: c?.itemId ?? null, contentVersionId: c?.versionId ?? null, appId: a?.id ?? null, documentId: d?.id ?? null,
      prerequisiteKeys: it.prerequisiteKeys.filter((k) => items.some((x) => x.key === k)),
      dueDate: person.startDate && it.dueOffsetDays !== null ? addDays(person.startDate, it.dueOffsetDays) : null,
      estimatedMinutes: it.estimatedMinutes,
    });
  }
  // A skipped step can't block another one.
  const kept = new Set(rows.map((r) => r.itemKey));
  for (const r of rows) r.prerequisiteKeys = (r.prerequisiteKeys ?? []).filter((k) => kept.has(k));
  if (rows.length) await db.insert(onbTasks).values(rows);

  const appIds = [...new Set(rows.map((r) => r.appId).filter(Boolean))] as string[];
  if (appIds.length) await db.insert(onbAppAccess).values(appIds.map((appId) => ({ userId: args.userId, appId }))).onConflictDoNothing();
  return { enrollmentId, created: true, steps: rows.length, templateName: template.name };
}

/** Prerequisites must only point at existing steps and never form a cycle. */
export function validateDependencies(items: { key: string; prerequisiteKeys: string[] }[]): string | null {
  const keys = new Set(items.map((i) => i.key));
  for (const i of items) {
    for (const p of i.prerequisiteKeys) {
      if (!keys.has(p)) return `"${i.key}" depends on unknown item "${p}".`;
      if (p === i.key) return `"${i.key}" cannot depend on itself.`;
    }
  }
  const graph = new Map(items.map((i) => [i.key, i.prerequisiteKeys]));
  const state = new Map<string, 1 | 2>();
  const visit = (k: string, path: string[]): string | null => {
    if (state.get(k) === 2) return null;
    if (state.get(k) === 1) return `Dependency cycle: ${[...path, k].join(' → ')}`;
    state.set(k, 1);
    for (const p of graph.get(k) ?? []) {
      const r = visit(p, [...path, k]);
      if (r) return r;
    }
    state.set(k, 2);
    return null;
  };
  for (const k of graph.keys()) {
    const r = visit(k, []);
    if (r) return r;
  }
  return null;
}

/**
 * After a content revision, give active people a fresh step on the new version. The old step is marked superseded and
 * keeps its completion and evidence.
 */
export async function reassignContent(db: Conn, contentItemId: string, newVersionId: string) {
  const old = await db
    .select()
    .from(onbTasks)
    .innerJoin(users, eq(users.id, onbTasks.userId))
    .where(and(eq(onbTasks.contentItemId, contentItemId), isNull(onbTasks.supersededAt), eq(users.isActive, true), sql`${onbTasks.contentVersionId} is distinct from ${newVersionId}`));
  let count = 0;
  for (const { tasks: t } of old) {
    await db.update(onbTasks).set({ supersededAt: new Date(), updatedAt: new Date() }).where(eq(onbTasks.id, t.id));
    const [n] = await db.insert(onbTasks).values({
      enrollmentId: t.enrollmentId, userId: t.userId, itemKey: t.itemKey, phase: t.phase, sortOrder: t.sortOrder, kind: t.kind, title: t.title,
      description: t.description, required: t.required, actor: t.actor, helperLabel: t.helperLabel, contentItemId: t.contentItemId,
      contentVersionId: newVersionId, appId: t.appId, documentId: t.documentId, prerequisiteKeys: t.prerequisiteKeys, dueDate: t.dueDate,
      estimatedMinutes: t.estimatedMinutes,
    }).returning({ id: onbTasks.id });
    await db.update(onbTasks).set({ supersededByTaskId: n!.id }).where(eq(onbTasks.id, t.id));
    count++;
  }
  return count;
}

/** Steps assigned before their content was published pick up the version once it is. */
export async function attachPublishedContent(db: Conn, contentItemId: string, versionId: string) {
  await db.update(onbTasks).set({ contentVersionId: versionId, updatedAt: new Date() }).where(and(eq(onbTasks.contentItemId, contentItemId), isNull(onbTasks.contentVersionId)));
}

export async function listTemplates(db: Conn) {
  return db
    .select({ id: onbTemplates.id, key: onbTemplates.key, name: onbTemplates.name, description: onbTemplates.description, kind: onbTemplates.kind, version: onbTemplateVersions.version })
    .from(onbTemplates)
    .innerJoin(onbTemplateVersions, and(eq(onbTemplateVersions.templateId, onbTemplates.id), eq(onbTemplateVersions.status, 'published')))
    .orderBy(onbTemplates.name);
}

export function assertIsoDate(s: string | null | undefined) {
  if (s && !/^\d{4}-\d{2}-\d{2}$/.test(s)) throw badRequest('Dates must be YYYY-MM-DD.');
}
