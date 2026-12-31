import { sql } from 'drizzle-orm';
import { escapeHtml, singleLine } from '@shared/membership-email';
import { planTier } from '@shared/service';
import type { MembershipPlan } from '@shared/service-membership';
import type { Db } from '../db';
import { deliveryReceipt, membershipUpgradeSender } from '../platform/email';

type Offer = {
  id: string;
  number: number;
  version: number;
  email: string;
  plan: MembershipPlan;
};
type Tier = 'proactive' | 'signature';

// Correlated with the financial admin's invitation query. Do not expose the service link,
// provider identifiers or an email action to assistants.
export const upgradeRequests = sql`coalesce((
  select jsonb_agg(jsonb_build_object('tier',latest.tier,'version',latest.version,
    'requestedAt',latest.requested_at,'state',case when latest.state='sending'
    and latest.requested_at::timestamptz < now()-interval '5 minutes' then 'uncertain' else latest.state end)
    order by latest.requested_at desc)
  from (
    select distinct on (details->>'version',details->>'tier')
      details->>'tier' tier, details->'version' as version, details->>'state' state,
      details->>'requestedAt' as requested_at
    from core.service_actions
    where contract_id=service_invitations.contract_id and action='request_upgrade'
    order by details->>'version',details->>'tier',id desc
  ) latest
),'[]'::jsonb)`;

// The claim commits before provider I/O. A lost response is never permission to send a second
// copy. A reissued link for the same version also reuses the result.
export async function requestUpgrade(db: Db, tier: Tier, lockOffer: (tx: Db) => Promise<Offer>) {
  const label = planTier(tier)!.name;
  const sender = membershipUpgradeSender();
  const claim = await db.transaction(async (tx) => {
    const offer = await lockOffer(tx);
    const [prior] = (
      await tx.execute<{ state: string }>(sql`
      select details->>'state' as state from core.service_actions where contract_id=${offer.id}
      and action='request_upgrade' and details->>'tier'=${tier} and details->>'version'=${String(offer.version)}
      order by id desc limit 1`)
    ).rows;
    if (prior) return prior.state === 'sent';
    const details = {
      tier,
      version: offer.version,
      requestedAt: new Date().toISOString(),
    };
    const record = (tx: Db, state: string, reason: string, providerId?: string | null) =>
      tx.execute(sql`insert into core.service_actions(contract_id,action,effective,actor,reason,details)
        values(${offer.id},'request_upgrade',current_date,'Membership portal',${label + ' quote requested. ' + reason},
        ${JSON.stringify({ ...details, state, providerId })}::jsonb)`);
    if (!sender) {
      await record(tx, 'held', 'Email unavailable.');
      return false;
    }
    await record(tx, 'sending', 'Submitting email to Ben.');
    return { offer, record, sender };
  });
  if (typeof claim === 'boolean') return claim;

  const { id, version, number, email, plan } = claim.offer;
  const text = [
    `Please prepare a ${label} Support proposal for ${singleLine(plan.property)}.`,
    '',
    singleLine(plan.name),
    singleLine(email),
    singleLine(plan.address),
    '',
    `The client requested this from Priority offer #${number} (version ${version}, billed ${plan.cadence === 'annual' ? 'annually' : 'monthly'}).`,
    'The request leaves the offer and billing unchanged.',
  ].join('\n');
  let result: ReturnType<typeof deliveryReceipt>;
  try {
    result = deliveryReceipt(
      await claim.sender.send(
        {
          to: 'ben@protechaudiovideo.com',
          from: 'ProTech Audio & Video <ben@protechaudiovideo.com>',
          subject: `${label} Support proposal requested · Priority #${number}`,
          text,
          html: '<p>' + escapeHtml(text).replaceAll('\n', '<br>') + '</p>',
        },
        `membership-upgrade-${id}-${version}-${tier}`,
      ),
    );
  } catch {
    result = { state: 'uncertain', providerId: null };
  }
  const reason =
    result.state === 'sent'
      ? 'Email accepted by provider.'
      : result.state === 'held'
        ? 'Email refused by provider.'
        : 'Check provider before following up.';
  await claim.record(db, result.state, reason, result.providerId);
  return result.state === 'sent';
}
