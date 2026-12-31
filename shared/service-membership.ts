// Public projection of a single, versioned Priority offer. No recipient email or internal review notes.
export type MembershipPlan = {
  name: string;
  termsVersion?: TermsVersion;
  property: string;
  address: string;
  theme: 'sports' | 'standard';
  cadence: 'annual' | 'monthly';
  amount: number;
  monthly: number;
  starts: string | null;
  tax: 'unresolved' | 'exempt' | 'inclusive';
  replacesBilling?: boolean;
  benefits?: Array<{ title: string; body: string }>;
  signed?: { name: string; at: string; consent: string };
};
export const previousPriorityDocument =
  'ProTech support v4.0 • 2026-04-23 • SHA256 1e16b1bd209b20360fd790195f720e8ca71cf641518b482344e273ac4382a6ba';
export const priorityDocument41 =
  'ProTech support v4.1 • 2026-12-31 • SHA256 2382b695c9d08833c2c70820bca2529976c737635c244602554d2922da19ec8e';
export const priorityDocument =
  'ProTech support v4.2 • 2026-12-31 • SHA256 1364a7756aded38a4b2d8a1f61d87d4461fef864034c2f9b2d016b2ca8b01d17';
export const priorityEditions = {
  '4.2': { label: 'December 31, 2026 · Version 4.2', pdf: '/membership/terms-v4-2.pdf' },
  '4.0': { label: 'April 23, 2026 · Version 4.0', pdf: '/membership/terms-v4.pdf' },
  '4.1': { label: 'December 31, 2026 · Version 4.1', pdf: '/membership/terms-v4-1.pdf' },
};
export type TermsVersion = keyof typeof priorityEditions;
export const currentTermsVersion: TermsVersion = '4.2';
export function termsVersion(document?: string): TermsVersion | undefined {
  if (document === priorityDocument) return currentTermsVersion;
  if (document === priorityDocument41) return '4.1';
  if (document === previousPriorityDocument) return '4.0';
}

export const priorityBenefits = [
  {
    title: '24/7 remote support',
    body: 'Call, text or email us any time, including nights, weekends and holidays. We’ll help troubleshoot or restart equipment remotely when possible.',
  },
  {
    title: '30-minute response',
    body: 'We guarantee a first response within 30 minutes. The time it takes to fix the issue can vary.',
  },
  {
    title: 'Advanced Support',
    body: 'Book a remote appointment with a specialist for deeper troubleshooting or programming. Hourly rates apply.',
  },
  {
    title: 'Urgent on-site help',
    body: 'Ask us to mark the issue urgent. If a visit is needed, we’ll offer an appointment within five days.',
  },
  {
    title: 'Priority scheduling',
    body: 'When you need a service visit, we prioritize your appointment over standard requests.',
  },
  {
    title: 'Preferred labor rates',
    body: 'One technician costs $125 an hour during business hours, down from $150. After-hours rates are separate.',
  },
  {
    title: 'Annual technology review',
    body: 'Once a year, we’ll review the system with you and discuss what’s working and what could be improved.',
  },
  {
    title: 'Trip fee waived',
    body: 'We waive the standard $79 trip fee for visits to this property. Separate travel time may still be billable.',
  },
];

export type MembershipDraft = {
  id: string;
  siteId: string;
  plan: MembershipPlan;
  note: string;
  billedThrough: string | null;
  monthlyRequest: string | null;
  contractId: string | null;
  termsDocument?: string;
  created: string;
  recipient: string;
  comparison?: ReturnType<typeof import('./membership-comparison').membershipComparison>;
  upgradeRequests?: Array<{
    tier: 'proactive' | 'signature';
    version: number;
    requestedAt: string;
    state: 'sending' | 'sent' | 'held' | 'uncertain';
  }>;
  emailPreview?: { subject: string; text: string };
  confirmationPreview?: { subject: string; text: string };
};
export type MembershipReview = {
  plan: MembershipPlan;
  recipient: string;
  reviewKey: string;
  blocked: string[];
};

// The authorization shown in the preview and recorded at signing comes from the same offer.
export function priorityConsent(plan: MembershipPlan) {
  const price = (plan.amount / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
  const date = plan.starts
    ? new Date(plan.starts + 'T12:00:00Z').toLocaleDateString('en-US', { dateStyle: 'long', timeZone: 'UTC' })
    : 'the confirmed start date';
  const cadence = plan.cadence === 'annual' ? 'year' : 'month';
  const tax = plan.tax === 'unresolved' ? ' plus applicable tax' : plan.tax === 'inclusive' ? ' including tax' : '';
  return `I authorize ProTech Audio & Video to save my card or US bank account with Stripe and automatically charge ${price}${tax} for Priority Support at ${plan.address} on ${date} and every ${cadence} after that until I cancel. I can cancel at any time without a fee or advance notice. I’ll receive at least 30 days’ notice of any price increase.`;
}
