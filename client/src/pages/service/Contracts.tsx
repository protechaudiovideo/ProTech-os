import { DisclosureSummary } from '@/components/ui/disclosure';
import { EmptyState } from '@/components/ds/empty-state';
import { LayoutRow } from '@/components/ui/layout-stack';
import { Checkbox } from '@/components/ui/checkbox';
import { ChoiceField } from '@/components/ui/choice-field';
import { PageTools } from '@/shell/PageTools';
import { PageSearch } from '../money/common';
import { useId, useState, type FormEvent } from 'react';
import { Link, useLocation, useSearchParams } from 'wouter';
import { PriorityInvitations } from './PriorityInvitations';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { post } from '@/lib/api';
import { CalendarDays, Download } from 'lucide-react';
import { Group } from '../grouped';
import { Segmented } from '@/components/ds/segmented';
import { FieldStack } from '@/components/ui/field-stack';
import { Input } from '@/components/ui/input';
import { fieldLabelClass } from '@/components/ui/kit-styles';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Button } from '@/components/ui/button';
import { PageHeader } from '@/components/page-chrome';
import { ServiceTabs } from './common';
import { Transition } from './Transition';
import { PLAN_TIERS, planPriceCents, planTier } from '@shared/service';
import { monitoringOffers } from '@shared/proposals/service-plans';
import { usd } from '../money/common';

const url = '/api/service/contracts';
const path = '/service/contracts';
const box = 'min-w-0 rounded-xl border bg-card p-4 space-y-3 [overflow-wrap:anywhere]';
const link = 'text-brand underline-offset-4 hover:underline inline-flex items-center min-h-10';
const formGrid = 'grid gap-3 [grid-template-columns:repeat(auto-fit,minmax(min(100%,15rem),1fr))]';
const checkRow = 'flex min-h-9 min-w-0 items-center gap-1.5';
const day = (d?: string) =>
  d
    ? new Date(d.slice(0, 10) + 'T12:00Z').toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
      })
    : 'Unconfirmed';
const label = (s: string) =>
  planTier(s)?.name ?? monitoringOffers.find((o) => o.key === s)?.name ?? s?.replaceAll('_', ' ');
// Keep form names and option values stable while presenting sentence-case labels.
function fieldLabel(key: string) {
  return key.replaceAll('_', ' ')
    .replace(/[a-z][A-Z]/g, (pair) => pair[0] + ' ' + pair[1].toLowerCase())
    .replace(/\bid\b/g, 'ID')
    .replace(/^./, (initial) => initial.toUpperCase());
}
type Contract = {
  id: string;
  number: number;
  site_id: string;
  customer_id: string;
  job_id: string;
  family: string;
  tier: string;
  coverage: string;
  acceptance: string;
  starts: string;
  ends: string;
  provider: string;
  system_ref: string;
  fire: boolean;
  provider_active: string;
  day_one: string;
  free_until: string;
  cancel_on: string;
  cancellation: string;
  site: string;
  address: string;
  customer: string;
  project: string;
  stamp: string;
  version: number;
  cadence: string;
  terms: Record<string, unknown>;
  amount_cents: number;
  credit_cents: number;
  collection: string;
  authorization: string;
  paid_through: string;
  next_bill: string;
  proposal_ref: string;
  source_ref: string;
  migration: string;
  billing_owner: string;
  tax_status: string;
  disposition: string;
  method_summary: string;
  cleared: boolean;
  reason: string;
  first_due: string;
  first_paid: string;
  cash: string;
  unpaid: string;
  instructions: Record<string, unknown>;
};
type Review = { id: string; contract_id: string; customer: string; due: string; completed_at?: string };
type Ticket = {
  id: string;
  number: number;
  title: string;
  overdue: boolean;
  scheduled_for: string;
  assigned_user_id: string;
  commitment?: { safety: boolean; next_action: string; waiting: string; respond_by: string };
};
type Desk = {
  contracts: Contract[];
  reviews: Review[];
  tickets: Ticket[];
  choices: { customer: string; result: string; job_id: string }[];
  money: boolean;
  admin: boolean;
  today: string;
  enrollment: boolean;
};
type Site = { id: string; customerId: string; name: string; address: string; customerName: string };
const issue = (c: Contract, today: string) => {
  if (['cancelled', 'withdrawn'].includes(c.cancellation)) return c.cancellation;
  if (c.cancellation === 'scheduled') return 'Ends before ' + day(c.cancel_on);
  if (c.family === 'monitoring' && !c.provider_active) return 'Verify commissioning';
  if (c.free_until && c.free_until >= today) return 'Free through ' + day(c.free_until);
  if (c.reason) return c.reason;
  if (c.collection === 'failed' || c.collection === 'action') return 'Payment needs attention';
  if (c.migration === 'review') return c.disposition || 'Review provider';
  if (c.acceptance !== 'accepted') return 'Awaiting agreement';
  if (c.billing_owner === 'stripe' && c.authorization !== 'valid') return 'Authorization needed';
  if (c.billing_owner === 'stripe' && !c.cleared) return 'Check tax and prior billing';
  if (c.ends && c.ends < today) return 'Review expired term';
  if (c.job_id && !c.day_one && c.family === 'support') return 'Awaiting Day 1';
  return c.coverage;
};
function Filters({ items, money, today }: { items: Contract[]; money: boolean; today: string }) {
  const [q, setQ] = useState(''),
    [filters, set] = useState<Record<string, string>>({}),
    [missing, show] = useState(false),
    [calendar, sort] = useState(false);
  const keys: (keyof Contract)[] = [
    'family',
    'tier',
    'coverage',
    'acceptance',
    'provider',
    'cancellation',
    ...(money ? (['billing_owner', 'collection', 'next_bill'] as const) : []),
  ];
  const filtering = Boolean(q.trim() || missing || Object.values(filters).some(Boolean));
  const matches = items.filter(
    (c) =>
      [c.customer, c.site, c.address, c.project, c.proposal_ref, c.source_ref, c.number, c.provider, label(c.tier)]
        .join(' ')
        .toLowerCase()
        .includes(q.trim().toLowerCase()) &&
      keys.every((k) => !filters[k] || filters[k] === c[k]) &&
      (!missing || !c.cleared || c.authorization !== 'valid' || c.reason),
  );
  if (calendar) matches.sort((a, b) => (a.next_bill || a.ends || 'z').localeCompare(b.next_bill || b.ends || 'z'));
  return (
    <>
      <PageTools
        search={<PageSearch aria-label="Search agreements" placeholder="Find contract" value={q} onChange={(e) => setQ(e.target.value)} />}
        action={<Button size="sm" aria-label="Renewal calendar" variant={calendar ? 'default' : 'outline'} onClick={() => sort(!calendar)} aria-pressed={calendar}>
          <CalendarDays aria-hidden /> <span>Calendar</span>
        </Button>}
      />
      <details>
        <DisclosureSummary className="text-brand">Filters · {matches.length} {matches.length === 1 ? 'agreement' : 'agreements'}</DisclosureSummary>
        <div className={formGrid}>
          {keys.map((k) => (
            <label key={k} className={fieldLabelClass}>
              {fieldLabel(k)}
              <ChoiceField
                className="w-full"
                value={filters[k] ?? ''}
                onChange={(e) => set({ ...filters, [k]: e.target.value })}
              >
                <option value="">All</option>
                {Array.from(new Set(items.map((c) => String(c[k] ?? ''))))
                  .filter(Boolean)
                  .map((v) => (
                    <option key={v} value={v}>
                      {label(v)}
                    </option>
                  ))}
              </ChoiceField>
            </label>
          ))}
        </div>
        {money && (
          <label className={checkRow + ' py-3'}>
            <Checkbox checked={missing} onChange={(e) => show(e.target.checked)} />
            Missing evidence or unresolved collection
          </label>
        )}
      </details>
      <Group as="div">
        {!matches.length && (
          <EmptyState density="compact" testId="text-no-agreements"
            title={filtering ? 'No matching agreements.' : 'No agreements yet'}
            onClearFilter={filtering ? () => { setQ(''); set({}); show(false); } : undefined} />
        )}
        {matches.map((c) => (
          <Link
            key={c.id}
            href={path + '/' + c.id}
            className="grid min-w-0 grid-cols-2 gap-x-3 gap-y-1.5 px-4 py-2.5 text-sm hover:bg-surface-sunk/60 focus-visible:outline-offset-[-2px] xl:grid-cols-[1.4fr_1fr_1fr_1fr] xl:items-center [&>*]:min-w-0 [overflow-wrap:anywhere]"
          >
            <div className="col-span-2 sm:col-span-1">
              <strong className="font-medium">
                {calendar ? day(c.next_bill || c.ends) + ' · ' : ''}
                {c.customer}
              </strong>
              <p className="text-xs text-ink-muted">
                {c.address || c.site} · #{c.number}
              </p>
            </div>
            <div>
              {label(c.tier)}
              <p className="text-xs text-ink-muted">{money ? usd(c.amount_cents) + ' / ' + c.cadence : c.family}</p>
            </div>
            <div>
              {money
                ? c.paid_through
                  ? 'Paid through ' + day(c.paid_through)
                  : 'Payment unverified'
                : 'Coverage through ' + day(c.ends)}
              <p className="text-xs text-ink-muted">
                {c.next_bill ? 'Next ' + day(c.next_bill) : c.provider || c.billing_owner}
              </p>
            </div>
            <span className="col-span-2 text-xs font-medium text-brand sm:col-span-1 xl:text-right">{issue(c, today)}</span>
          </Link>
        ))}
      </Group>
    </>
  );
}
function Overview({ d }: { d: Desk }) {
  const soon = new Date(Date.parse(d.today) + 30 * 86400000).toISOString().slice(0, 10);
  return (
    <>
      <section className={box}>
        <h2 className="text-base font-semibold">Needs attention</h2>
        {d.tickets.map((t) => (
          <Link key={t.id} href={'/service/tickets/' + t.id} className="block border-t py-3">
            <strong>
              #{t.number} · {t.title}
            </strong>
            <p className={t.overdue || t.commitment?.safety ? 'text-destructive' : 'text-muted-foreground'}>
              {t.commitment?.safety ? 'Urgent safety escalation · ' : t.overdue ? 'Overdue · ' : ''}
              {t.commitment?.next_action || 'Confirm site and next step'}
              {!t.assigned_user_id ? ' · Unassigned' : ''}
              {t.scheduled_for ? ' · Visit ' + day(t.scheduled_for) : ''}
              {t.commitment?.waiting ? ' · ' + t.commitment.waiting : ''}
            </p>
          </Link>
        ))}
        {d.choices.map((x, i) => (
          <Link className={link} key={i} href={'/projects/' + x.job_id}>
            {x.customer} · {x.result}
          </Link>
        ))}
        {d.contracts
          .filter(
            (c) =>
              !['cancelled', 'withdrawn'].includes(c.cancellation) &&
              (issue(c, d.today) !== 'active' || (c.next_bill || c.ends) <= soon),
          )
          .map((c) => (
            <Link className="block border-t py-3" href={path + '/' + c.id} key={c.id}>
              <b>{c.customer}</b> · {label(c.tier)} · {issue(c, d.today)} {c.next_bill && ' · ' + day(c.next_bill)}
            </Link>
          ))}
        {d.reviews.map((r) => (
          <Link key={r.id} href={path + '/' + r.contract_id} className="block border-t py-3">
            {r.customer} · Review {day(r.due)}
          </Link>
        ))}
        {!d.tickets.length && !d.contracts.length && !d.choices.length && <p>No open work or agreements yet.</p>}
      </section>
      {d.money && (
        <div className="grid gap-3 md:grid-cols-2">
          {['support', 'monitoring'].map((f) => {
            const all = d.contracts.filter((c) => c.family === f);
            const annual = all
              .filter(
                (c) =>
                  c.acceptance === 'accepted' &&
                  c.coverage === 'active' &&
                  c.starts <= d.today &&
                  c.ends >= d.today &&
                  c.amount_cents > 0 &&
                  !['external', 'complimentary'].includes(c.billing_owner) &&
                  c.migration === 'native' &&
                  !(c.free_until >= d.today) &&
                  c.paid_through >= d.today,
              )
              .reduce(
                (v, c) => v + c.amount_cents * (c.cadence === 'annual' ? 1 : c.cadence === 'quarterly' ? 4 : 12),
                0,
              );
            return (
              <section key={f} className={box}>
                <h2 className="font-semibold capitalize">{f}</h2>
                <p>
                  {usd(Math.round(annual / 12))} monthly · {usd(annual)} annualized
                </p>
                <p>
                  Received {usd(all.reduce((n, c) => n + Number(c.cash), 0))} · Unpaid{' '}
                  {usd(all.reduce((n, c) => n + Number(c.unpaid), 0))}
                </p>
              </section>
            );
          })}
        </div>
      )}
    </>
  );
}
export function Contracts({ overview = false }: { overview?: boolean }) {
  const [params, changeParams] = useSearchParams();
  const query = new URLSearchParams(params);
  const invitation = query.get('invitation');
  query.delete('invitation');
  const [selected, set] = useState(invitation ? 'Enroll' : 'list');
  function openInvitation(id?: string) {
    const next = new URLSearchParams(query);
    if (id) next.set('invitation', id);
    changeParams(next);
  }
  const { data: d, error } = useQuery<Desk>({ queryKey: [url + '?' + query] });
  const invitations = !!d?.admin && d.money;
  const view = !d?.admin ? 'list' : invitation && invitations ? 'Enroll' : selected;
  return (
    <div className="w-full min-w-0 space-y-4 text-sm">
      <ServiceTabs />
      <PageHeader
        actions={!overview && d?.money && (
          <a className={link + ' gap-2 text-sm font-medium'} aria-label="Export CPA ledger" href={url + '/ledger.csv'}>
            <Download aria-hidden className="size-4" /> <span className="hidden lg:inline">Export CPA ledger</span>
          </a>
        )}
        title={overview ? 'Service overview' : 'Contracts'}
        description={overview ? 'Open work, upcoming visits and renewals' : 'Coverage and billing by property'}
      />
      {error ? (
        <p role="alert">Agreements could not be loaded.</p>
      ) : !d ? (
        'Loading…'
      ) : overview ? (
        <Overview d={d} />
      ) : (
        <>
          {d.admin && (
            <Segmented
              aria-label="Contract view"
              options={[
                { value: 'list', label: 'Agreements' },
                { value: 'Transition', label: 'Transition' },
                { value: 'Enroll', label: 'Enroll' },
              ]}
              value={view}
              onChange={(value) => {
                set(value);
                if (invitation) openInvitation();
              }}
            />
          )}
          {view === 'Transition' ? (
            <Transition />
          ) : view === 'Enroll' ? (
            invitation && invitations ? (
              <PriorityInvitations key={invitation} id={invitation} open={openInvitation} />
            ) : (
              <Enroll enabled={d.enrollment} invite={invitations ? () => openInvitation('all') : undefined} />
            )
          ) : (
            <Filters items={d.contracts} money={d.money} today={d.today} />
          )}
        </>
      )}
    </div>
  );
}
function values(e: FormEvent<HTMLFormElement>) {
  e.preventDefault();
  return Object.fromEntries([...new FormData(e.currentTarget)].filter(([, v]) => v !== '')) as Record<string, string>;
}
function Field({
  name,
  title,
  type = 'text',
  required,
  defaultValue,
}: {
  name: string;
  title: string;
  type?: string;
  required?: boolean;
  defaultValue?: string | number;
}) {
  const id = useId();
  return (
    <FieldStack>
      <Label htmlFor={id}>{title}</Label>
      <Input
        id={id}
        className="min-w-0 max-w-full"
        name={name}
        type={type}
        step={type === 'number' ? 'any' : undefined}
        required={required}
        defaultValue={defaultValue}
      />
    </FieldStack>
  );
}
function Terms() {
  return (
    <>
      <Field name="document" title="Agreement reference" required />
      <Field name="signer" title="Signer if already signed" />
      <Field name="benefits" title="Signed benefits, one per comma" />
      <Field name="cancellation" title="Cancellation instructions" required />
      <Field name="noticeDays" type="number" title="Confirmed notice days" />
      <Field name="taxRateId" title="Inclusive Stripe tax rate ID" />
      <Field name="visits" type="number" title="Included site visits" />
      <Field name="reviewsPerYear" type="number" title="Reviews per year" />
      <Field name="responseMinutes" type="number" title="Response minutes" />
      <Field name="urgentDays" type="number" title="Urgent visit days" />
      <Field name="hours" title="Support hours" />
      <Field name="staffed" title="Staffing (days 0–6, e.g. 1–5 9–17)" />
      {['channels', 'supportOwner', 'authorizationOwner', 'labor', 'tripFee', 'monitoring', 'priority', 'updates'].map(
        (k) => (
          <Field key={k} name={k} title={fieldLabel(k)} />
        ),
      )}
      <label className={fieldLabelClass}>
        Renewal
        <ChoiceField name="renewal" className="w-full">
          <option value="review">Review</option>
          <option value="automatic">Automatic</option>
          <option value="fixed">Fixed term</option>
        </ChoiceField>
      </label>
    </>
  );
}
function readTerms(v: Record<string, string>) {
  const hours = v.staffed?.match(/^(\d)[–-](\d) (\d{1,2})[–-](\d{1,2})$/);
  if (v.staffed && !hours) throw Error('Use 1-5 9-17 for weekdays from 9 to 5, or leave staffing unconfirmed.');
  const staffed = hours
    ? Array.from({ length: +hours[2] - +hours[1] + 1 }, (_, i) => ({
        day: i + +hours[1],
        open: +hours[3],
        close: +hours[4],
      }))
    : undefined;
  return {
    ...Object.fromEntries(
      [
        'document',
        'signer',
        'cancellation',
        'renewal',
        'taxRateId',
        'hours',
        'channels',
        'supportOwner',
        'authorizationOwner',
        'labor',
        'tripFee',
        'monitoring',
        'priority',
        'updates',
      ].map((k) => [k, v[k]]),
    ),
    staffed,
    ...Object.fromEntries(
      ['reviewsPerYear', 'visits', 'noticeDays', 'responseMinutes', 'urgentDays']
        .filter((k) => v[k])
        .map((k) => [k, +v[k]]),
    ),
    benefits: v.benefits?.split(',').map((s) => s.trim()) ?? [],
  };
}
function usePreview() {
  const [status, message] = useState(''),
    [pending, save] = useState<{ endpoint: string; payload: object; summary: string }>();
  const [, navigate] = useLocation(),
    cache = useQueryClient();
  async function preview(endpoint: string, payload: object) {
    try {
      const r = await post<{
        impact: string;
        effective: string;
        next: string;
        amount: number;
        credit: number;
        warnings: string[];
        existing: boolean;
        site: string;
        customer: string;
        providerCheck: boolean;
      }>(endpoint + '/preview', payload);
      if (r.existing) throw Error('Source already linked. Open the existing agreement.');
      save({
        endpoint,
        payload,
        summary: r.impact
          ? [
              r.impact,
              day(r.effective),
              'Next payment ' + (r.next ? usd(r.amount) + ' on ' + day(r.next) : 'on hold or unscheduled'),
              'Credit ' + usd(r.credit),
              r.providerCheck ? 'Verify changes in Stripe.' : '',
            ].join(' · ')
          : [r.customer, r.site, ...r.warnings, 'No payment will be taken.'].join(' · '),
      });
      message('');
    } catch (e) {
      message((e as Error).message);
    }
  }
  const footer = (
    <div className="space-y-2">
      <Button type="submit" variant="outline">
        Preview
      </Button>
      {pending && (
        <div className={box}>
          {pending.summary}
          <br />
          <Button
            type="button"
            onClick={async () => {
              try {
                const r = await post<{ id?: string }>(
                  pending.endpoint + (pending.endpoint === url ? '' : '/apply'),
                  pending.payload,
                );
                save(undefined);
                message('Saved');
                await cache.invalidateQueries();
                if (r.id) navigate(path + '/' + r.id);
              } catch (e) {
                message((e as Error).message);
              }
            }}
          >
            Confirm change
          </Button>
        </div>
      )}
      <p role="status">{status}</p>
    </div>
  );
  return { preview, footer, clear: () => save(undefined), message };
}
function Enroll({ enabled, invite }: { enabled: boolean; invite?: () => void }) {
  const { data } = useQuery<{ sites: Site[] }>({ queryKey: ['/api/service/sites'] });
  const [tier, choose] = useState('priority'),
    [cadence, period] = useState('annual');
  const { preview, footer, clear, message } = usePreview();
  const alarm = monitoringOffers.find((t) => t.key === tier),
    plan = planTier(tier);
  return (
    <form
      className={box}
      onChange={clear}
      onSubmit={(e) => {
        const v = values(e);
        try {
          void preview(url, {
            ...Object.fromEntries(
              [
                'siteId',
                'jobId',
                'sourceRef',
                'proposalRef',
                'starts',
                'ends',
                'provider',
                'systemRef',
                'billingOwner',
                'paidThrough',
                'freeUntil',
                'nextBill',
                'reason',
              ].map((k) => [k, v[k]]),
            ),
            tier: v.tier || tier,
            family: alarm ? 'monitoring' : 'support',
            cadence,
            amountCents: Math.round(+v.price * 100),
            creditCents: Math.round(+(v.credit || 0) * 100),
            terms: readTerms(v),
            fire: !!v.fire,
            accepted: !!v.accepted,
            covered: !!v.covered,
          });
        } catch (e) {
          message((e as Error).message);
        }
      }}
    >
      <LayoutRow className="@container justify-between">
        <h2 className="font-semibold">
          <span className="@max-xs:sr-only">Standalone agreement</span>
          <span className="@xs:hidden" aria-hidden>Agreement</span>
        </h2>
        {invite && <Button type="button" variant="link" size="inline" data-tap="inline" onClick={invite}>Priority invitation</Button>}
      </LayoutRow>
      {!enabled && <p>Preview only. Enrollment is off.</p>}
      <div className={formGrid}>
        <label className={fieldLabelClass}>
          Property
          <ChoiceField className="w-full" name="siteId" required>
            <option value="">Select a site</option>
            {data?.sites.map((s) => (
              <option key={s.id} value={s.id}>
                {s.customerName} · {s.address || s.name}
              </option>
            ))}
          </ChoiceField>
        </label>
        <label className={fieldLabelClass}>
          Offering
          <ChoiceField
            className="w-full"
            value={tier}
            onChange={(e) => {
              choose(e.target.value);
              period(e.target.value.startsWith('intrusion') ? 'monthly' : 'annual');
            }}
          >
            {[...PLAN_TIERS, ...monitoringOffers].map((t) => (
              <option key={t.key} value={t.key}>
                {t.name}
              </option>
            ))}
            <option value="negotiated">Negotiated support</option>
          </ChoiceField>
        </label>
        <label className={fieldLabelClass}>
          Cadence
          <ChoiceField className="w-full" value={cadence} onChange={(e) => period(e.target.value)}>
            {!alarm && <option value="annual">Annual</option>}
            <option value="monthly">Monthly</option>
            <option value="quarterly">Quarterly</option>
          </ChoiceField>
        </label>
        <Field
          key={tier + cadence}
          name="price"
          type="number"
          title="Agreed price ($)"
          required
          defaultValue={
            cadence === 'quarterly'
              ? undefined
              : alarm
                ? alarm.monthlyCents / 100
                : plan
                  ? planPriceCents(plan.key, cadence === 'annual' ? 'annual' : 'monthly') / 100
                  : undefined
          }
        />
        <label className={fieldLabelClass}>
          Billing owner
          <ChoiceField className="w-full" name="billingOwner">
            {['manual', 'external', 'complimentary', 'stripe'].map((k) => (
              <option key={k} value={k}>{fieldLabel(k)}</option>
            ))}
          </ChoiceField>
        </label>
        <Field name="sourceRef" title="Unique agreement reference" required />
        <Field name="proposalRef" title="Proposal reference" />
        <Field name="jobId" title="Linked project ID" />
        {['starts', 'ends', 'paidThrough', 'freeUntil', 'nextBill'].map((k) => (
          <Field key={k} name={k} title={fieldLabel(k)} type="date" />
        ))}
        <Field name="credit" title="Remaining credit ($)" type="number" />
        <Field name="provider" title="Provider" />
        <Field name="systemRef" title="Covered system" />
        {alarm && (
          <label className={checkRow}>
            <Checkbox name="fire" /> Fire explicitly included
          </label>
        )}
        <Terms />
        <Field name="reason" title="Reason" required />
        <label className={checkRow}>
          <Checkbox name="accepted" /> Signed evidence verified
        </label>
        <label className={checkRow}>
          <Checkbox name="covered" /> Activate verified coverage only
        </label>
      </div>
      {footer}
    </form>
  );
}
type Details = {
  contract: Contract;
  tickets: Ticket[];
  reviews: Review[];
  admin: boolean;
  contacts: Record<string, unknown>[];
  equipment: Record<string, unknown>[];
  versions?: Record<string, unknown>[];
  actions?: Record<string, unknown>[];
  proof?: Record<string, unknown>[];
  invoices?: Record<string, unknown>[];
  drafts?: Record<string, unknown>[];
};
function Facts({ data }: { data: Record<string, unknown> }) {
  return (
    <dl className="grid gap-2 sm:grid-cols-2">
      {Object.entries(data)
        .filter(([, v]) => v != null && v !== '')
        .map(([k, v]) => (
          <div className="min-w-0" key={k}>
            <dt className="text-xs text-muted-foreground">{fieldLabel(k)}</dt>
            <dd className="whitespace-pre-wrap">
              {typeof v === 'object' ? (
                Array.isArray(v) ? (
                  v.map((x, i) => <div key={i}>{typeof x === 'object' ? <Facts data={x} /> : String(x)}</div>)
                ) : (
                  <Facts data={v as Record<string, unknown>} />
                )
              ) : k.endsWith('_cents') ? (
                usd(Number(v))
              ) : typeof v === 'boolean' ? (
                v ? (
                  'Yes'
                ) : (
                  'No'
                )
              ) : (
                String(v)
              )}
            </dd>
          </div>
        ))}
    </dl>
  );
}
function Actions({ d }: { d: Details }) {
  const c = d.contract,
    endpoint = url + '/' + c.id;
  const [tax, setTax] = useState('');
  const [a, set] = useState('handoff'),
    [result, status] = useState('');
  const { preview, clear, footer, message } = usePreview();
  const cache = useQueryClient();
  async function act(e: FormEvent<HTMLFormElement>) {
    const v = values(e);
    try {
      if (a === 'link' || a === 'draft') {
        const data = await post<{ url: string; content: string; status: string }>(
          endpoint + '/' + a,
          a === 'link' ? { email: v.email } : { kind: v.kind },
        );
        status(data.url || data.content + '\n' + data.status);
        await cache.invalidateQueries();
        return;
      }
      await preview(endpoint, {
        action: a,
        expected: c.stamp,
        reason: v.reason,
        effective: v.effective,
        price: v.price == null ? undefined : Math.round(+v.price * 100),
        provider: v.provider,
        system: v.system,
        fire: a === 'commission' ? !!v.fire : undefined,
        invoiceId: v.invoiceId,
        tax: v.tax,
        taxRateId: a === 'clear' ? v.taxRateId : undefined,
        priorEnd: v.priorEnd,
        priorStopped: v.priorStopped ? true : undefined,
        verifiedCredits: v.verifiedCredits ? true : undefined,
        reviewId: v.reviewId,
        tier: v.tier,
        cadence: v.cadence,
        terms: ['replace', 'change'].includes(a) ? readTerms(v) : undefined,
        prorationCents: v.proration ? Math.round(+v.proration * 100) : undefined,
        approved: v.approved ? true : undefined,
        handoff:
          a === 'handoff'
            ? {
                contact: v.contact,
                network: v.network,
                documentation: v.documentation,
                punchList: v.punchList,
                responsibilities: v.responsibilities,
                estimate: v.estimate,
              }
            : undefined,
      });
    } catch (e) {
      status((e as Error).message);
      message((e as Error).message);
    }
  }
  return (
    <section className={box}>
      <h2 className="font-semibold">Manage agreement</h2>
      <ChoiceField
        aria-label="Contract action"
        className="w-full"
        value={a}
        onChange={(e) => {
          set(e.target.value);
          setTax('');
          clear();
          status('');
        }}
      >
        {Object.entries({
          handoff: 'Handoff and onboarding',
          link: 'Private enrollment or payment update link',
          draft: 'Preview communication',
          replace: 'Schedule external replacement',
          commission: 'Record provider activation',
          clear: 'Review billing clearance',
          manual: 'Document cleared manual payment',
          credit: 'Record remaining credit',
          extend: 'Extend coverage',
          complimentary: 'Grant complimentary days',
          change: 'Amend plan or renewal',
          cancel: 'Cancel at term end',
          withdraw: 'Withdraw before start',
          hold: 'Hold collection',
          resume: 'Resume',
          revoke: 'Record revoked authorization',
          review: 'Complete a review',
        }).map(([v, title]) => (
          <option key={v} value={v}>
            {title}
          </option>
        ))}
      </ChoiceField>
      <form key={a} onSubmit={act} onChange={clear} className="space-y-3">
        <div className={formGrid}>
          {a === 'link' ? (
            <Field name="email" title="Verified contact email" required type="email" />
          ) : a === 'draft' ? (
            <label className={fieldLabelClass}>
              Template
              <ChoiceField name="kind" className="w-full">
                {[
                  'confirmation',
                  'upcoming',
                  'receipt',
                  'authorization',
                  'problem',
                  'renewal',
                  'cancellation',
                  'handoff',
                ].map((k) => (
                  <option key={k} value={k}>{fieldLabel(k)}</option>
                ))}
              </ChoiceField>
            </label>
          ) : (
            <Field name="reason" title="Reason and evidence" required />
          )}
          {['replace', 'change', 'extend', 'complimentary', 'cancel', 'commission', 'manual'].includes(a) && (
            <Field
              name="effective"
              title={['extend', 'complimentary'].includes(a) ? 'Cover through' : 'Effective date'}
              type="date"
              required={!['cancel', 'change'].includes(a)}
            />
          )}
          {a === 'handoff' && (
            <>
              {['contact', 'network', 'documentation', 'punchList', 'responsibilities'].map((k) => (
                <Field key={k} name={k} title={fieldLabel(k) + ' (no credentials)'} required />
              ))}
              <Field type="date" name="estimate" title="Estimated Day 1" />
            </>
          )}
          {a === 'manual' && <Field name="invoiceId" title="Settlement invoice ID" required />}
          {['clear', 'replace'].includes(a) && (
            <>
              <label className={fieldLabelClass}>
                Tax decision
                <ChoiceField name="tax" required={a === 'clear'} className="w-full" onChange={(e) => setTax(e.target.value)}>
                  <option value="">Choose</option>
                  <option value="exempt">Verified exempt</option>
                  <option value="verified">Verified inclusive rate</option>
                </ChoiceField>
              </label>
              {a === 'clear' && tax === 'verified' && c.acceptance === 'accepted' &&
                c.migration === 'native' && c.billing_owner === 'stripe' && !c.terms.taxRateId && (
                  <Field name="taxRateId" title="Approved inclusive Stripe tax rate ID (txr_…)" required />
                )}
              <Field type="date" name="priorEnd" title="Prior billing end" />
              <label className={checkRow}>
                <Checkbox name="priorStopped" required /> No competing collection
              </label>
              <label className={checkRow}>
                <Checkbox name="verifiedCredits" required /> Credits confirmed
              </label>
            </>
          )}
          {a === 'commission' && (
            <>
              <Field name="provider" title="Confirmed monitoring provider" required />
              <Field name="system" title="System and scope" required />
              <label className={checkRow}>
                <Checkbox name="fire" /> Fire included and confirmed
              </label>
            </>
          )}
          {a === 'review' && (
            <label className={fieldLabelClass}>
              Review
              <ChoiceField name="reviewId" className="w-full" required>
                {d.reviews
                  .filter((r) => !r.completed_at)
                  .map((r) => (
                    <option key={r.id} value={r.id}>
                      {day(r.due)}
                    </option>
                  ))}
              </ChoiceField>
            </label>
          )}
          {['credit', 'change', 'replace'].includes(a) && (
            <Field
              name="price"
              title={a === 'credit' ? 'Remaining credit ($)' : 'New price ($)'}
              required
              type="number"
            />
          )}
          {['change', 'replace'].includes(a) && (
            <>
              <Field name="tier" title="Amended tier" defaultValue={c.tier} required />
              <label className={fieldLabelClass}>
                Cadence
                <ChoiceField className="w-full" name="cadence" defaultValue={c.cadence}>
                  <option value="annual">Annual</option>
                  <option value="monthly">Monthly</option>
                  <option value="quarterly">Quarterly</option>
                </ChoiceField>
              </label>
              {a === 'change' && (
                <>
                  <Field name="proration" title="Immediate proration ($)" type="number" />
                  <label className={checkRow}>
                    <Checkbox name="approved" /> Immediate change approved
                  </label>
                </>
              )}
              <Terms />
            </>
          )}
        </div>
        {a === 'link' || a === 'draft' ? (
          <>
            <Button type="submit">{a === 'link' ? 'Create private link' : 'Prepare draft'}</Button>
            <p role="status" className="whitespace-pre-wrap">
              {result}
            </p>
            {a === 'link' && result.startsWith('https://') && (
              <Button type="button" onClick={() => navigator.clipboard.writeText(result)}>
                Copy link
              </Button>
            )}
          </>
        ) : (
          footer
        )}
      </form>
    </section>
  );
}
export function ContractDetail({ id }: { id: string }) {
  const { data: d, error } = useQuery<Details>({ queryKey: [url + '/' + id] });
  if (!d) return <p>{error ? 'Unable to load agreement' : 'Loading…'}</p>;
  const c = d.contract;
  const groups = {
    Contacts: d.contacts,
    Equipment: d.equipment,
    Reviews: d.reviews,
    'Agreement versions': d.versions,
    'Consent evidence': d.proof,
    'Invoices and receipts': d.invoices,
    Timeline: d.actions,
    'Communication drafts': d.drafts,
  };
  return (
    <div className="mx-auto max-w-5xl space-y-3 text-sm [overflow-wrap:anywhere]">
      <ServiceTabs />
      <PageHeader title={c.customer} description={c.site + ' · ' + (c.address || 'Confirm address')} />
      <LayoutRow space="section">
        <Link className={link} href={'/customers/' + c.customer_id}>
          CRM
        </Link>
        <Link className={link} href={'/service/sites/' + c.site_id}>
          Site
        </Link>
        {c.job_id && (
          <Link className={link} href={'/projects/' + c.job_id}>
            {c.project}
          </Link>
        )}
      </LayoutRow>
      <section className={box}>
        <h2 className="text-lg font-semibold">
          #{c.number} · {label(c.tier)}
        </h2>
        <p>
          {c.coverage} · {day(c.starts)} through {day(c.ends)}
        </p>
        {c.family === 'monitoring' && (
          <p>
            {c.provider || 'Confirm monitoring station'} · {c.system_ref || 'Verify system'} ·{' '}
            {c.fire ? 'Fire included' : 'Intrusion only'} ·{' '}
            {c.provider_active ? 'Commissioned ' + day(c.provider_active) : 'Activation unconfirmed'}
          </p>
        )}
        {c.terms && (
          <p className="font-medium">
            {usd(c.amount_cents)} / {c.cadence} · {c.billing_owner} · Paid through {day(c.paid_through)} · Next{' '}
            {day(c.next_bill)}
          </p>
        )}
        <Facts data={c.terms || c.instructions} />
      </section>
      {c.terms && (
        <section className={box}>
          <h2 className="font-semibold">Billing and activation</h2>
          <Facts
            data={Object.fromEntries(
              Object.entries(c).filter(
                ([k]) =>
                  ![
                    'site_id',
                    'job_id',
                    'customer_id',
                    'id',
                    'site',
                    'customer',
                    'address',
                    'terms',
                    'instructions',
                    'amount_cents',
                    'stamp',
                  ].includes(k),
              ),
            )}
          />
        </section>
      )}
      <section className={box}>
        <h2 className="font-semibold">Site tickets</h2>
        {!d.tickets.length
          ? 'No tickets at this property.'
          : d.tickets.map((t) => (
              <Link key={t.id} className="block py-2 text-brand" href={'/service/tickets/' + t.id}>
                #{t.number} · {t.title}
              </Link>
            ))}
      </section>
      {d.admin && <Actions d={d} />}
      {Object.entries(groups).map(
        ([k, items]) =>
          items && (
            <details className={box} key={k}>
              <DisclosureSummary density="inline" className="font-medium">
                {k} · {items.length}
              </DisclosureSummary>
              {items.map((x, i) => (
                <div key={i} className="border-t py-2">
                  <Facts data={{ ...x }} />
                </div>
              ))}
            </details>
          ),
      )}
    </div>
  );
}
export function SitePicker({ customer, onChange }: { customer: string; onChange: (id: string) => void }) {
  const { data } = useQuery<{ sites: Site[] }>({ queryKey: ['/api/service/sites'] });
  return (
    <label className={fieldLabelClass}>
      Property
      <ChoiceField className="w-full" onChange={(e) => onChange(e.target.value)}>
        <option value="">Check site match</option>
        {data?.sites
          .filter((s) => s.customerId === customer)
          .map((s) => (
            <option key={s.id} value={s.id}>
              {s.name} · {s.address}
            </option>
          ))}
      </ChoiceField>
    </label>
  );
}
export function TicketActions({
  id,
  customer,
  site,
  permissions: p,
}: {
  id: string;
  customer: string | null;
  site: string | null;
  permissions: { runs: boolean; works: boolean; finances: boolean };
}) {
  const q = useQuery<{ items: Ticket[]; thread: Record<string, unknown>[] }>({ queryKey: [url + '/work/' + id] });
  const [status, set] = useState('');
  const [key, newKey] = useState(() => crypto.randomUUID());
  const t = q.data?.items[0],
    m = t?.commitment;
  async function submit(e: FormEvent<HTMLFormElement>) {
    const f = e.currentTarget,
      v = values(e);
    try {
      await post(url + '/work', {
        ticketId: id,
        channel: v.channel,
        body: v.body,
        sourceRef: v.sourceRef || key,
        nextAction: v.nextAction,
        system: v.system,
        waiting: v.waiting,
        escalation: v.escalation,
        basis: v.basis,
        parts: v.parts,
        photoRef: v.photoRef,
        updateBy: v.updateBy ? new Date(v.updateBy).toISOString() : undefined,
        responded: !!v.responded,
        visible: !!v.visible,
        confirmed: !!v.confirmed,
        safety: !!v.safety,
        costCents: v.cost ? Math.round(+v.cost * 100) : undefined,
      });
      f.reset();
      newKey(crypto.randomUUID());
      set('Update recorded');
      await q.refetch();
    } catch (e) {
      set((e as Error).message);
    }
  }
  return (
    <section className={box + ' mb-4 text-sm'}>
      {m?.safety && (
        <p role="alert" className="font-semibold text-destructive">
          Urgent safety escalation. Follow the emergency and monitoring provider procedure immediately. This desk cannot
          dispatch emergency services.
        </p>
      )}
      <p>
        {m?.next_action || 'Review the next step'}{' '}
        {m?.respond_by && ' · Response due ' + new Date(m.respond_by).toLocaleString()}
      </p>
      {customer && (
        <Link className={link} href={path + '?' + (site ? 'siteId=' + site : 'customerId=' + customer)}>
          Check {site ? 'site' : 'client'} contracts
        </Link>
      )}
      <details>
        <DisclosureSummary>Commitments and conversation · {q.data?.thread.length ?? 0}</DisclosureSummary>
        {t && <Facts data={t as unknown as Record<string, unknown>} />}
        {q.data?.thread.map((x, i) => (
          <div className="my-2 border-t py-2" key={i}>
            <Facts data={x} />
          </div>
        ))}
        {p.works && (
          <form className="space-y-3" onSubmit={submit}>
            <FieldStack>
              <Label htmlFor="ticket-update-body">Update without credentials</Label>
              <Textarea id="ticket-update-body" name="body" rows={2} required maxLength={1000} className="min-h-14" />
            </FieldStack>
            <div className={formGrid}>
              <label className={fieldLabelClass}>
                Channel
                <ChoiceField name="channel" className="w-full">
                  {['staff', 'phone', 'text', 'email', 'in_person'].map((k) => (
                    <option key={k} value={k}>{fieldLabel(k)}</option>
                  ))}
                </ChoiceField>
              </label>
              {['sourceRef', 'system', 'nextAction', 'waiting', 'escalation', 'parts', 'photoRef'].map((k) => (
                <Field key={k} title={fieldLabel(k)} name={k} />
              ))}
              <Field name="updateBy" title="Next update due" type="datetime-local" />
              {p.runs && (
                <label className={fieldLabelClass}>
                  Coverage basis
                  <ChoiceField name="basis" className="w-full">
                    <option value="">Keep current</option>
                    {[
                      'review',
                      'remote',
                      'visit',
                      'discount',
                      'trip fee',
                      'warranty',
                      'punch list',
                      'monitoring',
                      'billable',
                    ].map((k) => (
                      <option key={k} value={k}>{fieldLabel(k)}</option>
                    ))}
                  </ChoiceField>
                </label>
              )}
              {p.runs && p.finances && <Field name="cost" title="Cost ($)" type="number" />}
              {['responded', 'confirmed', 'safety', ...(p.runs ? ['visible'] : [])].map((k, i) => (
                <label key={k} className={checkRow + ' capitalize'}>
                  <Checkbox name={k} />
                  {['First response made', 'Customer confirmed', 'Safety escalation', 'Show on customer portal'][i]}
                </label>
              ))}
            </div>
            <Button type="submit">Record update</Button>
            <p role="status">{status}</p>
          </form>
        )}
      </details>
    </section>
  );
}
