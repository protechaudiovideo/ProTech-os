import { PageTools } from '@/shell/PageTools';
// Parking tickets (Ben, Dec 13; docs/features/parking-tickets.md): the list (your own, or everyone's for people who
// manage tickets, with totals and CSV), the capture page, a ticket, and the settings (auto-pay limit, vehicles).
// ProTech OS reads, tracks and decides; Penny (GrokBot) pays on the PPA site. No card data anywhere.
import { LoadError } from '@/components/load-error';
import { useEffect, useState } from 'react';
import { Link, Route, Switch } from 'wouter';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Camera, Search, Download, Plus, X } from 'lucide-react';
import { PageHeader } from '@/components/page-chrome';
import { Button } from '@/components/ui/button';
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
import { FilterBar, Pad, Section } from '../clean-kit';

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
        title={a.manage ? "Tickets" : "My tickets"}
        description={a.manage ? 'Review parking tickets, approvals and payments.' : 'Your tickets and where each one stands.'}
        className="mb-4"
      />
      <PageTools
        search={a.manage && (
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 z-10 size-4 -translate-y-1/2 text-ink-muted" />
            <Input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search tickets" className="pl-9" aria-label="Search tickets by ticket, plate, vehicle or person" data-testid="input-parking-search" />
          </div>
        )}
        action={a.capture && <Button size="sm" asChild><Link href="/parking-tickets/new" aria-label="New parking ticket" data-testid="button-new-ticket"><Camera /> <span>New</span></Link></Button>}
      />
      <div className="mb-3 flex flex-wrap items-start gap-2">
        <select aria-label="Ticket status" className="h-10 min-w-0 flex-1 rounded-xl border border-line bg-surface px-3 text-sm md:hidden" value={status} onChange={e => setStatus(e.target.value)}>
          {FILTERS.map(f => <option key={f.key} value={f.key}>{f.label}{status === f.key && data ? ' (' + data.tickets.length + ')' : ''}</option>)}
        </select>
        <FilterBar className="hidden min-w-0 flex-1 md:flex">
        <div className="inline-flex max-w-full gap-[2px] overflow-x-auto rounded-lg bg-surface-sunk p-[2px]" role="group" aria-label="Show">
          {FILTERS.map((f) => (
            <button
              key={f.key} type="button" onClick={() => setStatus(f.key)} aria-pressed={status === f.key}
              className={cn('h-10 sm:h-8 shrink-0 whitespace-nowrap rounded-md px-2.5 text-[13px] font-medium', status === f.key ? 'bg-surface text-ink shadow-card' : 'text-ink-muted hover:text-ink')}
              data-testid={`filter-parking-${f.key}`}
            >{f.label}</button>
          ))}
        </div>
        </FilterBar>
        {(a.manage || data?.totals) && <details className="group open:w-full">
          <summary className="min-h-10 cursor-pointer rounded-xl bg-surface-sunk px-3 py-2.5 text-sm font-medium">Reports</summary>
          <div className="mt-2 space-y-3">
            {a.manage && <Button size="sm" variant="outline" asChild><a href="/api/parking-tickets/export.csv" download data-testid="link-parking-csv"><Download /> CSV</a></Button>}
            {data?.totals && <Totals totals={data.totals} />}
          </div>
        </details>}
      </div>
      {isLoading && <p className="py-8 text-center text-sm text-muted-foreground">Loading…</p>}
      {error && <p className="py-8 text-center text-sm text-destructive">{errorText(error)}</p>}
      {data && !data.tickets.length && (
        <p className="py-10 text-center text-sm text-muted-foreground" data-testid="text-no-tickets">
          {status === 'open' ? 'No unpaid tickets.' : 'No tickets here.'}{a.capture ? ' Got one on the van? Tap “New”.' : ''}
        </p>
      )}
      <div className={cn('divide-y divide-line overflow-hidden rounded-xl bg-surface ring-1 ring-line/70', !data?.tickets.length && 'hidden')} data-testid="list-parking-tickets">
        {data?.tickets.map((t) => (
          <Link key={t.id} href={`/parking-tickets/${t.id}`} className="flex min-h-14 items-center gap-3 px-3 py-2 text-inherit no-underline hover:bg-surface-sunk/60 active:bg-surface-sunk" data-testid={`row-ticket-${t.id}`}>
            {t.images[0]
              ? <img src={t.images[0].thumbUrl} alt="" className="size-10 shrink-0 rounded-lg object-cover" loading="lazy" />
              : <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-surface-sunk text-ink-muted"><Camera className="size-4" /></span>}
            <span className="min-w-0 flex-1">
              <span className="block break-words text-sm font-medium">{t.citationNumber ? `#${t.citationNumber}` : t.readStatus === 'pending' || t.readStatus === 'reading' ? 'Reading…' : 'No number yet'}{t.plate ? ` · ${t.plate}${t.plateState ? ` ${t.plateState}` : ''}` : ''}</span>
              <span className="block text-xs text-muted-foreground">{[t.vehicle, a.manage ? t.takenBy.name : null, shortDate(t.createdAt), t.dueDate ? `due ${t.dueDate}` : null].filter(Boolean).join(' · ')}</span>
            </span>
            <span className="flex shrink-0 flex-col items-end gap-0.5">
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
    <Section title={title} testId={testId} bodyClassName="divide-y divide-line">
        {rows.length ? rows.slice(0, 5).map((r) => (
          <div key={r.label} className="flex justify-between gap-2 px-4 py-1.5 text-[13px]"><span className="min-w-0 truncate">{r.label} <span className="text-muted-foreground">({r.count})</span></span><span className="font-mono tabular-nums">{dollars(r.cents)}</span></div>
        )) : <p className="px-4 py-1.5 text-[13px] text-muted-foreground">Nothing yet.</p>}
    </Section>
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
  const { data, error, refetch } = useQuery<ParkingSettingsView>({ queryKey: ['/api/parking-tickets/settings'] });
  const [limit, setLimit] = useState('');
  const [vehicle, setVehicle] = useState('');
  useEffect(() => { if (data) setLimit(data.autoPayLimitCents != null ? String(data.autoPayLimitCents / 100) : ''); }, [data]);
  const save = useMutation({
    mutationFn: (body: Record<string, unknown>) => put<ParkingSettingsView>('/api/parking-tickets/settings', body),
    onSuccess: (v) => { qc.setQueryData(['/api/parking-tickets/settings'], v); toast({ title: 'Saved' }); },
    onError: (err) => toast({ title: 'Not saved', description: errorText(err), variant: 'destructive' }),
  });
  if (error && !data) return <div className="mx-auto max-w-3xl"><ParkingTabs /><LoadError label="parking settings" error={error} retry={() => void refetch()} /></div>;
  if (!data) return <div className="mx-auto max-w-3xl"><ParkingTabs /><p className="text-sm text-muted-foreground">Loading…</p></div>;
  const on = data.autoPayLimitCents != null;
  const limitCents = Math.round(Number(limit) * 100);
  return (
    <div className="mx-auto max-w-3xl">
      <ParkingTabs />
      <PageHeader title="Parking ticket settings" description="When a ticket may be paid without asking Ben, and the vehicles to pick from." className="mb-4" />
      <div className="grid grid-cols-1 gap-5">
        <Section title="Pay automatically">
          <Pad>
            <p className="mb-2 text-sm font-medium">{on ? 'Current limit · ' + dollars(data.autoPayLimitCents) : 'Every ticket requires approval.'}</p>
            <label className="flex min-h-10 items-center justify-between gap-3">
              <span>Pay automatically up to a limit <span className="block text-xs text-muted-foreground">Off: every ticket waits for Ben’s yes in the inbox. Unverified, edited and non-PPA tickets always wait for Ben.</span></span>
              <Toggle
                checked={on} disabled={!data.canEditLimit || save.isPending} data-testid="switch-autopay"
                onCheckedChange={(v) => save.mutate({ autoPayLimitCents: v ? Math.max(100, limitCents || 5000) : null })}
              />
            </label>
            {on && (
              <form className="flex items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (limitCents >= 100) save.mutate({ autoPayLimitCents: limitCents }); }}>
                <label className="flex-1 text-sm">Up to (dollars)
                  <Input inputMode="decimal" value={limit} onChange={(e) => setLimit(e.target.value)} disabled={!data.canEditLimit} className="mt-1 h-9" data-testid="input-autopay-limit" />
                </label>
                {data.canEditLimit && <Button type="submit" className="h-9" disabled={save.isPending || !(limitCents >= 100)} data-testid="button-save-limit">Save</Button>}
              </form>
            )}
            {!data.canEditLimit && <p className="text-xs text-muted-foreground">Only Ben (an admin) changes this.</p>}
            <p className="text-xs text-muted-foreground">Telling Penny right away: Admin → Automations → “Parking ticket ready: tell Penny” (off until Ben switches it on; sending also needs OUTBOUND_ENABLED). Penny can always see approved tickets with her tools.</p>
            <details className="mt-2">
              <summary className="cursor-pointer py-2 text-sm text-brand">Ticket reading setup</summary>
              <p className="text-xs text-muted-foreground" data-testid="text-claude-ready">{data.claudeReady ? 'Claude reads ticket photos.' : 'Automatic reading is off. Enter ticket details by hand.'}</p>
            </details>
          </Pad>
        </Section>
        <Section title="Vehicles">
          <Pad>
            <p className="text-muted-foreground">The short list technicians pick from (they can also type another).</p>
            <ul className="-mx-4 divide-y divide-line border-y border-line" data-testid="list-vehicles">
              {data.vehicles.map((v) => (
                <li key={v} className="flex min-h-10 items-center justify-between gap-2 px-4">
                  <span className="truncate">{v}</span>
                  {data.canEditVehicles && <Button variant="ghost" size="icon" className="size-8" aria-label={`Remove ${v}`} onClick={() => save.mutate({ vehicles: data.vehicles.filter((x) => x !== v) })}><X /></Button>}
                </li>
              ))}
              {!data.vehicles.length && <li className="px-4 py-2 text-muted-foreground">No vehicles yet.</li>}
            </ul>
            {data.canEditVehicles && (
              <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (vehicle.trim()) { save.mutate({ vehicles: [...data.vehicles, vehicle.trim()] }); setVehicle(''); } }}>
                <Input value={vehicle} onChange={(e) => setVehicle(e.target.value)} placeholder="Van 3 (Ford Transit)" className="h-9" aria-label="New vehicle" data-testid="input-new-vehicle" />
                <Button type="submit" variant="outline" className="h-9" disabled={!vehicle.trim() || save.isPending} data-testid="button-add-vehicle"><Plus /> Add</Button>
              </form>
            )}
          </Pad>
        </Section>
      </div>
    </div>
  );
}
