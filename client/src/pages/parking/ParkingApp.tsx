// Parking tickets (Ben, Dec 13; docs/features/parking-tickets.md): the list (your own, or everyone's for people who
// manage tickets, with totals and CSV), the capture page, a ticket, and the settings (auto-pay limit, vehicles).
// ProTech OS reads, tracks and decides; Penny (GrokBot) pays on the PPA site. No card data anywhere.
import { useEffect, useState } from 'react';
import { Link, Route, Switch } from 'wouter';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Camera, Download, Plus, X } from 'lucide-react';
import { PageHeader } from '@/components/page-chrome';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Switch as Toggle } from '@/components/ui/switch';
import { useToast } from '@/hooks/use-toast';
import { put } from '@/lib/api';
import { cn } from '@/lib/utils';
import { dollars, type ParkingListView, type ParkingSettingsView } from '@shared/parking-tickets';
import { NotFoundPage } from '../main';
import { DueBadge, errorText, ParkingTabs, shortDate, StatusBadge, useParkingAccess } from './common';
import { CapturePage } from './capture';
import { TicketPage } from './ticket';

export default function ParkingApp() {
  const a = useParkingAccess();
  return (
    <Switch>
      <Route path="/parking-tickets" component={ListPage} />
      {a.capture && <Route path="/parking-tickets/new" component={CapturePage} />}
      {a.manage && <Route path="/parking-tickets/settings" component={SettingsPage} />}
      <Route path="/parking-tickets/:id">{(p) => (/^[0-9a-f-]{36}$/i.test(p.id) ? <TicketPage key={p.id} id={p.id} /> : <NotFoundPage />)}</Route>
      <Route component={NotFoundPage} />
    </Switch>
  );
}

const FILTERS = [
  { key: 'open', label: 'Not paid yet' },
  { key: 'needs_review', label: 'Needs review' },
  { key: 'awaiting_approval', label: 'Waiting for Ben' },
  { key: 'ready_to_pay', label: 'Ready to pay' },
  { key: 'sent_to_penny', label: 'Sent to Penny' },
  { key: 'paid', label: 'Paid' },
  { key: 'all', label: 'All' },
] as const;

function ListPage() {
  const a = useParkingAccess();
  const [status, setStatus] = useState<string>('open');
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  useEffect(() => { const t = setTimeout(() => setDebounced(q.trim()), 300); return () => clearTimeout(t); }, [q]);
  const url = `/api/parking-tickets?status=${status}${debounced ? `&q=${encodeURIComponent(debounced)}` : ''}`;
  const { data, isLoading, error } = useQuery<ParkingListView>({ queryKey: [url] });
  return (
    <div className="mx-auto max-w-5xl">
      <ParkingTabs />
      <PageHeader
        title="Parking tickets"
        description={a.manage ? 'Every ticket: read by Claude, approved by Ben, paid by Penny on the PPA site.' : 'Your tickets and where each one stands.'}
        actions={
          <>
            {a.manage && <Button variant="outline" asChild><a href="/api/parking-tickets/export.csv" download data-testid="link-parking-csv"><Download /> CSV</a></Button>}
            {a.capture && <Button asChild><Link href="/parking-tickets/new" data-testid="button-new-ticket"><Camera /> Parking ticket</Link></Button>}
          </>
        }
      />
      {data?.totals && <Totals totals={data.totals} />}
      <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-center">
        <div className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-1" role="group" aria-label="Show">
          {FILTERS.map((f) => (
            <button
              key={f.key} onClick={() => setStatus(f.key)} aria-pressed={status === f.key}
              className={cn('shrink-0 rounded-full border px-3 py-1 text-sm touch:min-h-10', status === f.key ? 'border-primary bg-primary text-primary-foreground' : 'hover:bg-accent')}
              data-testid={`filter-parking-${f.key}`}
            >{f.label}</button>
          ))}
        </div>
        {a.manage && <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Ticket, plate, vehicle or person" className="h-10 text-base sm:ml-auto sm:max-w-64 md:text-sm" aria-label="Search tickets" data-testid="input-parking-search" />}
      </div>
      {isLoading && <p className="py-8 text-center text-sm text-muted-foreground">Loading…</p>}
      {error && <p className="py-8 text-center text-sm text-destructive">{errorText(error)}</p>}
      {data && !data.tickets.length && (
        <p className="py-10 text-center text-sm text-muted-foreground" data-testid="text-no-tickets">
          {status === 'open' ? 'No unpaid tickets.' : 'No tickets here.'}{a.capture ? ' Got one on the van? Tap “Parking ticket”.' : ''}
        </p>
      )}
      <div className="space-y-2" data-testid="list-parking-tickets">
        {data?.tickets.map((t) => (
          <Link key={t.id} href={`/parking-tickets/${t.id}`} className="flex min-h-16 items-center gap-3 rounded-lg border bg-card p-3 hover:bg-accent/50" data-testid={`row-ticket-${t.id}`}>
            {t.images[0]
              ? <img src={t.images[0].thumbUrl} alt="" className="size-12 shrink-0 rounded object-cover" loading="lazy" />
              : <span className="flex size-12 shrink-0 items-center justify-center rounded bg-muted text-muted-foreground"><Camera className="size-5" /></span>}
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium">{t.citationNumber ? `#${t.citationNumber}` : t.readStatus === 'pending' || t.readStatus === 'reading' ? 'Reading…' : 'No number yet'}{t.plate ? ` · ${t.plate}${t.plateState ? ` ${t.plateState}` : ''}` : ''}</span>
              <span className="block truncate text-xs text-muted-foreground">{[t.vehicle, a.manage ? t.takenBy.name : null, shortDate(t.createdAt), t.dueDate ? `due ${t.dueDate}` : null].filter(Boolean).join(' · ')}</span>
            </span>
            <span className="flex shrink-0 flex-col items-end gap-1">
              <span className="font-mono text-sm tabular-nums">{dollars(t.status === 'paid' ? t.payment?.amountCents : t.payAmountCents)}</span>
              <span className="flex gap-1"><DueBadge t={t} /><StatusBadge t={t} /></span>
            </span>
          </Link>
        ))}
      </div>
    </div>
  );
}

function Totals({ totals }: { totals: NonNullable<ParkingListView['totals']> }) {
  const month = new Date().toLocaleDateString('en-CA').slice(0, 7);
  const now = totals.byMonth.find((m) => m.month === month);
  const block = (title: string, rows: Array<{ label: string; count: number; cents: number }>, testId: string) => (
    <Card data-testid={testId}>
      <CardHeader className="pb-2"><CardTitle className="text-sm">{title}</CardTitle></CardHeader>
      <CardContent className="space-y-1 text-sm">
        {rows.length ? rows.slice(0, 5).map((r) => (
          <div key={r.label} className="flex justify-between gap-2"><span className="min-w-0 truncate">{r.label} <span className="text-muted-foreground">({r.count})</span></span><span className="font-mono tabular-nums">{dollars(r.cents)}</span></div>
        )) : <p className="text-muted-foreground">Nothing yet.</p>}
      </CardContent>
    </Card>
  );
  return (
    <div className="mb-5 grid grid-cols-1 gap-3 md:grid-cols-3" data-testid="parking-totals">
      {block(`By month${now ? ` · this month ${dollars(now.cents)}` : ''}`, totals.byMonth.map((m) => ({ label: new Date(`${m.month}-15T12:00:00`).toLocaleDateString('en-US', { month: 'long', year: 'numeric' }), count: m.count, cents: m.cents })), 'totals-month')}
      {block('By person', totals.byPerson.map((p) => ({ label: p.name, count: p.count, cents: p.cents })), 'totals-person')}
      {block('By vehicle', totals.byVehicle.map((v) => ({ label: v.vehicle, count: v.count, cents: v.cents })), 'totals-vehicle')}
    </div>
  );
}

function SettingsPage() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { data } = useQuery<ParkingSettingsView>({ queryKey: ['/api/parking-tickets/settings'] });
  const [limit, setLimit] = useState('');
  const [vehicle, setVehicle] = useState('');
  useEffect(() => { if (data) setLimit(data.autoPayLimitCents != null ? String(data.autoPayLimitCents / 100) : ''); }, [data]);
  const save = useMutation({
    mutationFn: (body: Record<string, unknown>) => put<ParkingSettingsView>('/api/parking-tickets/settings', body),
    onSuccess: (v) => { qc.setQueryData(['/api/parking-tickets/settings'], v); toast({ title: 'Saved' }); },
    onError: (err) => toast({ title: 'Not saved', description: errorText(err), variant: 'destructive' }),
  });
  if (!data) return <div className="mx-auto max-w-3xl"><ParkingTabs /><p className="text-sm text-muted-foreground">Loading…</p></div>;
  const on = data.autoPayLimitCents != null;
  const limitCents = Math.round(Number(limit) * 100);
  return (
    <div className="mx-auto max-w-3xl">
      <ParkingTabs />
      <PageHeader title="Parking ticket settings" description="When a ticket may be paid without asking Ben, and the vehicles to pick from." />
      <div className="grid grid-cols-1 gap-4">
        <Card>
          <CardHeader><CardTitle className="text-base">Pay automatically</CardTitle></CardHeader>
          <CardContent className="space-y-3 text-sm">
            <label className="flex min-h-10 items-center justify-between gap-3">
              <span>Pay automatically up to a limit <span className="block text-xs text-muted-foreground">Off: every ticket waits for Ben’s yes in the inbox. Tickets Claude was unsure of, that a person changed, or not from the PPA always wait for Ben.</span></span>
              <Toggle
                checked={on} disabled={!data.canEditLimit || save.isPending} data-testid="switch-autopay"
                onCheckedChange={(v) => save.mutate({ autoPayLimitCents: v ? Math.max(100, limitCents || 5000) : null })}
              />
            </label>
            {on && (
              <form className="flex items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (limitCents >= 100) save.mutate({ autoPayLimitCents: limitCents }); }}>
                <label className="flex-1 text-sm">Up to (dollars)
                  <Input inputMode="decimal" value={limit} onChange={(e) => setLimit(e.target.value)} disabled={!data.canEditLimit} className="mt-1 h-10 text-base md:text-sm" data-testid="input-autopay-limit" />
                </label>
                {data.canEditLimit && <Button type="submit" disabled={save.isPending || !(limitCents >= 100)} data-testid="button-save-limit">Save</Button>}
              </form>
            )}
            {!data.canEditLimit && <p className="text-xs text-muted-foreground">Only Ben (an admin) changes this.</p>}
            <p className="text-xs text-muted-foreground">Telling Penny right away: Admin → Automations → “Parking ticket ready: tell Penny” (off until Ben switches it on; sending also needs OUTBOUND_ENABLED). Penny can always see approved tickets with her tools.</p>
            <p className="text-xs text-muted-foreground" data-testid="text-claude-ready">{data.claudeReady ? 'Claude reads ticket photos.' : 'No Claude key is set: tickets are saved as “needs reading” and typed in by hand. Add the key on Admin → Integrations.'}</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle className="text-base">Vehicles</CardTitle></CardHeader>
          <CardContent className="space-y-3 text-sm">
            <p className="text-muted-foreground">The short list technicians pick from (they can also type another).</p>
            <ul className="space-y-1" data-testid="list-vehicles">
              {data.vehicles.map((v) => (
                <li key={v} className="flex min-h-10 items-center justify-between gap-2 rounded-md border px-3">
                  <span className="truncate">{v}</span>
                  {data.canEditVehicles && <Button variant="ghost" size="icon" aria-label={`Remove ${v}`} onClick={() => save.mutate({ vehicles: data.vehicles.filter((x) => x !== v) })}><X /></Button>}
                </li>
              ))}
              {!data.vehicles.length && <li className="text-muted-foreground">No vehicles yet.</li>}
            </ul>
            {data.canEditVehicles && (
              <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (vehicle.trim()) { save.mutate({ vehicles: [...data.vehicles, vehicle.trim()] }); setVehicle(''); } }}>
                <Input value={vehicle} onChange={(e) => setVehicle(e.target.value)} placeholder="Van 3 (Ford Transit)" className="h-10 text-base md:text-sm" aria-label="New vehicle" data-testid="input-new-vehicle" />
                <Button type="submit" variant="outline" disabled={!vehicle.trim() || save.isPending} data-testid="button-add-vehicle"><Plus /> Add</Button>
              </form>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
