// The Today card "Parking tickets" (PKT-005): a "Parking ticket" button that opens the camera page for everyone who
// can take tickets, their own open tickets with where each stands, and for people who manage tickets the ones that
// need a person (review, Ben's yes, Penny could not pay) and those due soon. No amounts on the card.
import { and, desc, eq, inArray, or, sql } from 'drizzle-orm';
import { parkingTickets } from '@shared/schema';
import { dueStateFor, OPEN_STATUSES, PARKING_STATUS_LABELS, type ParkingStatus } from '@shared/parking-tickets';
import { registerTodayProvider } from '../today/registry';
import { canManage } from './service';

registerTodayProvider({
  id: 'parking-tickets',
  roles: ['admin', 'project_manager', 'technician', 'office'],
  module: 'parkingtickets',
  level: 'edit',
  order: 60,
  async load({ db, principal, today }) {
    const manage = canManage(principal);
    const rows = await db.select().from(parkingTickets).where(and(
      inArray(parkingTickets.status, [...OPEN_STATUSES]),
      manage
        ? or(eq(parkingTickets.takenById, principal.userId), inArray(parkingTickets.status, ['needs_review', 'awaiting_approval', 'failed']),
          sql`${parkingTickets.dueDate} <= ${today}::date + 7`)
        : eq(parkingTickets.takenById, principal.userId),
    )).orderBy(sql`${parkingTickets.dueDate} asc nulls last`, desc(parkingTickets.createdAt)).limit(8);
    const attention = rows.filter((t) => ['needs_review', 'failed'].includes(t.status) || dueStateFor(t.status as ParkingStatus, t.dueDate, today) === 'overdue').length;
    return {
      title: 'Parking tickets',
      count: rows.length || null,
      tone: attention ? 'attention' : 'default',
      summary: rows.length ? `${rows.length} not paid yet${attention ? ` · ${attention} need${attention === 1 ? 's' : ''} a look` : ''}` : null,
      items: rows.map((t) => {
        const due = dueStateFor(t.status as ParkingStatus, t.dueDate, today);
        return {
          id: t.id,
          title: `Ticket ${t.citationNumber ? `#${t.citationNumber}` : '(being read)'}${t.plate ? ` · ${t.plate}` : ''}`,
          subtitle: [PARKING_STATUS_LABELS[t.status as ParkingStatus], t.takenById !== principal.userId ? t.takenByName : null, t.dueDate ? `due ${t.dueDate}` : null].filter(Boolean).join(' · '),
          href: `/parking-tickets/${t.id}`,
          badge: due === 'overdue' ? 'Overdue' : due === 'due_soon' ? 'Due soon' : t.status === 'needs_review' ? 'Check' : null,
          tone: due === 'overdue' || t.status === 'needs_review' || t.status === 'failed' ? 'attention' as const : 'default' as const,
        };
      }),
      href: '/parking-tickets',
      linkLabel: 'All parking tickets',
      action: { label: 'Parking ticket', href: '/parking-tickets/new' },
      empty: 'Got a ticket on the van? Take a photo of it.',
    };
  },
});
