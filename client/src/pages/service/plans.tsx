import { DisclosureSummary } from '@/components/ui/disclosure';
import { LayoutRow } from '@/components/ui/layout-stack';
import { EmptyState } from '@/components/ds/empty-state';
import { ChoiceField } from '@/components/ui/choice-field';
import { PageTools } from '@/shell/PageTools';
import { PageSearch } from '../money/common';
import { SitePicker } from './Contracts';
// Service plans (SVC-040..046): Essentials+, Priority, Proactive and Signature; annual billing 10% off (the default).
// These plans track manual renewals. Automatic Stripe billing belongs to Contracts.
// The server omits prices for users without pricing permission.
import { renewalDate } from '@shared/service';
import { LoadError } from '@/components/load-error';
import { useState } from 'react';
import { Link } from 'wouter';
import { useQuery } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { PageHeader } from '@/components/page-chrome';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { FieldStack } from '@/components/ui/field-stack';
import { Label } from '@/components/ui/label';
import { post } from '@/lib/api';
import { planTier } from '@shared/service';
import { Chip, longDay, todayYmd, useAct, usd } from '../money/common';
import { CustomerPicker, serviceForm, ServiceTabs, type ServicePermissions } from './common';
import { row, rows, Section } from '../clean-kit';

interface Plan {
  id: string; customerId: string; customerName: string; siteName: string | null; tier: string; billingPeriod: string; startDate: string; renewalDate: string; status: string;
  renewalApproval: string; billingSetup: string; jobId: string | null; priceCents?: number;
}
interface PlansView { tiers: Array<{ key: string; name: string; monthlyCents?: number; annualCents?: number }>; plans: Plan[]; stripe: { label: string }; permissions: ServicePermissions }

const RENEWAL: Record<string, { label: string; tone: 'muted' | 'warn' | 'good' | 'bad' }> = {
  none: { label: 'Renews automatically', tone: 'muted' }, pending: { label: 'Renewal waiting for Ben', tone: 'warn' }, approved: { label: 'Renewal approved', tone: 'good' }, declined: { label: 'Ends at renewal', tone: 'bad' },
};

export function PlansPage() {
  const act = useAct();
  const [status, setStatus] = useState('active');
  const [adding, setAdding] = useState(false);
  const { data, isLoading, error, refetch } = useQuery<PlansView>({ queryKey: [`/api/service/plans?status=${status}`] });
  const perm = data?.permissions;
  const [query, setQuery] = useState('');
  const matches = data?.plans.filter(p => [p.customerName, p.siteName, planTier(p.tier)?.name ?? p.tier]
    .join(' ').toLowerCase().includes(query.trim().toLowerCase())) ?? [];
  return (
    <div className="w-full min-w-0">
      <ServiceTabs />
      <PageHeader title="Service plans" description="Review coverage, renewal dates and pending approvals." className="mb-4" />
      <PageTools
        search={<PageSearch aria-label="Search plans" placeholder="Search plans" value={query} onChange={e => setQuery(e.target.value)} />}
        action={perm?.runs && <Button size="sm" onClick={() => setAdding(true)} data-testid="button-new-plan"><Plus /> <span>Enroll<span className="max-[375px]:sr-only"> a client</span></span></Button>}
        filters={<ChoiceField density="compact" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Which plans"><option value="active">Active</option><option value="cancelled">Ended</option><option value="all">All</option></ChoiceField>}
      />
      {data && (
        <Section className="mb-5" bodyClassName={rows} bodyTestId="list-plan-tiers">
          {data.tiers.map((t) => (
            <div key={t.key} className={row}>
              <span className="min-w-0"><span className="block font-medium">{t.name}</span>
                {t.monthlyCents != null && <span className="block text-xs text-muted-foreground">{usd(t.monthlyCents)}/month · {usd(t.annualCents)}/year</span>}</span>
              <span className="shrink-0 text-xs text-muted-foreground">{data.plans.filter((p) => p.tier === t.key && p.status === 'active').length} active</span>
            </div>
          ))}
        </Section>
      )}
      <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2">
        {data && <span className="text-xs text-muted-foreground" data-testid="text-stripe-status">{data.stripe.label}</span>}
      </div>
      {error ? <LoadError label="service plans" error={error} retry={() => void refetch()} /> : isLoading || !data ? <p className="text-sm text-muted-foreground">Loading…</p> : matches.length === 0 ? (
        <Section>
          <EmptyState density="compact" testId="text-no-plans"
            title={query.trim() ? 'No matching plans.' : status === 'active' ? 'No active plans' : status === 'cancelled' ? 'No ended plans' : 'No plans yet'}
            onClearFilter={query.trim() ? () => setQuery('') : undefined} />
        </Section>
      ) : (
        <Section bodyClassName={rows}>
          {matches.map((p) => (
            <div key={p.id} className="grid gap-3 px-4 py-3 text-sm xl:grid-cols-[minmax(0,1fr)_14rem_21rem] xl:items-center [overflow-wrap:anywhere]" data-testid={`card-plan-${p.id}`}>
                <div className="min-w-0">
                  <Link href={`/customers/${p.customerId}`} className="font-medium hover:underline touch:inline-flex touch:items-center">{p.customerName}</Link>
                  <div className="text-xs text-muted-foreground">{planTier(p.tier)?.name ?? p.tier} · {p.billingPeriod === 'annual' ? 'yearly' : 'monthly'}{p.priceCents != null ? ` · ${usd(p.priceCents)}` : ''} · since {longDay(p.startDate)}{p.siteName ? ` · ${p.siteName}` : ''}</div>
                </div>
                <LayoutRow className="xl:flex-col xl:items-start">
                  {p.status === 'active' ? <>
                    <Chip tone={RENEWAL[p.renewalApproval]?.tone ?? 'muted'} testId={`renewal-${p.id}`}>{RENEWAL[p.renewalApproval]?.label ?? p.renewalApproval}</Chip>
                    <span className="text-xs text-muted-foreground">Renews {longDay(p.renewalDate)}</span>
                </> : <Chip>Ended</Chip>}
                </LayoutRow>
                {p.status === 'active' && (perm?.approve || perm?.runs) && (
                  <LayoutRow className="xl:justify-end">
                    {perm?.approve && p.renewalApproval !== 'approved' && <Button size="sm" variant="outline" onClick={() => act(() => post(`/api/service/plans/${p.id}/renewal`, { decision: 'approve' }), 'Renewal approved')} data-testid={`button-approve-renewal-${p.id}`}>Approve renewal</Button>}
                    {perm?.approve && p.renewalApproval !== 'declined' && <Button size="sm" variant="ghost" onClick={() => act(() => post(`/api/service/plans/${p.id}/renewal`, { decision: 'decline' }), 'It will end at renewal')}>Not renewing</Button>}
                    {perm?.runs && <details className="text-sm">
                      <DisclosureSummary className="px-2 text-muted-foreground">More</DisclosureSummary>
                      <Button size="sm" variant="ghost" tone="destructive" onClick={() => window.confirm('End the plan for ' + p.customerName + ' immediately?') && act(() => post(`/api/service/plans/${p.id}/cancel`), 'Plan ended')}>End now</Button>
                    </details>}
                  </LayoutRow>
                )}
            </div>
          ))}
        </Section>
      )}
      {adding && <EnrollDialog tiers={data?.tiers ?? []} onClose={() => setAdding(false)} />}
    </div>
  );
}

function EnrollDialog({ tiers, onClose }: { tiers: PlansView['tiers']; onClose: () => void }) {
  const act = useAct();
  const [siteId,pick]=useState(''); const [customer, setCustomer] = useState<{ id: string; name: string } | null>(null);
  const [tier, setTier] = useState('priority');
  const [period, setPeriod] = useState('annual');
  const [start, setStart] = useState(todayYmd());
  const selected = tiers.find(t => t.key === tier);
  const price = period === 'annual' ? selected?.annualCents : selected?.monthlyCents;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className={`max-w-md ${serviceForm}`}>
        <DialogHeader><DialogTitle>Enroll a client</DialogTitle><DialogDescription>Nothing is charged from ProTech OS; this records the plan and its renewal date.</DialogDescription></DialogHeader>
        <div className="grid min-w-0 gap-3">
          <FieldStack><Label htmlFor="input-plan-customer">Client</Label><CustomerPicker value={customer} onChange={v=>{setCustomer(v);pick('')}} testId="input-plan-customer" /></FieldStack>{customer&&<SitePicker customer={customer.id} onChange={pick}/>}
          <FieldStack><Label htmlFor="pl-tier">Plan</Label>
            <ChoiceField id="pl-tier" className="w-full" value={tier} onChange={(e) => setTier(e.target.value)} data-testid="select-new-plan-tier">{tiers.map((t) => <option key={t.key} value={t.key}>{t.name}{t.monthlyCents != null ? ` (${usd(t.monthlyCents)}/month)` : ''}</option>)}</ChoiceField></FieldStack>
          <div className="grid gap-3 sm:grid-cols-2">
            <FieldStack><Label htmlFor="pl-period">Billing</Label><ChoiceField id="pl-period" className="w-full" value={period} onChange={(e) => setPeriod(e.target.value)}><option value="annual">Yearly (10% off)</option><option value="monthly">Monthly</option></ChoiceField></FieldStack>
            <FieldStack><Label htmlFor="pl-start">Starts</Label><Input id="pl-start" type="date" value={start} onChange={(e) => setStart(e.target.value)} /></FieldStack>
          </div>
        </div>
        <p role="status" className="rounded-xl bg-surface-sunk p-3 text-sm">
          {selected?.name} · {price != null && usd(price)} {period === 'annual' ? 'yearly' : 'monthly'}{start && ' · Starts ' + longDay(start)}
          {start && <span className="mt-1 block">First renewal · {longDay(renewalDate(start, period === 'annual' ? 'annual' : 'monthly'))}</span>}
        </p>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button disabled={!customer} data-testid="button-save-new-plan" onClick={async () => { if (await act(() => post('/api/service/plans', { customerId: customer!.id, siteId:siteId||undefined,tier, billingPeriod: period, startDate: start }), 'Enrolled')) onClose(); }}>Enroll</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
