// Today card "Consultations" (CNS-061): drafts waiting for Ben's review (the proposal is still Open) and
// consultations that need him (pick the customer, add a key, a failed run), from the last 30 days.
import { NOTES_ONLY } from '@shared/consultations';
import { and, desc, gt, inArray, sql } from 'drizzle-orm';
import type { TodayCardItem } from '@shared/today';
import { consultations } from '@shared/schema/consultations';
import { registerTodayProvider } from '../../today/registry';
import { listConsultations } from './views';

registerTodayProvider({
  id: 'consultations',
  roles: ['admin', 'office', 'project_manager'],
  module: 'proposals',
  level: 'edit',
  order: 22,
  async load({ db }) {
    const since = new Date(Date.now() - 30 * 24 * 3600_000);
    const recent = await db
      .select({ id: consultations.id })
      .from(consultations)
      .where(and(inArray(consultations.status, ['draft_ready', 'needs_person', 'failed']), gt(consultations.updatedAt, since),
        sql`${consultations.statusReason} is distinct from ${NOTES_ONLY}`))
      .orderBy(desc(consultations.updatedAt))
      .limit(50);
    if (!recent.length) return null;
    const ids = new Set(recent.map((r) => r.id));
    const items = (await listConsultations(db, { limit: 200 })).filter((c) => ids.has(c.id) && (c.status !== 'draft_ready' || c.quote?.status === 'open'));
    if (!items.length) return null;
    const needs = items.filter((c) => c.status !== 'draft_ready').length;
    return {
      title: 'Consultations',
      count: items.length,
      summary: `${items.length - needs} draft${items.length - needs === 1 ? '' : 's'} to review${needs ? ` · ${needs} need${needs === 1 ? 's' : ''} you` : ''}`,
      tone: needs ? 'attention' : 'default',
      items: items.slice(0, 6).map((c): TodayCardItem => ({
        id: c.id,
        title: c.customer?.name ?? c.title,
        subtitle: c.status === 'draft_ready' ? `Draft ready${c.openQuestions ? ` · ${c.openQuestions} open question${c.openQuestions === 1 ? '' : 's'}` : ''}` : (c.statusReason ?? c.statusLabel).slice(0, 140),
        href: `/proposals/consultations/${c.id}`,
        badge: c.status === 'draft_ready' ? null : c.statusLabel,
        tone: c.status === 'draft_ready' ? 'default' : 'attention',
      })),
      href: '/proposals/consultations',
      linkLabel: 'Open consultations',
      empty: 'No consultations waiting.',
    };
  },
});
