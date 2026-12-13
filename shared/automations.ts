// The automations Ben asked for (Dec 13; docs/features/automations.md, AUT-xxx): ProTech OS is the brain and the
// clock (rules, timing, gates, approvals); GrokBot stays the hands that place orders on vendor sites. Each rule is a
// plain "When … → then …" line with an on/off switch. Internal rules start on; anything that leaves ProTech OS (the
// GrokBot push) starts off and is also held while OUTBOUND_ENABLED is not true.
// Shared by the server (which enforces the switches) and the Automations page (which only shows them).

export const AUTOMATION_RULE_KEYS = ['proposal_accepted', 'order_approved_grokbot', 'courier_check', 'recheck', 'missing_tomorrow', 'labor_hours', 'parking_ticket_grokbot', 'return_requested_grokbot'] as const;
export type AutomationRuleKey = (typeof AUTOMATION_RULE_KEYS)[number];
export const isAutomationRuleKey = (v: unknown): v is AutomationRuleKey => typeof v === 'string' && (AUTOMATION_RULE_KEYS as readonly string[]).includes(v);

/** Where a rule's number comes from: the business rules' order timing (stored once), or fixed by its meaning. */
export type TimingSource = { kind: 'orderTiming'; field: 'courierDaysBefore' | 'recheckDaysBefore' } | { kind: 'fixed'; text: string };

export interface AutomationRuleDef {
  key: AutomationRuleKey;
  title: string;
  /** "When …" */
  when: string;
  /** "… then …" */
  then: string;
  /** Switch position until an admin changes it. */
  defaultEnabled: boolean;
  /** Sends something outside ProTech OS (held unless switched on AND OUTBOUND_ENABLED=true). */
  outbound: boolean;
  /** event: runs when something happens; daily / frequent: the scheduled check. */
  runs: 'event' | 'daily' | 'frequent';
  timing: TimingSource | null;
}

export const LABOR_THRESHOLDS = [80, 100] as const;
/** "Missing for tomorrow" is the day before the first install day. */
export const MISSING_TOMORROW_DAYS_BEFORE = 1;

export const AUTOMATION_RULES: readonly AutomationRuleDef[] = [
  {
    key: 'proposal_accepted', title: 'Proposal accepted: set up the job',
    when: 'A client accepts a proposal (signed with ProTech Sign, or approval recorded by hand)',
    then: 'Create the project and job for the customer, build the payment schedule from the proposal, send the deposit invoice to Ben for approval (or tell Ben what is missing), mark the job Accepted and tell Ben and the project managers. Nothing is sent to the client.',
    defaultEnabled: true, outbound: false, runs: 'event', timing: null,
  },
  {
    key: 'order_approved_grokbot', title: 'Order approved: tell GrokBot',
    when: 'A purchasing order becomes Approved (by the purchase rules or by Ben)',
    then: 'Push a short note to GrokBot (order, vendor, PO name, job, line count, needed-by date) so it claims the order with purchasing_orders_ready / purchasing_order_claim and places it. ProTech OS never places orders itself.',
    defaultEnabled: false, outbound: true, runs: 'event', timing: null,
  },
  {
    key: 'courier_check', title: 'Courier needed',
    when: 'A job’s first install day is this many days away and some of its lines are still not ordered',
    then: 'Tell Ben and the project managers which lines need a courier to the site.',
    defaultEnabled: true, outbound: false, runs: 'daily', timing: { kind: 'orderTiming', field: 'courierDaysBefore' },
  },
  {
    key: 'recheck', title: 'Recheck deliveries',
    when: 'A job’s first install day is this many days away and ordered lines have not arrived',
    then: 'Tell Ben and the project managers to recheck those deliveries.',
    defaultEnabled: true, outbound: false, runs: 'daily', timing: { kind: 'orderTiming', field: 'recheckDaysBefore' },
  },
  {
    key: 'missing_tomorrow', title: 'Missing for tomorrow',
    when: 'It is the day before a job’s first install day and its equipment is still short',
    then: 'Tell Ben and the project managers, and put a "missing for tomorrow" item in Ben’s inbox.',
    defaultEnabled: true, outbound: false, runs: 'daily', timing: { kind: 'fixed', text: 'The day before the first install day' },
  },
  {
    key: 'labor_hours', title: 'Labor hours warning',
    when: 'A job’s clocked hours reach 80%, then 100%, of its budgeted hours',
    then: 'Tell the admins and project managers once at each step (again if the budget changes). Hours only, never pay or cost.',
    defaultEnabled: true, outbound: false, runs: 'frequent', timing: { kind: 'fixed', text: '80% and 100% of the budgeted hours' },
  },
  {
    key: 'parking_ticket_grokbot', title: 'Parking ticket ready: tell Penny',
    when: 'A parking ticket becomes Ready to pay (Ben approved it, or it is under the auto-pay limit)',
    then: 'Push a short note to GrokBot (ticket number, plate, amount, due date) so Penny claims it with parking_tickets_ready / parking_ticket_claim and pays it on the PPA site. ProTech OS never pays a ticket itself and keeps no card.',
    defaultEnabled: false, outbound: true, runs: 'event', timing: null,
  },
  {
    key: 'return_requested_grokbot', title: 'Return requested: tell GrokBot',
    when: 'Someone requests a return on Purchasing → Returns',
    then: 'Push a short note to GrokBot (item, quantity, vendor, order number, reason) so Remy claims it with returns_ready / return_claim, gets the return label on the vendor’s site and reports it back with return_report_label. ProTech OS never logs into vendor sites itself.',
    defaultEnabled: false, outbound: true, runs: 'event', timing: null,
  },
];

export function automationRule(key: AutomationRuleKey): AutomationRuleDef {
  return AUTOMATION_RULES.find((r) => r.key === key)!;
}

export const FIRING_STATUS_LABELS: Record<string, string> = {
  running: 'Working',
  done: 'Done',
  held: 'Held (not sent)',
  queued: 'Waiting to send',
  sent: 'Sent',
  skipped: 'No longer needed',
  error: 'Failed',
  switched: 'Switch changed',
};

export interface AutomationActivity {
  id: string;
  at: string;
  status: string;
  summary: string;
  jobId: string | null;
  jobName: string | null;
  error: string | null;
}

export interface AutomationRuleView {
  key: AutomationRuleKey;
  title: string;
  when: string;
  then: string;
  enabled: boolean;
  isDefault: boolean;
  defaultEnabled: boolean;
  outbound: boolean;
  runs: AutomationRuleDef['runs'];
  /** The rule's number(s) in words, e.g. "4 days before the first install day". */
  timing: { label: string; field: 'courierDaysBefore' | 'recheckDaysBefore' | null; days: number | null } | null;
  changedBy: string | null;
  changedAt: string | null;
  lastRunAt: string | null;
  lastRunSummary: string | null;
  lastFiredAt: string | null;
  activity: AutomationActivity[];
}

export interface AutomationsView {
  rules: AutomationRuleView[];
  canEdit: boolean;
  /** OUTBOUND_ENABLED: anything leaving ProTech OS is held while this is false. */
  outboundEnabled: boolean;
  grokWebhookConfigured: boolean;
}
