// Service plans (SVC-040..046): Essentials+, Priority, Proactive and Signature; annual billing 10% off (the default).
// Enroll a client, cancel, and (admins) approve or decline a renewal. Stripe billing is prepared only: nothing is
// charged from ProTech OS. Prices show only for people who see prices (the server leaves them out otherwise).
import { useState } from 'react';
import { Link } from 'wouter';
import { useQuery } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { PageHeader } from '@/components/page-chrome';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { post } from '@/lib/api';
import { planTier } from '@shared/service';
import { Chip, longDay, nativeSelect, todayYmd, useAct, usd } from '../money/common';
import { CustomerPicker, ServiceTabs, type ServicePermissions } from './common';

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
  const { data, isLoading } = useQuery<PlansView>({ queryKey: [`/api/service/plans?status=${status}`] });
  const perm = data?.permissions;
  return (
    <div className="mx-auto max-w-6xl">
      <ServiceTabs />
      <PageHeader title="Service plans" description="Who is on a plan, when it renews, and the renewals waiting for Ben."
        actions={perm?.runs && <Button onClick={() => setAdding(true)} data-testid="button-new-plan"><Plus /> Enroll a client</Button>} />
      {data && (
        <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4" data-testid="list-plan-tiers">
          {data.tiers.map((t) => (
            <Card key={t.key}><CardContent className="py-3">
              <div className="font-medium">{t.name}</div>
              {t.monthlyCents != null && <div className="text-xs text-muted-foreground">{usd(t.monthlyCents)}/month · {usd(t.annualCents)}/year</div>}
              <div className="mt-1 text-xs text-muted-foreground">{data.plans.filter((p) => p.tier === t.key && p.status === 'active').length} active</div>
            </CardContent></Card>
          ))}
        </div>
      )}
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <select className={`${nativeSelect} w-40`} value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Which plans"><option value="active">Active</option><option value="cancelled">Ended</option><option value="all">All</option></select>
        {data && <span className="text-xs text-muted-foreground" data-testid="text-stripe-status">Stripe: {data.stripe.label}</span>}
      </div>
      {isLoading || !data ? <p className="text-sm text-muted-foreground">Loading…</p> : data.plans.length === 0 ? (
        <Card><CardContent className="py-10 text-center text-sm text-muted-foreground" data-testid="text-no-plans">No plans here.</CardContent></Card>
      ) : (
        <div className="space-y-2">
          {data.plans.map((p) => (
            <Card key={p.id} data-testid={`card-plan-${p.id}`}>
              <CardContent className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
                <div className="min-w-0">
                  <Link href={`/customers/${p.customerId}`} className="font-medium hover:underline touch:inline-flex touch:items-center">{p.customerName}</Link>
                  <div className="text-xs text-muted-foreground">{planTier(p.tier)?.name ?? p.tier} · {p.billingPeriod === 'annual' ? 'yearly' : 'monthly'}{p.priceCents != null ? ` · ${usd(p.priceCents)}` : ''} · since {longDay(p.startDate)}{p.siteName ? ` · ${p.siteName}` : ''}</div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {p.status === 'active' ? <>
                    <span className="text-xs text-muted-foreground">Renews {longDay(p.renewalDate)}</span>
                    <Chip tone={RENEWAL[p.renewalApproval]?.tone ?? 'muted'} testId={`renewal-${p.id}`}>{RENEWAL[p.renewalApproval]?.label ?? p.renewalApproval}</Chip>
                    {perm?.approve && p.renewalApproval !== 'approved' && <Button size="sm" variant="outline" onClick={() => act(() => post(`/api/service/plans/${p.id}/renewal`, { decision: 'approve' }), 'Renewal approved')} data-testid={`button-approve-renewal-${p.id}`}>Approve renewal</Button>}
                    {perm?.approve && p.renewalApproval !== 'declined' && <Button size="sm" variant="ghost" onClick={() => act(() => post(`/api/service/plans/${p.id}/renewal`, { decision: 'decline' }), 'It will end at renewal')}>Not renewing</Button>}
                    {perm?.runs && <Button size="sm" variant="ghost" onClick={() => window.confirm('End this plan now?') && act(() => post(`/api/service/plans/${p.id}/cancel`), 'Plan ended')}>End now</Button>}
                  </> : <Chip>Ended</Chip>}
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
      {adding && <EnrollDialog tiers={data?.tiers ?? []} onClose={() => setAdding(false)} />}
    </div>
  );
}

function EnrollDialog({ tiers, onClose }: { tiers: PlansView['tiers']; onClose: () => void }) {
  const act = useAct();
  const [customer, setCustomer] = useState<{ id: string; name: string } | null>(null);
  const [tier, setTier] = useState('priority');
  const [period, setPeriod] = useState('annual');
  const [start, setStart] = useState(todayYmd());
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle>Enroll a client</DialogTitle><DialogDescription>Nothing is charged from ProTech OS; this records the plan and its renewal date.</DialogDescription></DialogHeader>
        <div className="grid gap-3">
          <div className="grid gap-1.5"><Label>Client</Label><CustomerPicker value={customer} onChange={setCustomer} testId="input-plan-customer" /></div>
          <div className="grid gap-1.5"><Label htmlFor="pl-tier">Plan</Label>
            <select id="pl-tier" className={nativeSelect} value={tier} onChange={(e) => setTier(e.target.value)} data-testid="select-new-plan-tier">{tiers.map((t) => <option key={t.key} value={t.key}>{t.name}{t.monthlyCents != null ? ` (${usd(t.monthlyCents)}/month)` : ''}</option>)}</select></div>
          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-1.5"><Label htmlFor="pl-period">Billing</Label><select id="pl-period" className={nativeSelect} value={period} onChange={(e) => setPeriod(e.target.value)}><option value="annual">Yearly (10% off)</option><option value="monthly">Monthly</option></select></div>
            <div className="grid gap-1.5"><Label htmlFor="pl-start">Starts</Label><Input id="pl-start" type="date" value={start} onChange={(e) => setStart(e.target.value)} /></div>
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button disabled={!customer} data-testid="button-save-new-plan" onClick={async () => { if (await act(() => post('/api/service/plans', { customerId: customer!.id, tier, billingPeriod: period, startDate: start }), 'Enrolled')) onClose(); }}>Enroll</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
