import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { membershipConfirmation } from '@shared/membership-confirmation';
import { previousPriorityDocument, priorityDocument41, priorityDocument } from '@shared/service-membership';
import type { Db } from '../db';
import { env } from '../env';
import { deliveryReceipt, membershipConfirmationSender, type EmailMessage } from '../platform/email';
import { membershipReceipt, type MembershipReceipt } from './membership-receipt';

type Paid = MembershipReceipt & { recipient: string; livemode: boolean };

// A signed-in approval followed by a new signature creates the waiting row. The
// private link can expire before the payment settles. Never send to a new link,
// a substituted address, the current CRM address alone or a browser-supplied URL.
async function claim(db: Db, contractId: string) {
  return db.transaction(async (tx) => {
    const [paid] = (
      await tx.execute<Paid>(sql`
      select d.recipient,d.livemode,c.number,c.terms->'membership' as plan,
        l.invoice_ref as invoice,l.paid_cents as amount,l.tax_cents as "includedTax",
        l.paid_at::text as "paidAt",l.period_start::text as start,l.period_end::text as "end"
      from core.service_membership_confirmations d
      join core.service_contracts c on c.id=d.contract_id and c.version=d.version
      join core.service_invitations i on i.contract_id=c.id and i.recipient=d.recipient and i.site_id=c.site_id
      join core.service_sites s on s.id=c.site_id and s.customer_id=c.customer_id
      join core.customers u on u.id=c.customer_id and lower(trim(u.email))=d.recipient
      join core.service_authorizations a on a.contract_id=c.id and a.version=c.version
        and a.payer_email=d.recipient and a.livemode=d.livemode and a.customer_ref=c.stripe_customer
      join core.service_billing_work w on w.contract_id=c.id and w.authorized_version=c.version
        and w.livemode=d.livemode and w.target_customer=a.customer_ref
      join core.service_ledger l on l.contract_id=c.id and l.site_id=c.site_id and l.livemode=d.livemode
        and l.subscription_ref=c.stripe_subscription and l.period_start=w.first_paid
      where d.contract_id=${contractId} and d.state='waiting' and i.discarded_at is null
        and s.archived_at is null and u.removed_at is null and u.merged_into_id is null
        and c.family='support' and c.tier='priority' and c.billing_owner='stripe' and c.migration='native'
        and c.cleared and c.acceptance='accepted' and c.coverage='active' and c.cancellation='none'
        and c.collection<>'hold' and c."authorization"='valid' and c.terms->>'document' in (${priorityDocument},${priorityDocument41},${previousPriorityDocument})
        and c.terms->'membership'->>'cadence'=c.cadence and c.terms->'membership'->>'amount'=c.amount_cents::text
        and a.verified_at is not null and a.revoked_at is null and a.snapshot->'terms'=c.terms
        and a.snapshot->>'address'=s.address and a.snapshot->>'site'=c.site_id::text
        and a.snapshot->>'customer'=c.customer_id::text
        and w.state='managed' and w.stripe_account=${process.env.STRIPE_SERVICE_ACCOUNT_ID ?? null}
        and l.status='paid' and l.paid_at>=date_trunc('second',d.signed_at)
        and l.charge_ref is not null and l.intent_ref is not null and l.paid_cents>0
        and l.paid_cents=l.due_cents and l.gross_cents=c.amount_cents and l.refund_cents=0
        and l.paid_cents=l.gross_cents-l.discount_cents
        and not exists (select 1 from core.service_ledger other where other.contract_id=c.id
          and other.invoice_ref<>l.invoice_ref and other.period_start<=l.period_start and other.paid_cents>0)
      for update of c,w,l,d,a,u,s,i`)
    ).rows;
    if (!paid) return null;
    const sender = membershipConfirmationSender(paid.livemode);
    const from = 'Ben Longjohn <ben@protechaudiovideo.com>';
    const origin = env().APP_URL;
    const hold = async (detail: string) => {
      await tx.execute(sql`update core.service_membership_confirmations set state='held',detail=${detail},
        invoice_ref=${paid.invoice},finished_at=now() where contract_id=${contractId} and state='waiting'`);
      return null;
    };
    if (!sender || !origin || !z.email().safeParse(paid.recipient).success)
      return hold('Check the confirmation channel and signed recipient. No email submitted.');
    let message: EmailMessage;
    try {
      const email = membershipConfirmation(paid.plan, new URL(origin).origin);
      const receipt = await membershipReceipt({ ...paid, paidAt: new Date(paid.paidAt).toISOString() });
      message = {
        from,
        to: paid.recipient,
        ...email,
        attachments: [
          {
            filename: 'ProTech-Priority-receipt-' + paid.number + '.pdf',
            content: Buffer.from(receipt).toString('base64'),
          },
        ],
      };
    } catch {
      return hold('Unable to prepare the confirmation and receipt. No email submitted.');
    }
    const saved = await tx.execute(sql`update core.service_membership_confirmations
      set state='sending',invoice_ref=${paid.invoice},attempted_at=now()
      where contract_id=${contractId} and state='waiting' returning contract_id`);
    return saved.rowCount === 1 ? { sender, message } : null;
  });
}

// The claim commits before the network request. A timeout, crash or lost reply
// is never permission to send another copy. Provider acceptance is not delivery.
export async function sendMembershipConfirmation(db: Db, contractId: string) {
  const work = await claim(db, contractId);
  if (!work) return;
  let result: ReturnType<typeof deliveryReceipt>;
  try {
    result = deliveryReceipt(await work.sender.send(work.message, 'priority-welcome-' + contractId));
  } catch {
    result = { state: 'uncertain', providerId: null };
  }
  const detail =
    result.state === 'sent'
      ? 'Accepted by the email provider.'
      : result.state === 'held'
        ? 'Provider refused the email. Review before resending.'
        : 'Check the email provider before any further action.';
  await db.execute(sql`update core.service_membership_confirmations set state=${result.state},
    provider_ref=${result.providerId},detail=${detail},finished_at=now()
    where contract_id=${contractId} and state='sending'`);
}

export const confirmationState = sql`case when d.state='sending' and d.attempted_at < now()-interval '5 minutes'
  then 'uncertain' else d.state end`;

export async function confirmationStatus(db: Db) {
  const counts = (
    await db.execute(sql`select ${confirmationState} as state,count(*)::int as count
    from core.service_membership_confirmations d group by 1`)
  ).rows;
  return {
    enabled: env().SERVICE_MEMBERSHIP_CONFIRMATIONS_ENABLED === 'true',
    configured: !!membershipConfirmationSender(true),
    counts,
  };
}
