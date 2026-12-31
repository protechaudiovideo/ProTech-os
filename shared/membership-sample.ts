import { planPriceCents } from './service';
import type { MembershipPlan } from './service-membership';

// The sample is deliberately independent of any customer, draft or agreement.
export const samplePlan: MembershipPlan = {
  name: 'Ben',
  property: 'Example Sports Bar',
  address: '100 Example Street, Philadelphia, PA',
  theme: 'sports',
  cadence: 'annual',
  monthly: planPriceCents('priority', 'monthly'),
  amount: planPriceCents('priority', 'annual'),
  tax: 'unresolved',
  starts: null,
  replacesBilling: true,
};
