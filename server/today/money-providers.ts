// Today cards from Money and Service (MNY-080), registered at merge (D-42). Who sees what follows the money module:
// invoice amounts only for people who see business finances (admins and Account Balances users); tickets for Service
// users; renewals for Service managers (no prices on the card); open clocks for admins and Timeclock managers.
import type { TodayCardItem } from '@shared/today';
import { invoicesDueCard, openClocksCard, openTicketsCard, plansRenewingCard } from '../money/today';
import { registerTodayProvider } from './registry';

const usd = (c: number | null | undefined) => `$${Math.round((c ?? 0) / 100).toLocaleString('en-US')}`;

registerTodayProvider({
  id: 'invoices-due',
  roles: ['admin', 'office'],
  module: 'balances',
  level: 'view',
  order: 25,
  async load({ db }) {
    const rows = await invoicesDueCard(db);
    const overdue = rows.filter((r) => r.daysOverdue > 0).length;
    return {
      title: 'Invoices due',
      count: rows.length,
      summary: rows.length ? `${overdue} overdue · ${rows.length - overdue} due this week` : null,
      tone: overdue ? 'attention' : 'default',
      items: rows.slice(0, 6).map((r): TodayCardItem => ({
        id: r.milestoneId, title: `${r.customerName ?? r.jobName}: ${r.label}`, subtitle: `${usd(r.amountCents)} · due ${r.dueDate}${r.invoiced ? ' · invoiced' : ''}`,
        href: r.url, badge: r.daysOverdue > 0 ? `${r.daysOverdue} days late` : null, tone: r.daysOverdue > 0 ? 'attention' : 'default',
      })),
      href: '/invoices', linkLabel: 'Open invoices',
      empty: 'No invoices due this week.',
    };
  },
});

registerTodayProvider({
  id: 'service-tickets',
  roles: ['admin', 'project_manager', 'technician', 'office'],
  module: 'service',
  level: 'view',
  order: 45,
  async load({ db }) {
    const rows = await openTicketsCard(db);
    const urgent = rows.filter((r) => r.priority === 'urgent' || r.priority === 'high').length;
    return {
      title: 'Open service tickets',
      count: rows.length,
      summary: rows.length ? `${urgent} urgent or high` : null,
      tone: urgent ? 'attention' : 'default',
      items: rows.slice(0, 6).map((r): TodayCardItem => ({
        id: r.id, title: r.title, subtitle: [r.customerName, r.priorityLabel].filter(Boolean).join(' · '), href: r.url,
        badge: r.priority === 'urgent' ? 'Urgent' : null, tone: r.priority === 'urgent' ? 'attention' : 'default',
      })),
      href: '/service', linkLabel: 'Open Service Tickets',
      empty: 'No open tickets.',
    };
  },
});

registerTodayProvider({
  id: 'plans-renewing',
  roles: ['admin', 'project_manager', 'office'],
  module: 'service',
  level: 'manage',
  order: 60,
  async load({ db }) {
    const rows = await plansRenewingCard(db);
    if (!rows.length) return null;
    return {
      title: 'Service plans renewing',
      count: rows.length,
      summary: null,
      tone: 'default',
      items: rows.slice(0, 6).map((r): TodayCardItem => ({ id: r.id, title: r.customerName, subtitle: `${r.tier} · renews ${r.renewalDate}`, href: r.url, badge: null, tone: 'default' })),
      href: '/service/plans', linkLabel: 'Open plans',
      empty: 'No renewals in the next 30 days.',
    };
  },
});

registerTodayProvider({
  id: 'open-clocks',
  roles: ['admin', 'project_manager'],
  module: 'timeclock',
  level: 'edit',
  order: 35,
  async load({ db }) {
    const rows = await openClocksCard(db);
    if (!rows.length) return null;
    return {
      title: 'Clocks left open',
      count: rows.length,
      summary: 'Open more than 12 hours',
      tone: 'attention',
      items: rows.slice(0, 6).map((r): TodayCardItem => ({ id: r.entryId, title: r.worker, subtitle: `${r.hoursOpen} hours · ${r.projectName ?? r.locationType}`, href: r.url, badge: null, tone: 'attention' })),
      href: '/timeclock/admin/reports', linkLabel: 'Open Timeclock reports',
      empty: 'No clocks left open.',
    };
  },
});
