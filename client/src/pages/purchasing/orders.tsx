// Orders (PUR-040..PUR-066): the status board (prepared → approved → claimed by GrokBot → placed → shipped /
// partial → received, with differences and moved install dates flagged), and one order's detail: lines, proof,
// vendor emails, tracking, the list of differences, returns and history. Ben approves or declines here until the
// approvals inbox takes over (requestPurchaseApproval).
import { useState } from 'react';
import { Link, useLocation, useSearch } from 'wouter';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, CalendarClock, CheckCircle2, ExternalLink, FileText, Truck } from 'lucide-react';
import { PageHeader } from '@/components/page-chrome';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { ApiError, post } from '@/lib/api';
import { cn } from '@/lib/utils';
import { NotFoundPage } from '../main';
import { Chip, day, money, PurchasingTabs, StatusPill, useAct, useMeta, when, type Order } from './common';
import { NewReturnDialog } from './more';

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
  const search = useSearch();
  const params = new URLSearchParams(search);
  const flag = params.get('flag') ?? '';
  const status = params.get('status') ?? '';
  const qs = new URLSearchParams({ ...(flag ? { flag } : {}), ...(status ? { status } : {}) }).toString();
  const { data, isLoading } = useQuery<{ items: Order[] }>({ queryKey: [`/api/purchasing/orders${qs ? `?${qs}` : ''}`] });
  const items = data?.items ?? [];
  const filters = [
    { label: 'All', href: '/purchasing/orders', active: !flag && !status },
    { label: 'Differences', href: '/purchasing/orders?flag=mismatch', active: flag === 'mismatch' },
    { label: 'Install date moved', href: '/purchasing/orders?flag=date_moved', active: flag === 'date_moved' },
    { label: 'Needs approval', href: '/purchasing/orders?status=needs_approval', active: status === 'needs_approval' },
    { label: 'Could not place', href: '/purchasing/orders?status=failed', active: status === 'failed' },
  ];
  const others = items.filter((o) => OTHER.includes(o.status));
  return (
    <div className="mx-auto max-w-7xl">
      <PurchasingTabs />
      <PageHeader title="Orders" description="Every prepared order, from approval to GrokBot placing it to delivery. Differences from what was approved are flagged." />
      <div className="no-scrollbar -mx-1 mb-4 flex gap-1.5 overflow-x-auto px-1" role="group" aria-label="Filter orders">
        {filters.map((f) => (
          <Link key={f.label} href={f.href} className={cn('whitespace-nowrap rounded-full border px-3 py-1 text-sm', f.active ? 'border-primary bg-primary/10 text-foreground' : 'text-muted-foreground hover:text-foreground')} data-testid={`filter-${f.label.toLowerCase().replace(/\s+/g, '-')}`}>
            {f.label}
          </Link>
        ))}
      </div>
      {isLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : items.length === 0 ? (
        <Card><CardContent className="py-10 text-center text-sm text-muted-foreground" data-testid="text-no-orders">No orders here yet. Prepare them from To order.</CardContent></Card>
      ) : (
        <>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3 xl:grid-cols-6" data-testid="board-orders">
            {COLUMNS.map((c) => {
              const list = items.filter((o) => c.statuses.includes(o.status));
              return (
                <section key={c.key} className="min-w-0 rounded-lg bg-muted/40 p-2" data-testid={`column-${c.key}`}>
                  <h2 className="flex items-center justify-between px-1 pb-2 text-xs font-medium text-muted-foreground">{c.label}<span className="tabular-nums">{list.length}</span></h2>
                  <div className="space-y-2">{list.map((o) => <OrderCard key={o.id} o={o} />)}</div>
                </section>
              );
            })}
          </div>
          {others.length > 0 && (
            <div className="mt-6">
              <h2 className="mb-2 text-sm font-medium">Not going ahead</h2>
              <div className="grid grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-3">{others.map((o) => <OrderCard key={o.id} o={o} showStatus />)}</div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function OrderCard({ o, showStatus = false }: { o: Order; showStatus?: boolean }) {
  return (
    <Link href={`/purchasing/orders/${o.id}`} className="block rounded-md border bg-card p-3 text-sm shadow-xs hover:border-primary/50" data-testid={`card-order-${o.id}`}>
      <div className="font-medium leading-snug">{o.vendor}</div>
      <div className="truncate text-xs text-muted-foreground">{o.customerName ?? o.poName}{o.jobName && o.jobName !== o.customerName ? ` · ${o.jobName}` : ''}</div>
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        {(showStatus || o.status === 'needs_approval' || o.status === 'partial') && <StatusPill status={o.status} label={o.status === 'needs_approval' ? 'Needs Ben' : o.statusLabel} />}
        {o.mismatchStatus === 'open' && <Chip tone="bad" testId={`flag-mismatch-${o.id}`}><AlertTriangle className="size-3" />Differences</Chip>}
        {o.dateMovedAt && <Chip tone="warn" testId={`flag-date-${o.id}`}><CalendarClock className="size-3" />Date moved</Chip>}
        {o.courier && <Chip tone="muted"><Truck className="size-3" />Courier</Chip>}
      </div>
      <div className="mt-2 flex justify-between text-xs text-muted-foreground">
        <span>{o.lineCount ?? 0} {o.lineCount === 1 ? 'line' : 'lines'}</span>
        {!o.totalHidden && <span className="tabular-nums">{money(o.placedTotalCents ?? o.approvedTotalCents)}</span>}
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
  <div><dt className="text-xs text-muted-foreground">{k}</dt><dd className="mt-0.5 break-words" data-testid={testId}>{children}</dd></div>
);

export function OrderDetailPage({ id }: { id: string }) {
  const { data: o, error, isLoading } = useQuery<Detail>({ queryKey: [`/api/purchasing/orders/${id}`] });
  const { data: meta } = useMeta();
  const act = useAct();
  const [, navigate] = useLocation();
  const [note, setNote] = useState('');
  const [tracking, setTracking] = useState('');
  const [received, setReceived] = useState<Record<string, string>>({});
  const [returning, setReturning] = useState(false);
  if (error instanceof ApiError && error.status === 404) return <NotFoundPage />;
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
      />

      {o.status === 'needs_approval' && (
        <Card className="mb-4 border-amber-500/40" data-testid="card-approval">
          <CardHeader className="pb-2"><CardTitle className="text-base">Needs Ben's approval</CardTitle></CardHeader>
          <CardContent className="space-y-3 text-sm">
            <ul className="list-disc space-y-1 pl-5" data-testid="list-approval-reasons">{o.approvalReasons.map((r, i) => <li key={i}>{r}</li>)}</ul>
            {meta?.canApprove ? (
              <div className="space-y-2">
                <Textarea rows={2} placeholder="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} data-testid="input-decision-note" />
                <div className="flex flex-wrap gap-2">
                  <Button onClick={() => act(() => post(`/api/purchasing/orders/${o.id}/approve`, { note: note || undefined }), 'Approved: GrokBot can place it')} data-testid="button-approve-order">Approve</Button>
                  <Button variant="outline" onClick={() => act(() => post(`/api/purchasing/orders/${o.id}/decline`, { note: note || undefined }), 'Declined: the items are back on To order')} data-testid="button-decline-order">Decline</Button>
                </div>
              </div>
            ) : <p className="text-muted-foreground">Waiting for Ben.</p>}
          </CardContent>
        </Card>
      )}

      {o.mismatches.length > 0 && (
        <Card className={cn('mb-4', o.mismatchStatus === 'open' && 'border-red-500/40')} data-testid="card-mismatches">
          <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0 pb-2">
            <CardTitle className="text-base">{o.mismatchStatus === 'open' ? 'Differs from what was approved' : 'Differences (accepted)'}</CardTitle>
            {o.mismatchStatus === 'accepted' && <Chip tone="good"><CheckCircle2 className="size-3" />Accepted by {o.mismatchResolvedByName}</Chip>}
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            <ul className="list-disc space-y-1 pl-5" data-testid="list-mismatches">{o.mismatches.map((m, i) => <li key={i}>{m.message}</li>)}</ul>
            {o.mismatchStatus === 'open' && meta?.canApprove && (
              <Button variant="outline" onClick={() => act(() => post(`/api/purchasing/orders/${o.id}/resolve-differences`, {}), 'Differences accepted')} data-testid="button-accept-differences">Accept the differences</Button>
            )}
          </CardContent>
        </Card>
      )}

      {o.dateMovedAt && (
        <Card className="mb-4 border-amber-500/40" data-testid="card-date-moved">
          <CardContent className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
            <span className="flex items-center gap-2"><CalendarClock className="size-4 text-amber-600" />{o.dateMovedNote}</span>
            {canEdit && <Button size="sm" variant="outline" onClick={() => act(() => post(`/api/purchasing/orders/${o.id}/date-checked`), 'Marked checked')} data-testid="button-date-checked">Checked</Button>}
          </CardContent>
        </Card>
      )}

      {o.status === 'failed' && (
        <Card className="mb-4 border-red-500/40">
          <CardContent className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
            <span>GrokBot could not place it: {o.failureReason}</span>
            {canEdit && <Button size="sm" onClick={() => act(() => post(`/api/purchasing/orders/${o.id}/retry`), 'Sent back through the purchase rules')} data-testid="button-retry-order">Try again</Button>}
          </CardContent>
        </Card>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-base">Lines</CardTitle></CardHeader>
            <CardContent className="p-0">
              <ul className="divide-y border-t" data-testid="list-order-lines">
                {o.lines?.map((l) => (
                  <li key={l.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 text-sm" data-testid={`row-line-${l.id}`}>
                    <div className="min-w-0 flex-1 basis-48">
                      <div className="font-medium">{l.itemName}</div>
                      <div className="text-xs text-muted-foreground">{[l.brand, l.partNumber].filter(Boolean).join(' · ') || '—'}{l.quoted ? '' : ' · not in the accepted scope'}</div>
                    </div>
                    <div className="text-xs text-muted-foreground tabular-nums">
                      {l.quantity} approved{l.placedQuantity != null ? ` · ${l.placedQuantity} placed` : ''}{placed ? ` · ${l.receivedQuantity} received` : ''}
                    </div>
                    {!l.priceHidden && <div className="tabular-nums" data-testid={`line-price-${l.id}`}>{money(l.placedUnitCostCents ?? l.unitCostCents)}</div>}
                    {canEdit && placed && o.status !== 'received' && (
                      <Input className="h-8 w-20" type="number" min={0} max={l.placedQuantity ?? l.quantity} aria-label={`Received ${l.itemName}`}
                        value={received[l.id] ?? String(l.receivedQuantity)} onChange={(e) => setReceived({ ...received, [l.id]: e.target.value })} data-testid={`input-received-${l.id}`} />
                    )}
                  </li>
                ))}
              </ul>
              {canEdit && placed && o.status !== 'received' && (
                <div className="flex flex-wrap items-center justify-between gap-2 border-t px-4 py-3">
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
                <div className="flex justify-end gap-6 border-t px-4 py-3 text-sm" data-testid="text-order-totals">
                  <span>Approved {money(o.approvedTotalCents)}</span>
                  {o.placedTotalCents != null && <span className="font-medium">Placed {money(o.placedTotalCents)}</span>}
                </div>
              )}
              {o.totalHidden && <p className="border-t px-4 py-3 text-xs text-muted-foreground">Equipment prices and totals are visible to Ben.</p>}
            </CardContent>
          </Card>

          {placed && (
            <Card data-testid="card-proof">
              <CardHeader className="pb-2"><CardTitle className="text-base">Proof from GrokBot</CardTitle></CardHeader>
              <CardContent className="space-y-3 text-sm">
                <dl className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <Row k="Vendor order number" testId="text-vendor-order-number">{o.vendorOrderNumber ?? '—'}</Row>
                  <Row k="Ship method">{o.shipMethod ?? '—'}</Row>
                  <Row k="Placed">{o.placedByName ?? '—'} · {when(o.placedAt)}</Row>
                </dl>
                {o.confirmationUrl && <a className="inline-flex items-center gap-1 text-primary hover:underline" href={o.confirmationUrl} target="_blank" rel="noreferrer noopener">Vendor confirmation <ExternalLink className="size-3" /></a>}
                {o.confirmationFileId && <a className="ml-4 inline-flex items-center gap-1 text-primary hover:underline" href={`/api/files/${o.confirmationFileId}`} target="_blank" rel="noreferrer"><FileText className="size-3" />Attachment</a>}
                {o.confirmationText && <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded-md bg-muted p-3 text-xs" data-testid="text-confirmation">{o.confirmationText}</pre>}
              </CardContent>
            </Card>
          )}

          <Card data-testid="card-tracking">
            <CardHeader className="pb-2"><CardTitle className="text-base">Tracking</CardTitle></CardHeader>
            <CardContent className="space-y-3 text-sm">
              {o.shipments.length === 0 && <p className="text-muted-foreground">No tracking yet.{meta && meta.tracking !== 'on' ? ` ${meta.tracking}` : ''}</p>}
              <ul className="space-y-2">
                {o.shipments.map((s) => (
                  <li key={s.id} className="flex flex-wrap items-center justify-between gap-2" data-testid={`row-shipment-${s.trackingNumber}`}>
                    <span className="font-mono text-xs">{s.carrier.toUpperCase()} {s.trackingNumber}</span>
                    <span className="text-xs text-muted-foreground">{s.status.replace(/_/g, ' ')}{s.estimatedDelivery ? ` · expected ${day(s.estimatedDelivery)}` : ''}{s.packageId ? ' · in ProTrack' : ''}</span>
                  </li>
                ))}
              </ul>
              {canEdit && placed && (
                <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void act(() => post(`/api/purchasing/orders/${o.id}/tracking`, { trackingNumber: tracking }), 'Tracking added').then(() => setTracking('')); }}>
                  <Input className="h-9" placeholder="Add a tracking number" value={tracking} onChange={(e) => setTracking(e.target.value)} data-testid="input-tracking" />
                  <Button type="submit" variant="outline" disabled={tracking.trim().length < 8} data-testid="button-add-tracking">Add</Button>
                </form>
              )}
            </CardContent>
          </Card>

          {o.emails.length > 0 && (
            <Card data-testid="card-emails">
              <CardHeader className="pb-2"><CardTitle className="text-base">Vendor emails</CardTitle></CardHeader>
              <CardContent className="space-y-3 text-sm">
                {o.emails.map((e) => (
                  <details key={e.id} className="rounded-md border p-3">
                    <summary className="cursor-pointer">
                      <span className="font-medium">{e.subject ?? '(no subject)'}</span>
                      <span className="ml-2 text-xs text-muted-foreground">{when(e.receivedAt)} · {e.kind}{e.orderNumbers.length ? ` · order ${e.orderNumbers.join(', ')}` : ''}{e.totalCents != null ? ` · ${money(e.totalCents)}` : ''}</span>
                    </summary>
                    <pre className="mt-2 max-h-60 overflow-auto whitespace-pre-wrap text-xs text-muted-foreground">{e.bodyText}</pre>
                  </details>
                ))}
              </CardContent>
            </Card>
          )}

          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-base">History</CardTitle></CardHeader>
            <CardContent>
              <ol className="space-y-2 text-sm" data-testid="list-order-events">
                {o.events.map((e) => (
                  <li key={e.id}><span className="text-xs text-muted-foreground">{when(e.createdAt)} · {e.actorName ?? e.actorKind}</span><div>{e.summary}</div></li>
                ))}
              </ol>
            </CardContent>
          </Card>
        </div>

        <div className="order-first space-y-4 lg:order-none">
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-base">Order</CardTitle></CardHeader>
            <CardContent>
              <dl className="grid gap-3 text-sm">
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
                <div className="mt-4 flex flex-wrap gap-2 border-t pt-3">
                  {meta?.shipTo.siteOption && (
                    <Button size="sm" variant="outline" data-testid="button-switch-ship-to"
                      onClick={() => act(() => post(`/api/purchasing/orders/${o.id}/ship-to`, { kind: o.shipToKind === 'site' ? 'primary' : 'site' }), 'Ship-to changed')}>
                      Ship to {o.shipToKind === 'site' ? meta.shipTo.primary : 'the client'}
                    </Button>
                  )}
                  <Button size="sm" variant="ghost" data-testid="button-cancel-order" onClick={async () => { const ok = await act(() => post(`/api/purchasing/orders/${o.id}/cancel`, {}), 'Cancelled: the items are back on To order'); if (ok) navigate('/purchasing/orders'); }}>Cancel order</Button>
                </div>
              )}
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
              <CardTitle className="text-base">Returns</CardTitle>
              {canEdit && placed && <Button size="sm" variant="outline" onClick={() => setReturning(true)} data-testid="button-start-return">Start a return</Button>}
            </CardHeader>
            <CardContent className="text-sm">
              {o.returns.length === 0 ? <p className="text-muted-foreground">None.</p> : (
                <ul className="space-y-1">{o.returns.map((r) => (
                  <li key={r.id} data-testid={`order-return-${r.id}`}>
                    <Link href={`/purchasing/returns/${r.id}`} className="text-primary hover:underline">{r.quantity} × {r.itemName}</Link>
                    {' · '}{r.statusLabel ?? r.status.replace(/_/g, ' ')}{r.rmaNumber ? ` · RMA ${r.rmaNumber}` : ''}{r.windowEndsOn ? ` · window ends ${day(r.windowEndsOn)}` : ''}
                    {r.labelFileId && <> · <a href={`/api/files/${r.labelFileId}`} target="_blank" rel="noreferrer" className="text-primary hover:underline" data-testid={`link-order-return-label-${r.id}`}>Open the label</a></>}
                  </li>
                ))}</ul>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
      {returning && <NewReturnDialog order={o} onClose={() => setReturning(false)} />}
    </div>
  );
}
