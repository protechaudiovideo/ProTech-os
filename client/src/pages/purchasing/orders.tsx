import { ChoiceItems } from '@/components/ui/choice-items';
import { peerRow } from '@/components/ui/peer-row';
import { ChoiceField } from '@/components/ui/choice-field';
import { PageTools } from '@/shell/PageTools';
import { PageSearch } from '../money/common';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
// Orders (PUR-040..PUR-066): the status board (prepared → approved → claimed by GrokBot → placed → shipped /
// partial → received, with differences and moved install dates flagged), and one order's detail: lines, proof,
// vendor emails, tracking, the list of differences, returns and history. Ben approves or declines here until the
// approvals inbox takes over (requestPurchaseApproval).
import { LoadError } from '@/components/load-error';
import { useState } from 'react';
import { Link, useLocation, useSearch } from 'wouter';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, CalendarClock, CheckCircle2, ExternalLink, FileText, Truck } from 'lucide-react';
import { ReviewStatus, StagingLink, useOrderCheck } from './procurement';
import { PageHeader } from '@/components/page-chrome';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { choiceLabel, choiceMarker, choiceTrack } from '@/components/ui/collection-styles';
import { useSelectionTravel } from '@/components/ui/sliding-highlight';
import { Textarea } from '@/components/ui/textarea';
import { ApiError, post } from '@/lib/api';
import { cn } from '@/lib/utils';
import { NotFoundPage } from '../main';
import { Chip, day, money, PurchasingTabs, StatusPill, ownerSetupMessage, useAct, useMeta, when, type Order } from './common';
import { NewReturnDialog } from './more';
import { Pad, rows, Section } from '../clean-kit';

const COLUMNS: Array<{ key: string; label: string; statuses: string[] }> = [
  { key: 'prepared', label: "Prepared · needs Ben's approval", statuses: ['prepared', 'needs_approval'] },
  { key: 'approved', label: 'Approved', statuses: ['approved'] },
  { key: 'claimed', label: 'Claimed by GrokBot', statuses: ['claimed'] },
  { key: 'placed', label: 'Placed', statuses: ['placed'] },
  { key: 'shipped', label: 'Shipped · partly received', statuses: ['shipped', 'partial'] },
  { key: 'received', label: 'Received', statuses: ['received'] },
];
const OTHER = ['failed', 'declined', 'cancelled'];

export function OrdersPage() {
  const [, navigate] = useLocation();
  const search = useSearch();
  const params = new URLSearchParams(search);
  const flag = params.get('flag') ?? '';
  const status = params.get('status') ?? '';
  const qs = new URLSearchParams({ ...(flag ? { flag } : {}), ...(status ? { status } : {}) }).toString();
  const { data, isLoading, error, refetch } = useQuery<{ items: Order[] }>({ queryKey: [`/api/purchasing/orders${qs ? `?${qs}` : ''}`] });
  const [query, setQuery] = useState('');
  const items = (data?.items ?? []).filter(o => [o.title, o.number, o.customerName, o.jobName, o.poName, o.vendor, o.vendorOrderNumber]
    .join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  const filters = [
    { label: 'All', href: '/purchasing/orders', active: !flag && !status },
    { label: 'Differences', href: '/purchasing/orders?flag=mismatch', active: flag === 'mismatch' },
    { label: 'Install date moved', href: '/purchasing/orders?flag=date_moved', active: flag === 'date_moved' },
    { label: 'Needs approval', href: '/purchasing/orders?status=needs_approval', active: status === 'needs_approval' },
    { label: 'Could not place', href: '/purchasing/orders?status=failed', active: status === 'failed' },
  ];
  const [filterTrack, setFilterTrack] = useState<HTMLDivElement | null>(null);
  const chosen = filters.find(f => f.active)?.href;
  useSelectionTravel(filterTrack, chosen);
  const others = items.filter((o) => OTHER.includes(o.status));
  return (
    <div className="w-full min-w-0">
      <PurchasingTabs />
      <PageHeader title="Orders" description="Follow orders from approval through delivery." className="mb-4" />
      <PageTools search={<PageSearch aria-label="Search orders" placeholder="Search orders" value={query} onChange={e => setQuery(e.target.value)} />} />
      <div className="@container mb-4">
        <label className="flex items-center justify-between gap-3 text-sm font-medium @2xl:hidden">
          Filter orders
          <ChoiceField className="flex-1" value={chosen ?? filters[0].href}
            onChange={e => navigate(e.target.value)} data-testid="select-order-filter">
            {filters.map(f => <option key={f.href} value={f.href}>{f.label}</option>)}
          </ChoiceField>
        </label>
        {/* These filters are real destinations. Keep open-in-new-tab and browser history. */}
        <div ref={setFilterTrack} className={cn(choiceTrack, peerRow('fit'), 'relative isolate hidden max-w-full align-top @2xl:inline-grid')} role="group" aria-label="Filter orders">
          <ChoiceItems allIndex={filters.findIndex(f => f.href === '/purchasing/orders')}>
            {filters.map((f) => (
              <Link key={f.label} href={f.href} aria-current={f.active ? 'true' : undefined}
                className={cn(choiceLabel, 'relative inline-flex min-h-7 items-center justify-center px-1.5 no-underline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand', f.active ? 'text-ink' : 'text-ink-muted hover:text-ink')}
                data-testid={`filter-${f.label.toLowerCase().replace(/\s+/g, '-')}`}>
                <span aria-hidden data-glass-highlight={f.active ? '' : undefined}
                  className={cn(choiceMarker, 'pointer-events-none absolute inset-0 rounded-[inherit]', !f.active && 'invisible')} />
                <span className="relative z-20">{f.label}</span>
              </Link>
            ))}
          </ChoiceItems>
        </div>
      </div>
      {error ? <LoadError label="orders" error={error} retry={() => void refetch()} /> : isLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : items.length === 0 ? (
        <Section><p className="px-4 py-8 text-center text-sm text-muted-foreground" data-testid="text-no-orders">{query.trim() ? 'No matching orders.' : 'No orders here yet. Prepare them from To order.'}</p></Section>
      ) : (
        <>
          <div className="grid grid-cols-1 gap-x-3 gap-y-4 md:grid-cols-3 xl:grid-cols-6" data-testid="board-orders">
            {COLUMNS.map((c) => {
              const list = items.filter((o) => c.statuses.includes(o.status));
              return (
                <section key={c.key} className={cn("min-w-0", list.length === 0 && "hidden md:block")} data-testid={`column-${c.key}`}>
                  <h2 className="flex items-center justify-between gap-2 px-1 pb-1.5 text-[13px] font-semibold text-ink-muted">{c.label}<span className="tabular-nums font-normal">{list.length}</span></h2>
                  {list.length > 0 && <div className={`overflow-hidden rounded-xl bg-surface ring-1 ring-line/70 ${rows}`}>{list.map((o) => <OrderCard key={o.id} o={o} />)}</div>}
                </section>
              );
            })}
          </div>
          {others.length > 0 && (
            <div className="mt-6">
              <h2 className="px-1 pb-1.5 text-[13px] font-semibold text-ink-muted">Not going ahead</h2>
              <div className={`overflow-hidden rounded-xl bg-surface ring-1 ring-line/70 ${rows}`}>{others.map((o) => <OrderCard key={o.id} o={o} showStatus />)}</div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function OrderCard({ o, showStatus = false }: { o: Order; showStatus?: boolean }) {
  return (
    <Link href={`/purchasing/orders/${o.id}`} className="block px-3 py-2.5 text-sm text-inherit no-underline hover:bg-surface-sunk/60 active:bg-surface-sunk" data-testid={`card-order-${o.id}`}>
      <div className="flex items-baseline justify-between gap-2"><span className="font-medium leading-snug">{o.vendor}</span>{!o.totalHidden && <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{money(o.placedTotalCents ?? o.approvedTotalCents)}</span>}</div>
      <div className="text-xs text-muted-foreground">{o.customerName ?? o.poName}{o.jobName && o.jobName !== o.customerName ? ` · ${o.jobName}` : ''}</div>
      <div className="mt-1 flex flex-wrap items-center gap-1">
        <span className="text-xs text-muted-foreground">{o.lineCount ?? 0} {o.lineCount === 1 ? 'line' : 'lines'}</span>
        {(showStatus || o.status === 'needs_approval' || o.status === 'partial') && <StatusPill status={o.status} label={o.status === 'needs_approval' ? 'Needs Ben' : o.statusLabel} />}
        {o.mismatchStatus === 'open' && <Chip tone="bad" testId={`flag-mismatch-${o.id}`}><AlertTriangle className="size-3" />Differences</Chip>}
        {o.dateMovedAt && <Chip tone="warn" testId={`flag-date-${o.id}`}><CalendarClock className="size-3" />Date moved</Chip>}
        {o.courier && <Chip tone="muted"><Truck className="size-3" />Courier</Chip>}
      </div>
    </Link>
  );
}

interface Detail extends Order {
  events: Array<{ id: string; kind: string; actorKind: string; actorName: string | null; summary: string; createdAt: string }>;
  shipments: Array<{ id: string; trackingNumber: string; carrier: string; status: string; estimatedDelivery: string | null; lastEvent: string | null; packageId: string | null; source: string }>;
  emails: Array<{ id: string; receivedAt: string; fromAddress: string | null; subject: string | null; kind: string; orderNumbers: string[]; totalCents: number | null; tracking: Array<{ number: string; carrier: string }>; bodyText: string | null }>;
  returns: Array<{ id: string; itemName: string; quantity: number; status: string; statusLabel?: string; windowEndsOn: string | null; labelFileId: string | null; rmaNumber: string | null }>;
}

const Row = ({ k, children, testId }: { k: string; children: React.ReactNode; testId?: string }) => (
  <div className="flex min-h-10 items-baseline justify-between gap-4 px-4 py-2"><dt className="shrink-0 text-muted-foreground">{k}</dt><dd className="min-w-0 break-words text-right" data-testid={testId}>{children}</dd></div>
);

export function OrderDetailPage({ id }: { id: string }) {
  const { data: o, error, isLoading, refetch } = useQuery<Detail>({ queryKey: [`/api/purchasing/orders/${id}`] });
  const { data: meta } = useMeta();
  const act = useAct();
  const [, navigate] = useLocation();
  const [note, setNote] = useState('');
  const [tracking, setTracking] = useState('');
  const [received, setReceived] = useState<Record<string, string>>({});
  const [returning, setReturning] = useState(false);
  const check = useOrderCheck(o);
  if (error instanceof ApiError && error.status === 404) return <NotFoundPage />;
  if (error) return <LoadError label="this order" error={error} retry={() => void refetch()} />;
  if (isLoading || !o) return <div className="mx-auto max-w-6xl text-sm text-muted-foreground">Loading…</div>;
  const canEdit = !!meta?.canEdit;
  const beforeClaim = ['prepared', 'needs_approval', 'approved'].includes(o.status);
  const placed = ['placed', 'shipped', 'partial', 'received'].includes(o.status);
  return (
    <div className="mx-auto max-w-6xl">
      <PurchasingTabs />
      <PageHeader
        title={o.title}
        description={`Prepared by ${o.createdByName ?? 'ProTech OS'} ${when(o.createdAt)}`}
        actions={<StatusPill status={o.status} label={o.statusLabel} />}
        className="mb-4"
      />

      {check.isError && <LoadError label="checkout checks" error={check.error} retry={() => void check.refetch()} />}
      {check.data && !placed && <ReviewStatus order={o} check={check.data} canEdit={canEdit} />}
      {placed && o.projectId && <div className="mb-4"><StagingLink projectId={o.projectId} /></div>}
      {o.status === 'needs_approval' && (
        <Section className="mb-5" title="Needs Ben's approval" testId="card-approval" bodyClassName="border-l-2 border-warn">
          <Pad>
            <ul className="list-disc space-y-1 pl-5" data-testid="list-approval-reasons">{o.approvalReasons.map((r, i) => <li key={i}>{r}</li>)}</ul>
            {check.data?.purchaseOwner === 'owner' ? (
              <div className="space-y-2">
                <Textarea rows={2} aria-label="Decision note (optional)" placeholder="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} data-testid="input-decision-note" />
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" disabled={!check.data || check.data.holds.length>0 || check.data.recheck} onClick={() => act(() => post(`/api/purchasing/orders/${o.id}/approve`, { note: note || undefined }), 'Approved: GrokBot can place it')} data-testid="button-approve-order">Approve</Button>
                  <Button size="sm" variant="outline" onClick={() => act(() => post(`/api/purchasing/orders/${o.id}/decline`, { note: note || undefined }), 'Declined: the items are back on To order')} data-testid="button-decline-order">Decline</Button>
                </div>
              </div>
            ) : <p className="text-muted-foreground">{check.data?.purchaseOwner === 'unavailable' ? ownerSetupMessage : 'Waiting for Ben.'}</p>}
          </Pad>
        </Section>
      )}

      {o.mismatches.length > 0 && (
        <Section className="mb-5" testId="card-mismatches" bodyClassName={cn(o.mismatchStatus === 'open' && 'border-l-2 border-danger')}
          title={o.mismatchStatus === 'open' ? 'Differs from what was approved' : 'Differences (accepted)'}
          action={o.mismatchStatus === 'accepted' && <Chip tone="good"><CheckCircle2 className="size-3" />Accepted by {o.mismatchResolvedByName}</Chip>}>
          <Pad>
            <ul className="list-disc space-y-1 pl-5" data-testid="list-mismatches">{o.mismatches.map((m, i) => <li key={i}>{m.message}</li>)}</ul>
            {o.mismatchStatus === 'open' && meta?.purchaseOwner === 'owner' && (
              <Button size="sm" variant="outline" onClick={() => act(() => post(`/api/purchasing/orders/${o.id}/resolve-differences`, {}), 'Differences accepted')} data-testid="button-accept-differences">Accept the differences</Button>
            )}
          </Pad>
        </Section>
      )}

      {o.dateMovedAt && (
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-warn-soft px-4 py-2.5 text-sm" data-testid="card-date-moved">
            <span className="flex items-center gap-2"><CalendarClock className="size-4 text-amber-600" />{o.dateMovedNote}</span>
            {canEdit && <Button size="sm" variant="outline" onClick={() => act(() => post(`/api/purchasing/orders/${o.id}/date-checked`), 'Marked checked')} data-testid="button-date-checked">Checked</Button>}
        </div>
      )}

      {o.status === 'failed' && (
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-danger-soft px-4 py-2.5 text-sm">
            <span>GrokBot could not place it: {o.failureReason}</span>
            {canEdit && <Button size="sm" onClick={() => act(() => post(`/api/purchasing/orders/${o.id}/retry`), 'Sent back through the purchase rules')} data-testid="button-retry-order">Try again</Button>}
        </div>
      )}

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        <div className="space-y-5 lg:col-span-2">
          <Section title="Lines">
              <ul className="divide-y divide-line" data-testid="list-order-lines">
                {o.lines?.map((l) => (
                  <li key={l.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5 text-sm" data-testid={`row-line-${l.id}`}>
                    <div className="min-w-0 flex-1 basis-48 [overflow-wrap:anywhere]">
                      <div className="font-medium">{l.itemName}</div>
                      <div className="text-xs text-muted-foreground">{[l.brand, l.partNumber].filter(Boolean).join(' · ') || '—'}{l.quoted ? '' : ' · not in the accepted scope'}</div>
                    </div>
                    <div className="text-xs text-muted-foreground tabular-nums">
                      {l.quantity} approved{l.placedQuantity != null ? ` · ${l.placedQuantity} placed` : ''}{placed ? ` · ${l.receivedQuantity} received` : ''}
                    </div>
                    {!l.priceHidden && <div className="tabular-nums" data-testid={`line-price-${l.id}`}>{money(l.placedUnitCostCents ?? l.unitCostCents)}</div>}
                    {canEdit && placed && o.status !== 'received' && (
                      <Input density="compact" className="w-20" type="number" min={0} max={l.placedQuantity ?? l.quantity} aria-label={`Received ${l.itemName}`}
                        value={received[l.id] ?? String(l.receivedQuantity)} onChange={(e) => setReceived({ ...received, [l.id]: e.target.value })} data-testid={`input-received-${l.id}`} />
                    )}
                  </li>
                ))}
              </ul>
              {canEdit && placed && o.status !== 'received' && (
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line bg-surface-sunk/40 px-4 py-2.5">
                  <p className="text-xs text-muted-foreground">Count what arrived. Staging and installing stay on the job page.</p>
                  <div className="flex gap-2">
                    <Button variant="outline" size="sm" onClick={() => setReceived(Object.fromEntries((o.lines ?? []).map((l) => [l.id, String(l.placedQuantity ?? l.quantity)])))} data-testid="button-all-arrived">All arrived</Button>
                    <Button size="sm" disabled={!Object.keys(received).length} data-testid="button-check-in"
                      onClick={() => act(() => post(`/api/purchasing/orders/${o.id}/receive`, { lines: Object.entries(received).map(([lineId, q]) => ({ lineId, quantity: Number(q) || 0 })) }), 'Checked in').then(() => setReceived({}))}>
                      Check in
                    </Button>
                  </div>
                </div>
              )}
              {!o.totalHidden && (
                <div className="flex justify-end gap-6 border-t border-line px-4 py-2.5 text-sm" data-testid="text-order-totals">
                  <span>Approved {money(o.approvedTotalCents)}</span>
                  {o.placedTotalCents != null && <span className="font-medium">Placed {money(o.placedTotalCents)}</span>}
                </div>
              )}
              {o.totalHidden && <p className="border-t border-line px-4 py-2.5 text-xs text-muted-foreground">Equipment prices and totals are visible to Ben.</p>}
          </Section>

          <Section title="Tracking" testId="card-tracking">
            <Pad>
              {o.shipments.length === 0 && <p className="text-muted-foreground">No tracking yet.{meta && meta.tracking !== 'on' ? ` ${meta.tracking}` : ''}</p>}
              <ul className="space-y-2">
                {o.shipments.map((s) => (
                  <li key={s.id} className="flex flex-wrap items-center justify-between gap-2" data-testid={`row-shipment-${s.trackingNumber}`}>
                    <span className="font-mono text-xs">{s.carrier.toUpperCase()} {s.trackingNumber}</span>
                    <span className="text-xs text-muted-foreground">{s.status.replace(/_/g, ' ')}{s.estimatedDelivery ? ` · expected ${day(s.estimatedDelivery)}` : ''}{s.packageId ? ' · in Package Track' : ''}</span>
                  </li>
                ))}
              </ul>
              {canEdit && placed && (
                <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void act(() => post(`/api/purchasing/orders/${o.id}/tracking`, { trackingNumber: tracking }), 'Tracking added').then(() => setTracking('')); }}>
                  <Input aria-label="Add a tracking number" placeholder="Add a tracking number" value={tracking} onChange={(e) => setTracking(e.target.value)} data-testid="input-tracking" />
                  <Button type="submit" variant="outline" disabled={tracking.trim().length < 8} data-testid="button-add-tracking">Add</Button>
                </form>
              )}
            </Pad>
          </Section>

          {placed && (
            <Section title="Proof from GrokBot" testId="card-proof">
              <div className="text-sm">
                <dl className="divide-y divide-line">
                  <Row k="Vendor order number" testId="text-vendor-order-number">{o.vendorOrderNumber ?? '—'}</Row>
                  <Row k="Ship method">{o.shipMethod ?? '—'}</Row>
                  <Row k="Placed">{o.placedByName ?? '—'} · {when(o.placedAt)}</Row>
                </dl>
                <div className="space-y-2 border-t border-line px-4 py-2.5 empty:hidden">
                {o.confirmationUrl && <a className="inline-flex items-center gap-1 text-primary hover:underline" href={o.confirmationUrl} target="_blank" rel="noreferrer noopener">Vendor confirmation <ExternalLink className="size-3" /></a>}
                {o.confirmationFileId && <a className="ml-4 inline-flex items-center gap-1 text-primary hover:underline" href={`/api/files/${o.confirmationFileId}`} target="_blank" rel="noreferrer"><FileText className="size-3" />Attachment</a>}
                {o.confirmationText && <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded-lg bg-surface-sunk p-3 text-xs" data-testid="text-confirmation">{o.confirmationText}</pre>}
                </div>
              </div>
            </Section>
          )}



          {o.emails.length > 0 && (
            <Section title="Vendor emails" testId="card-emails" bodyClassName={rows}>
                {o.emails.map((e) => (
                  <details key={e.id} className="px-4 py-2.5 text-sm">
                    <summary className="cursor-pointer">
                      <span className="font-medium">{e.subject ?? '(no subject)'}</span>
                      <span className="ml-2 text-xs text-muted-foreground">{when(e.receivedAt)} · {e.kind}{e.orderNumbers.length ? ` · order ${e.orderNumbers.join(', ')}` : ''}{e.totalCents != null ? ` · ${money(e.totalCents)}` : ''}</span>
                    </summary>
                    <pre className="mt-2 max-h-60 overflow-auto whitespace-pre-wrap text-xs text-muted-foreground">{e.bodyText}</pre>
                  </details>
                ))}
            </Section>
          )}

          {o.events.length > 0 && <Section title="History">
              <ol className="space-y-2 px-4 py-3 text-sm" data-testid="list-order-events">
                {o.events.map((e) => (
                  <li key={e.id}><span className="text-xs text-muted-foreground">{when(e.createdAt)} · {e.actorName ?? e.actorKind}</span><div>{e.summary}</div></li>
                ))}
              </ol>
          </Section>}
        </div>

        <div className="space-y-5">
          <Section title="Order">
              <dl className="divide-y divide-line text-sm">
                <Row k="Vendor" testId="text-order-vendor">{o.vendor}{o.vendorFallbacks.length ? <span className="block text-xs text-muted-foreground">Then: {o.vendorFallbacks.join(', ')}</span> : null}</Row>
                {o.vendorNote && <Row k="Vendor rule">{o.vendorNote}</Row>}
                <Row k="PO name" testId="text-po-name">{o.poName}</Row>
                <Row k="Ship to" testId="text-ship-to">
                  {o.shipToLabel}
                  {o.shipToAddress && <span className="block text-xs text-muted-foreground">{[o.shipToAddress.line1, o.shipToAddress.line2, [o.shipToAddress.city, [o.shipToAddress.state, o.shipToAddress.postalCode].filter(Boolean).join(' ')].filter(Boolean).join(', ')].filter(Boolean).join(', ')}</span>}
                </Row>
                {o.courierNote && <Row k="Courier">{o.courierNote}</Row>}
                <Row k="Payment">{o.paymentNote ?? '—'}</Row>
                <Row k="Ship method">{o.expectedShipMethod ?? '—'}</Row>
                <Row k="Install date">{day(o.installDate)}{o.orderBy ? <span className="block text-xs text-muted-foreground">Order by {day(o.orderBy)}</span> : null}</Row>
                {o.approvedByName && <Row k="Approved">{o.approvedByName} · {when(o.approvedAt)}</Row>}
                {o.declinedByName && <Row k="Declined">{o.declinedByName} · {when(o.declinedAt)}{o.decisionNote ? ` · ${o.decisionNote}` : ''}</Row>}
                {o.claimedByName && <Row k="GrokBot">{o.status === 'claimed' ? `Claimed by ${o.claimedByName} until ${when(o.claimExpiresAt)}` : `Placed by ${o.placedByName ?? o.claimedByName}`}</Row>}
              </dl>
              {canEdit && beforeClaim && (
                <div className="flex flex-wrap gap-2 border-t border-line px-4 py-2.5">
                  {meta?.shipTo.siteOption && (
                    <Button size="sm" variant="outline" data-testid="button-switch-ship-to"
                      onClick={() => act(() => post(`/api/purchasing/orders/${o.id}/ship-to`, { kind: o.shipToKind === 'site' ? 'primary' : 'site' }), 'Ship-to changed')}>
                      Ship to {o.shipToKind === 'site' ? meta.shipTo.primary : 'the client'}
                    </Button>
                  )}
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild><Button size="sm" variant="outline">Order actions</Button></DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem tone="destructive" data-testid="button-cancel-order" onSelect={async () => {
                        if (!window.confirm("Cancel this order and put its items back on To order?")) return;
                        const ok = await act(() => post(`/api/purchasing/orders/${o.id}/cancel`, {}), 'Cancelled: the items are back on To order'); if (ok) navigate('/purchasing/orders');
                      }}>Cancel order</DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              )}
          </Section>
          {(o.returns.length > 0 || (canEdit && placed)) && <Section title="Returns" action={canEdit && placed && <Button size="sm" variant="outline" onClick={() => setReturning(true)} data-testid="button-start-return">Start a return</Button>}>
            <Pad>
              {o.returns.length === 0 ? <p className="text-muted-foreground">None.</p> : (
                <ul className="space-y-1">{o.returns.map((r) => (
                  <li key={r.id} data-testid={`order-return-${r.id}`}>
                    <Link href={`/protrack/returns/${r.id}`} className="text-primary hover:underline">{r.quantity} × {r.itemName}</Link>
                    {' · '}{r.statusLabel ?? r.status.replace(/_/g, ' ')}{r.rmaNumber ? ` · RMA ${r.rmaNumber}` : ''}{r.windowEndsOn ? ` · window ends ${day(r.windowEndsOn)}` : ''}
                    {r.labelFileId && <> · <a href={`/api/files/${r.labelFileId}`} target="_blank" rel="noreferrer" className="text-primary hover:underline" data-testid={`link-order-return-label-${r.id}`}>Open the label</a></>}
                  </li>
                ))}</ul>
              )}
            </Pad>
          </Section>}
        </div>
      </div>
      {returning && <NewReturnDialog order={o} onClose={() => setReturning(false)} />}
    </div>
  );
}
