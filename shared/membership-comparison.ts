import { planPriceCents, planTier } from './service';
import type { MembershipPlan } from './service-membership';

export const upgradeTiers = ['proactive', 'signature'] as const;
export type UpgradeTier = (typeof upgradeTiers)[number];

// ProTech Support v4.0 pp. 3–5. Access to an appointment is separate from resolution.
export function membershipComparison(plan: Pick<MembershipPlan, 'amount' | 'cadence'>) {
  return (['priority', ...upgradeTiers] as const).map((tier) => ({
    tier,
    name: planTier(tier)!.name,
    amount: tier === 'priority' ? plan.amount : planPriceCents(tier, plan.cadence),
    firstResponseMinutes: tier === 'signature' ? 10 : 30,
    urgentAppointmentDays: tier === 'signature' ? 1 : tier === 'proactive' ? 3 : 5,
    monitoring: tier !== 'priority',
    urgentCoordinationHours: tier === 'signature' ? 1 : 2,
    overnightBy: tier === 'signature' ? '10 a.m.' : '11 a.m.',
  }));
}
