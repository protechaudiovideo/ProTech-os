import { SearchAddButton } from '@/components/ds/search-dock';
import { groupedRows } from '@/components/ui/collection-styles';
import { ChoiceField } from '@/components/ui/choice-field';
import { fieldLabelClass } from '@/components/ui/kit-styles';
import { Segmented } from '@/components/ds/segmented';
import { PageTools } from '@/shell/PageTools';
// Parking tickets (Ben, Dec 13; docs/features/parking-tickets.md): the list (your own, or everyone's for people who
// manage tickets, with totals and CSV), the capture page, a ticket, and the settings (auto-pay limit, vehicles).
// ProTech OS reads, tracks and decides; Penny (GrokBot) pays on the PPA site. No card data anywhere.
import { LoadError } from '@/components/load-error';
import { useEffect, useState } from 'react';
import { Link, Route, Switch } from 'wouter';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { SearchField } from '@/components/ui/search-field';
import { EmptyState } from '@/components/ds/empty-state';
import { Camera, Download, Plus, X } from 'lucide-react';
import { PageHeader } from '@/components/page-chrome';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch as Toggle } from '@/components/ui/switch';
import { useToast } from '@/hooks/use-toast';
import { put } from '@/lib/api';
import { cn } from '@/lib/utils';
import { dollars, type ParkingListView, type ParkingSettingsView } from '@shared/parking-tickets';
import { NotFoundPage } from '../main';
import { dayText, DueBadge, errorText, ParkingTabs, shortDate, TicketStatus, useParkingAccess } from './common';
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
          <SearchField inToolbar value={q} onChange={e => setQ(e.target.value)} placeholder="Search tickets"
            label="Search tickets by ticket, plate, vehicle or person" data-testid="input-parking-search" />
        )}
        action={a.capture && <SearchAddButton label="New parking ticket" href="/parking-tickets/new" data-testid="button-new-ticket" />}
      />
      <div className="mb-3 flex flex-wrap items-start gap-2">
        <ChoiceField aria-label="Ticket status" className="flex-1 lg:hidden" value={status} onChange={e => setStatus(e.target.value)}>
          {FILTERS.map(f => <option key={f.key} value={f.key}>{f.label}{status === f.key && data ? ' (' + data.tickets.length + ')' : ''}</option>)}
        </ChoiceField>
        <FilterBar className="hidden min-w-0 flex-1 lg:flex">
          <Segmented
            aria-label="Show"
            size="compact"
            value={status}
            onChange={setStatus}
            options={FILTERS.map(f => ({ value: f.key, label: f.label, testId: `filter-parking-${f.key}` }))}
          />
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
      {data && !data.tickets.length && (debounced ? (
        <EmptyState density="compact" testId="text-no-tickets" title="No matching tickets"
          onClearFilter={() => { setQ(''); setDebounced(''); }} />
      ) : (
        <p className="py-10 text-center text-sm text-muted-foreground" data-testid="text-no-tickets">
          {status === 'open' ? 'No unpaid tickets.' : 'No tickets here.'}{a.capture ? (a.manage ? ' Tap + to add a ticket.' : ' Tap New parking ticket to add one.') : ''}
        </p>
      ))}
      <div className={cn(groupedRows, !data?.tickets.length && 'hidden')} data-testid="list-parking-tickets">
        {data?.tickets.map((t) => (
          <Link key={t.id} href={`/parking-tickets/${t.id}`} className="grid min-h-14 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 px-3 py-2 text-inherit no-underline hover:bg-surface-sunk/60 active:bg-surface-sunk" data-testid={`row-ticket-${t.id}`}>
            {t.images[0]
              ? <img src={t.images[0].thumbUrl} alt="" className="col-start-1 row-span-2 size-10 rounded-lg object-cover" loading="lazy" />
              : <span className="col-start-1 row-span-2 flex size-10 items-center justify-center rounded-lg bg-surface-sunk text-ink-muted"><Camera className="size-4" /></span>}
            <span className="col-start-2 row-start-1 min-w-0 text-sm font-medium [overflow-wrap:anywhere]">
              {t.citationNumber ? `#${t.citationNumber}` : t.readStatus === 'pending' || t.readStatus === 'reading' ? 'Reading…' : 'No number yet'}
              {t.plate && <> · <span className="inline-block max-w-full">{t.plate} {t.plateState}</span></>}
            </span>
            <span className="col-start-3 row-start-1 justify-self-end font-mono text-sm tabular-nums">{dollars(t.status === 'paid' ? t.payment?.amountCents : t.payAmountCents)}</span>
            <span className="col-start-2 col-end-4 row-start-2 text-xs text-ink-muted [overflow-wrap:anywhere] sm:contents">
              <span className="sm:col-start-2 sm:row-start-2">
                {[t.vehicle, a.manage ? t.takenBy.name : null, shortDate(t.createdAt)].filter(Boolean).join(' · ')}
                {t.dueDate && <> · <span className="inline-block max-w-full">due {dayText(t.dueDate)}</span></>}
              </span>{' '}
              <span className="inline-flex max-w-full flex-wrap gap-1 sm:col-start-3 sm:row-start-2 sm:justify-end">
                <DueBadge t={t} /><TicketStatus t={t} />
              </span>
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
                <label className={cn(fieldLabelClass, 'flex-1 text-sm')}>Up to (dollars)
                  <Input inputMode="decimal" value={limit} onChange={(e) => setLimit(e.target.value)} disabled={!data.canEditLimit} data-testid="input-autopay-limit" />
                </label>
                {data.canEditLimit && <Button type="submit" disabled={save.isPending || !(limitCents >= 100)} data-testid="button-save-limit">Save</Button>}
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
                  {data.canEditVehicles && <Button variant="ghost" size="sm" iconOnly="always" aria-label={`Remove ${v}`} onClick={() => save.mutate({ vehicles: data.vehicles.filter((x) => x !== v) })}><X /></Button>}
                </li>
              ))}
              {!data.vehicles.length && <li className="px-4 py-2 text-muted-foreground">No vehicles yet.</li>}
            </ul>
            {data.canEditVehicles && (
              <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (vehicle.trim()) { save.mutate({ vehicles: [...data.vehicles, vehicle.trim()] }); setVehicle(''); } }}>
                <Input value={vehicle} onChange={(e) => setVehicle(e.target.value)} placeholder="Van 3 (Ford Transit)" className="flex-1" aria-label="New vehicle" data-testid="input-new-vehicle" />
                <Button type="submit" variant="outline" disabled={!vehicle.trim() || save.isPending} data-testid="button-add-vehicle"><Plus /> Add</Button>
              </form>
            )}
          </Pad>
        </Section>
      </div>
    </div>
  );
}
