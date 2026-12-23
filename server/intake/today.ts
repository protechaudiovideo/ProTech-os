import { sql } from 'drizzle-orm';
import { atLeast } from '@shared/modules';
import { hasScope } from '../access/middleware';
import { registerTodayProvider } from '../today/registry';

// One task per open job. Earlier forms stay in Documents after a matching one is confirmed.
registerTodayProvider({
  id: 'intake-matches', roles: ['admin', 'project_manager'], module: 'intake', level: 'view', order: 26,
  async load({ db, principal }) {
    if (!atLeast(principal.access.crm ?? 'none', 'view') || !hasScope(principal, 'crm', 'view')) return null;
    const rows = (await db.execute(sql`
      select j.id, j.name, count(*) over()::int as total, bool_or(s.state='unresolved') as unresolved,
        bool_or(s.state='review') as review
      from intake.site_status s join core.projects j on j.id=s.job_id and (j.customer_id=s.customer_id or s.customer_id is null)
        join intake.intakes i on i.id=s.id
      where j.status not in ('completed','cancelled','archived') and j.completed_at is null
      group by j.id having not bool_or(s.state='current')
      order by min(i.created_at),j.id limit 8
    `)).rows as Array<{ id: string; name: string; total: number; unresolved: boolean; review: boolean }>;
    if (!rows.length) return null;
    return {
      title: 'Match site intakes', count: rows[0]!.total, tone: 'attention', empty: 'All sites matched.',
      items: rows.map(r => ({ id: r.id, title: r.name, href: '/projects/' + r.id + '?tab=documents',
        subtitle: r.unresolved ? 'Choose the installation property.' : r.review ? 'Confirm the intake belongs to this property.' : 'Start an intake for the current site.' })),
    };
  },
});
