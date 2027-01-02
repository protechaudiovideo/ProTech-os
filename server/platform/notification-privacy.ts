import { and, inArray, not, sql } from 'drizzle-orm';
import { notifications } from '@shared/schema';
import { canReadFinances, canReadScopePrices } from '../access/financial-activity';
import type { Principal } from '../access/permissions';

// The event's module is not a reliable indicator of financial content.
// These stable kinds cover stored alerts, including senders whose access
// has since changed. Use the same restrictions before storage and on read.
interface Restriction {
  modules: string[];
  kinds?: string[];
  allowed: (p: Principal) => boolean;
}
const restrictions: Restriction[] = [
  { modules: ['money', 'balances', 'billing', 'payments'], allowed: canReadFinances },
  { modules: ['proposals'], allowed: canReadScopePrices },
  { modules: ['proposals'], kinds: ['client_paid'], allowed: canReadFinances },
  { modules: ['crm'], kinds: [
    'invoice_approval', 'invoice_overdue', 'invoice_held', 'final_invoice_due',
    'payment_received', 'payment_failed', 'payment_disputed',
  ], allowed: canReadFinances },
  { modules: ['crm'], kinds: ['change_order_ready', 'change_orders_unsent'], allowed: canReadScopePrices },
  { modules: ['service'], kinds: ['service_billing_approval'], allowed: canReadFinances },
  { modules: ['service'], kinds: ['plan_renewal'], allowed: canReadScopePrices },
];

/** Only protected kinds require looking up each intended recipient before insertion. */
export function recipientCheck(message: { module: string; kind: string }) {
  const rules = restrictions.filter(r => r.modules.includes(message.module) && (!r.kinds || r.kinds.includes(message.kind)));
  return rules.length ? (p: Principal) => rules.every(rule => rule.allowed(p)) : undefined;
}

/** Filter before counts, pagination and read acknowledgments, including tool metadata. */
export function notificationVisibility(p: Principal, module?: string) {
  // Reaction alerts may outlive a post or a private membership. Even their
  // metadata stays off shared screens and out of assistant notification lists.
  const visibleReaction = p.via === 'session' ? sql`exists (
    select 1 from core.chat_posts post
    join core.chat_rooms room on room.id = post.room_id
    where post.id = (case when ${notifications.module} = 'messages' then ${notifications.data}->>'postId' end)::uuid
      and post.author_id = ${p.userId} and not post.deleted and not room.archived
      and ((room.kind = 'channel' and not room.private) or exists (
        select 1 from core.chat_members cm where cm.room_id = room.id and cm.user_id = ${p.userId}
      ))
  )` : sql`false`;
  const messageVisibility = !module || module === 'messages'
    ? sql`(${notifications.module} <> 'messages' or ${visibleReaction})` : undefined;
  return and(messageVisibility, ...restrictions.filter(r => (!module || r.modules.includes(module)) && !r.allowed(p))
    .map(r => not(and(inArray(notifications.module, r.modules), r.kinds && inArray(notifications.kind, r.kinds))!)));
}
