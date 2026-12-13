// Today card "Payments" (PAY-062): money received in the last 7 days, bank payments still clearing and ProTech OS
// invoices that are overdue. Admins and Account Balances users only (business finances, D-39).
import type { TodayCardItem } from '@shared/today';
import { registerTodayProvider } from '../today/registry';
import { addDays } from '../lifecycle/store';
import { listInvoices } from './invoices';
import { listPayments } from './payments';

const usd = (c: number) => `$${(c / 100).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;

registerTodayProvider({
  id: 'payments',
  roles: ['admin', 'office'],
  module: 'balances',
  level: 'view',
  order: 24,
  async load({ db, today }) {
    const recent = await listPayments(db, { from: addDays(today, -6), to: today });
    const received = recent.rows.filter((p) => ['succeeded', 'partially_refunded', 'refunded', 'disputed'].includes(p.status));
    const clearing = recent.rows.filter((p) => p.status === 'pending');
    const overdue = (await listInvoices(db, { status: 'open' })).filter((i) => i.overdue);
    const items: TodayCardItem[] = [
      ...overdue.slice(0, 4).map((i): TodayCardItem => ({
        id: `inv-${i.id}`, title: `${i.customerName ?? i.jobName ?? 'Client'}: ${i.number}`, subtitle: `${usd(i.balanceCents)} · due ${i.dueDate}`, href: `/invoices/${i.id}`,
        badge: `${i.daysOverdue} days late`, tone: 'attention',
      })),
      ...received.slice(0, 4).map((p): TodayCardItem => ({
        id: `pay-${p.id}`, title: `${p.customerName ?? 'Client'}: ${usd(p.amountCents)}`, subtitle: `${p.methodDetail ?? p.methodLabel}${p.invoiceNumber ? ` · ${p.invoiceNumber}` : ''}`, href: `/payments?payment=${p.id}`,
        badge: null, tone: 'default',
      })),
    ];
    const total = received.reduce((t, p) => t + p.amountCents - p.refundedCents, 0);
    if (!items.length && !clearing.length) return null;
    return {
      title: 'Payments',
      count: received.length,
      summary: `${usd(total)} received this week${clearing.length ? ` · ${clearing.length} bank payment${clearing.length === 1 ? '' : 's'} clearing` : ''}${overdue.length ? ` · ${overdue.length} invoice${overdue.length === 1 ? '' : 's'} overdue` : ''}`,
      tone: overdue.length ? 'attention' : 'default',
      items, href: '/payments', linkLabel: 'Open payments', empty: 'No payments this week.',
    };
  },
});
