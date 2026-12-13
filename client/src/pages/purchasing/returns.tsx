// Request a return (Ben, Dec 13; docs/features/purchasing.md PUR-130..PUR-147): "type in the name of an item we
// ordered and request a return. That gets sent to GrokBot and then GrokBot comes back after a few minutes with a
// return label for you to be able to print."
//  - RequestReturnBox: on Returns. Type the item → what we ordered (order lines, job lines with a PO, ProTrack
//    packages), newest first → pick it (or "Not in the list"), quantity, reason, how it should go back → request.
//  - ReturnDetailPage (/purchasing/returns/:id): waiting for GrokBot (time since, or why the hand-off is held), the
//    label with Print / Open-Share, RMA, drop-off instructions, the window with days left, "Dropped off / shipped",
//    and the tracker fields (status, refund check; amounts for admins only).
import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation } from 'wouter';
import { useQuery } from '@tanstack/react-query';
import { Camera, ExternalLink, Package as PackageIcon, Printer, Search, Share2, Undo2 } from 'lucide-react';
import { PageHeader } from '@/components/page-chrome';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { ApiError, post } from '@/lib/api';
import { cn } from '@/lib/utils';
import { NotFoundPage } from '../main';
import { Chip, day, errorText, nativeSelect, PurchasingTabs, useAct, useMeta, when } from './common';
import { ReturnCard, type Ret } from './more';

export const REASONS: Record<string, string> = { wrong_item: 'Wrong item', damaged: 'Damaged', not_needed: 'Not needed', defective: 'Defective', other: 'Other' };
export const PREFERRED: Record<string, string> = {
  remy_decides: 'Remy decides', ship_back: 'Ship back', drop_off: 'Drop off', vendor_pickup: 'Vendor pickup', rma_replacement: 'RMA replacement',
};

interface Hit {
  kind: 'order_line' | 'project_item' | 'package'; id: string; itemName: string; partNumber: string | null; vendor: string | null; orderNumber: string | null;
  orderId: string | null; orderLabel: string | null; orderDate: string | null; jobName: string | null; poName: string | null; quantity: number; openReturnId: string | null;
}

const KIND_LABEL: Record<Hit['kind'], string> = { order_line: 'Order', project_item: 'Job line', package: 'Package' };

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** The "Request a return" box on Returns. */
export function RequestReturnBox() {
  const [query, setQuery] = useState('');
  const q = useDebounced(query.trim(), 250);
  const [picked, setPicked] = useState<Hit | 'free' | null>(null);
  const { data, isFetching } = useQuery<{ items: Hit[] }>({ queryKey: [`/api/purchasing/returns/search?q=${encodeURIComponent(q)}`], enabled: q.length >= 2 && !picked });
  return (
    <Card className="mb-6 border-primary/40" data-testid="card-request-return">
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-base"><Undo2 className="size-4" /> Request a return</CardTitle>
        <p className="text-sm text-muted-foreground">Type the item. GrokBot gets the return label from the vendor and it shows up here to print, usually in a few minutes.</p>
      </CardHeader>
      <CardContent className="space-y-3">
        {!picked ? (
          <>
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input className="pl-9 text-base" placeholder="Type the item name…" value={query} onChange={(e) => setQuery(e.target.value)} autoComplete="off" aria-label="Item to return" data-testid="input-return-search" />
            </div>
            {q.length >= 2 && (
              <div className="space-y-2" data-testid="list-return-results">
                {isFetching && !data ? <p className="text-sm text-muted-foreground">Searching…</p> : data?.items.length === 0 ? (
                  <p className="text-sm text-muted-foreground" data-testid="text-no-return-results">Nothing we ordered matches “{q}”.</p>
                ) : data?.items.map((h) => (
                  <button
                    key={`${h.kind}-${h.id}`} type="button" disabled={!!h.openReturnId} onClick={() => setPicked(h)}
                    className={cn('block w-full rounded-md border px-3 py-2.5 text-left text-sm transition-colors', h.openReturnId ? 'opacity-70' : 'hover:border-primary hover:bg-primary/5')}
                    data-testid={`result-return-${h.kind}-${h.id}`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="min-w-0 break-words font-medium">{h.itemName}</span>
                      <span className="shrink-0 text-xs text-muted-foreground">{h.quantity > 1 ? `${h.quantity} ordered` : '1 ordered'}</span>
                    </div>
                    <div className="mt-0.5 break-words text-xs text-muted-foreground">
                      {[KIND_LABEL[h.kind], h.vendor, h.orderNumber ? `#${h.orderNumber}` : h.orderLabel, h.orderDate ? day(h.orderDate) : null, h.jobName].filter(Boolean).join(' · ')}
                    </div>
                    {h.openReturnId && <div className="mt-1 text-xs font-medium text-amber-700 dark:text-amber-300">A return is already open for this</div>}
                  </button>
                ))}
                <Button type="button" variant="outline" size="sm" className="w-full sm:w-auto" onClick={() => setPicked('free')} data-testid="button-return-not-listed">Not in the list</Button>
              </div>
            )}
          </>
        ) : (
          <RequestForm hit={picked} initialName={query} onBack={() => setPicked(null)} />
        )}
      </CardContent>
    </Card>
  );
}

function RequestForm({ hit, initialName, onBack }: { hit: Hit | 'free'; initialName: string; onBack: () => void }) {
  const act = useAct();
  const [, navigate] = useLocation();
  const { data: meta } = useMeta();
  const free = hit === 'free';
  const max = free ? 10_000 : Math.max(1, hit.quantity);
  const [form, setForm] = useState({
    itemName: free ? initialName.trim() : hit.itemName, vendor: free ? '' : hit.vendor ?? '', orderNumber: '', quantity: '1',
    reasonKind: 'wrong_item', reasonNote: '', preferredMethod: 'remy_decides', notes: '',
  });
  const [photos, setPhotos] = useState<Array<{ id: string; filename: string }>>([]);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });
  const qty = Number(form.quantity);
  const valid = qty >= 1 && qty <= max && (!free || (form.itemName.trim() && form.vendor.trim())) && (form.reasonKind !== 'other' || form.reasonNote.trim());
  const addPhoto = async (file: File | undefined) => {
    if (!file) return;
    const res = await fetch('/api/files?module=purchasing&entity=purchase_return', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': file.type || 'image/jpeg', 'X-Filename': encodeURIComponent(file.name) }, body: file });
    if (res.ok) {
      const f = await res.json() as { id: string; filename: string };
      setPhotos((p) => [...p, f]);
    }
  };
  return (
    <div className="space-y-3" data-testid="form-request-return">
      <div className="rounded-md bg-muted/50 px-3 py-2 text-sm">
        {free ? <span className="text-muted-foreground">Not in the list: type what it is and where it came from.</span> : (
          <>
            <div className="break-words font-medium" data-testid="text-return-picked">{hit.itemName}</div>
            <div className="break-words text-xs text-muted-foreground">{[hit.vendor, hit.orderNumber ? `#${hit.orderNumber}` : hit.orderLabel, hit.orderDate ? day(hit.orderDate) : null, hit.jobName].filter(Boolean).join(' · ')}</div>
          </>
        )}
        <button type="button" className="mt-1 text-xs text-primary hover:underline" onClick={onBack} data-testid="button-return-change">Change</button>
      </div>
      {free && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="grid gap-1.5"><Label htmlFor="rr-item">Item</Label><Input id="rr-item" className="text-base" value={form.itemName} onChange={set('itemName')} data-testid="input-return-free-item" /></div>
          <div className="grid gap-1.5"><Label htmlFor="rr-vendor">Vendor</Label>
            <Input id="rr-vendor" className="text-base" list="rr-vendors" value={form.vendor} onChange={set('vendor')} data-testid="input-return-free-vendor" />
            <datalist id="rr-vendors">{meta?.vendors.map((v) => <option key={v} value={v} />)}</datalist>
          </div>
          <div className="grid gap-1.5"><Label htmlFor="rr-order">Order number (if known)</Label><Input id="rr-order" className="text-base" value={form.orderNumber} onChange={set('orderNumber')} /></div>
        </div>
      )}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="grid gap-1.5"><Label htmlFor="rr-qty">Quantity{free ? '' : ` (of ${max})`}</Label>
          <Input id="rr-qty" className="text-base" type="number" inputMode="numeric" min={1} max={max} value={form.quantity} onChange={set('quantity')} data-testid="input-return-qty" />
        </div>
        <div className="grid gap-1.5"><Label htmlFor="rr-reason">Why</Label>
          <select id="rr-reason" className={cn(nativeSelect, 'h-10 text-base sm:text-sm')} value={form.reasonKind} onChange={set('reasonKind')} data-testid="select-return-reason">
            {Object.entries(REASONS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </div>
        <div className="grid gap-1.5"><Label htmlFor="rr-method">How it goes back</Label>
          <select id="rr-method" className={cn(nativeSelect, 'h-10 text-base sm:text-sm')} value={form.preferredMethod} onChange={set('preferredMethod')} data-testid="select-return-method">
            {Object.entries(PREFERRED).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </div>
      </div>
      <div className="grid gap-1.5"><Label htmlFor="rr-note">{form.reasonKind === 'other' ? 'What is wrong' : 'Note (optional)'}</Label>
        <Textarea id="rr-note" rows={2} className="text-base sm:text-sm" value={form.reasonNote} onChange={set('reasonNote')} placeholder="e.g. port 3 is dead, box unopened" data-testid="input-return-note" />
      </div>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <label className="inline-flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2 hover:bg-muted" data-testid="button-return-photo">
          <Camera className="size-4" /> Add a photo
          <input type="file" accept="image/*" capture="environment" className="sr-only" onChange={(e) => void addPhoto(e.target.files?.[0])} />
        </label>
        {photos.map((p) => <Chip key={p.id}>{p.filename}</Chip>)}
      </div>
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button variant="ghost" onClick={onBack}>Back</Button>
        <Button disabled={!valid || busy} data-testid="button-request-return" onClick={async () => {
          setBusy(true);
          const out = await act(() => post<{ id: string }>('/api/purchasing/returns/request', {
            source: free ? 'free' : hit.kind, sourceId: free ? null : hit.id,
            itemName: free ? form.itemName : null, vendor: form.vendor || null, orderNumber: form.orderNumber || null,
            quantity: qty, reasonKind: form.reasonKind, reasonNote: form.reasonNote || null, preferredMethod: form.preferredMethod,
            photoFileIds: photos.map((p) => p.id),
          }), 'Return requested: GrokBot gets the label') as { id: string } | undefined;
          setBusy(false);
          if (out) navigate(`/purchasing/returns/${out.id}`);
        }}>Request the return</Button>
      </div>
    </div>
  );
}

// ---------- The return page ----------

interface ReturnDetail extends Ret {
  statusLabel: string; source: string | null; orderLineId: string | null; orderNumber: string | null; orderDate: string | null; poName: string | null; reasonKind: string | null;
  preferredMethod: string | null; preferredMethodLabel: string | null; requestedAt: string | null; createdByName: string | null; claimedByName: string | null; claimExpiresAt: string | null;
  labelReportedAt: string | null; labelReportedByName: string | null; instructions: string | null; carrier: string | null; trackingNumber: string | null; packageId: string | null;
  failureReason: string | null; shippedAt: string | null; shippedByName: string | null; deliveredAt: string | null;
  handoff: { status: string; held: string | null; sentAt: string | null; error: string | null } | null;
  label: { id: string; filename: string; contentType: string; url: string } | null;
  shipFrom: { name: string; line1: string; line2?: string; city: string; state: string; postalCode: string } | null;
  order: { id: string; number: number; vendor: string; vendorOrderNumber: string | null; poName: string; title: string } | null;
}

function minutesSince(iso: string | null, now: number): string {
  if (!iso) return '';
  const m = Math.max(0, Math.round((now - new Date(iso).getTime()) / 60_000));
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  return h < 48 ? `${h} h ${m % 60} min ago` : `${Math.floor(h / 24)} days ago`;
}

function daysLeft(ymd: string | null): number | null {
  if (!ymd) return null;
  return Math.round((new Date(`${ymd}T12:00:00`).getTime() - Date.now()) / 86_400_000);
}

const isPhone = () => typeof window !== 'undefined' && (window.matchMedia?.('(pointer: coarse)').matches || window.innerWidth < 768);

/** Print: a PDF opens in the browser's viewer (print from there); an image opens on a page that prints itself. */
export function printLabel(label: { url: string; contentType: string; filename: string }) {
  if (label.contentType === 'application/pdf') {
    window.open(label.url, '_blank', 'noopener');
    return;
  }
  const w = window.open('', '_blank');
  if (!w) {
    window.location.href = label.url;
    return;
  }
  const safe = label.filename.replace(/[<>&"]/g, '');
  const src = new URL(label.url, window.location.origin).href.replace(/"/g, '%22');
  w.document.write(`<!doctype html><html><head><title>${safe}</title><style>@page{margin:0.25in}html,body{margin:0;background:#fff}img{display:block;max-width:100%;max-height:100vh;margin:0 auto}</style></head><body><img src="${src}" alt="Return label" onload="setTimeout(function(){window.print()},100)"></body></html>`);
  w.document.close();
}

/** Phones: share the file (AirDrop, Files, a printer app), else open it. */
async function shareLabel(label: { url: string; contentType: string; filename: string }) {
  try {
    const blob = await (await fetch(label.url, { credentials: 'same-origin' })).blob();
    const file = new File([blob], label.filename, { type: label.contentType });
    if (navigator.canShare?.({ files: [file] })) {
      await navigator.share({ files: [file], title: label.filename });
      return;
    }
  } catch {
    // fall through to opening it
  }
  window.open(label.url, '_blank', 'noopener');
}

export function ReturnDetailPage({ id }: { id: string }) {
  const { data: r, error, isLoading } = useQuery<ReturnDetail>({
    queryKey: [`/api/purchasing/returns/${id}`],
    refetchInterval: (q) => (q.state.data?.status === 'requested' ? 20_000 : false),
  });
  const { data: meta } = useMeta();
  const act = useAct();
  const [now, setNow] = useState(() => Date.now());
  const [shipping, setShipping] = useState(false);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);
  const left = useMemo(() => daysLeft(r?.windowEndsOn ?? null), [r?.windowEndsOn]);
  if (error instanceof ApiError && error.status === 404) return <NotFoundPage />;
  if (isLoading || !r) return <div className="mx-auto max-w-4xl text-sm text-muted-foreground">Loading…</div>;
  const canEdit = !!meta?.canEdit;
  const claimed = r.status === 'requested' && r.claimedByName && r.claimExpiresAt && new Date(r.claimExpiresAt).getTime() > now;
  const finished = ['refunded', 'closed'].includes(r.status);
  return (
    <div className="mx-auto max-w-4xl">
      <PurchasingTabs />
      <PageHeader
        title={`${r.quantity} × ${r.itemName}`}
        description={[r.vendor, r.orderNumber ? `order ${r.orderNumber}` : null, r.jobName].filter(Boolean).join(' · ') || undefined}
        actions={<Link href="/purchasing/returns" className="text-sm text-primary hover:underline">All returns</Link>}
      />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Chip tone={r.status === 'failed' ? 'bad' : r.status === 'label_ready' || finished ? 'good' : r.status === 'requested' ? 'warn' : 'muted'} testId="text-return-status">{r.statusLabel}</Chip>
        {left != null && !finished && <Chip tone={left < 0 ? 'bad' : left <= 7 ? 'warn' : 'muted'} testId="text-return-window">{left < 0 ? `Window closed ${-left} days ago` : `Return window: ${left} ${left === 1 ? 'day' : 'days'} left (ends ${day(r.windowEndsOn)})`}</Chip>}
      </div>

      {r.status === 'requested' && (
        <Card className="mb-4" data-testid="card-return-waiting">
          <CardContent className="space-y-1 py-4 text-sm">
            {r.handoff?.status === 'held' ? (
              <p className="font-medium text-amber-800 dark:text-amber-300" data-testid="text-return-held">Held: {r.handoff.held === 'GrokBot switch off' ? 'GrokBot switch off' : r.handoff.held}. Nothing was sent to GrokBot yet.</p>
            ) : claimed ? (
              <p className="font-medium" data-testid="text-return-waiting">{r.claimedByName} is getting the label · requested {minutesSince(r.requestedAt, now)}</p>
            ) : (
              <p className="font-medium" data-testid="text-return-waiting">Sent to GrokBot, waiting for the label · {minutesSince(r.requestedAt, now)}</p>
            )}
            {r.handoff?.status === 'held' && <p className="text-muted-foreground">It goes out once the “Return requested: tell GrokBot” switch is on (Admin → Automations) and sending is on. Remy can still pick it up with returns_ready.</p>}
            {r.handoff?.status === 'queued' && <p className="text-muted-foreground">GrokBot did not take the note yet; it is retried every 15 minutes.</p>}
          </CardContent>
        </Card>
      )}

      {r.status === 'failed' && (
        <Card className="mb-4 border-red-500/40" data-testid="card-return-failed">
          <CardContent className="space-y-2 py-4 text-sm">
            <p className="font-medium">GrokBot could not get a label: <span data-testid="text-return-failure">{r.failureReason}</span></p>
            {canEdit && <Button size="sm" variant="outline" onClick={() => act(() => post(`/api/purchasing/returns/${r.id}/resend`, {}), 'Sent to GrokBot again')} data-testid="button-resend-return">Send to GrokBot again</Button>}
          </CardContent>
        </Card>
      )}

      {r.label && (
        <Card className="mb-4" data-testid="card-return-label">
          <CardHeader className="pb-2"><CardTitle className="text-base">Return label</CardTitle></CardHeader>
          <CardContent className="space-y-3 text-sm">
            <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
              <Button size="lg" onClick={() => printLabel(r.label!)} data-testid="button-print-label"><Printer /> Print</Button>
              <Button size="lg" variant="outline" onClick={() => (isPhone() ? void shareLabel(r.label!) : window.open(r.label!.url, '_blank', 'noopener'))} data-testid="button-share-label">
                {typeof navigator !== 'undefined' && 'share' in navigator ? <Share2 /> : <ExternalLink />} Open / share
              </Button>
            </div>
            {r.label.contentType.startsWith('image/') && <img src={r.label.url} alt="Return label" className="max-h-80 w-auto max-w-full rounded border bg-white" data-testid="img-return-label" />}
            <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div><dt className="text-xs text-muted-foreground">RMA number</dt><dd className="font-mono text-base" data-testid="text-rma">{r.rmaNumber ?? '—'}</dd></div>
              <div><dt className="text-xs text-muted-foreground">How</dt><dd>{PREFERRED[r.method] ?? r.method}{r.carrier ? ` · ${r.carrier.toUpperCase()}` : ''}{r.trackingNumber ? ` ${r.trackingNumber}` : ''}</dd></div>
              {r.instructions && <div className="sm:col-span-2"><dt className="text-xs text-muted-foreground">Instructions</dt><dd className="whitespace-pre-wrap" data-testid="text-return-instructions">{r.instructions}</dd></div>}
              <div><dt className="text-xs text-muted-foreground">From GrokBot</dt><dd>{r.labelReportedByName ?? '—'} · {when(r.labelReportedAt)}</dd></div>
              <div><dt className="text-xs text-muted-foreground">File</dt><dd className="break-all">{r.label.filename}</dd></div>
            </dl>
          </CardContent>
        </Card>
      )}

      {canEdit && ['label_ready', 'open', 'failed'].includes(r.status) && (
        <div className="mb-4">
          <Button size="lg" variant={r.status === 'label_ready' ? 'default' : 'outline'} className="w-full sm:w-auto" onClick={() => setShipping(true)} data-testid="button-mark-shipped"><PackageIcon /> Dropped off / shipped</Button>
        </div>
      )}
      {r.shippedAt && (
        <p className="mb-4 text-sm" data-testid="text-return-shipped">
          Dropped off / shipped by {r.shippedByName ?? '—'} · {when(r.shippedAt)}{r.trackingNumber ? ` · ${r.carrier?.toUpperCase() ?? ''} ${r.trackingNumber}` : ''}
          {r.packageId && <> · <a href="/protrack/returns" className="text-primary hover:underline">ProTrack Returns</a></>}
          {r.deliveredAt && <> · delivered to the vendor {when(r.deliveredAt)}</>}
        </p>
      )}

      <Card className="mb-4">
        <CardHeader className="pb-2"><CardTitle className="text-base">The request</CardTitle></CardHeader>
        <CardContent>
          <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
            <div><dt className="text-xs text-muted-foreground">Why</dt><dd data-testid="text-return-reason">{r.reason ?? '—'}</dd></div>
            <div><dt className="text-xs text-muted-foreground">How Ben wants it back</dt><dd>{r.preferredMethodLabel ?? '—'}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Requested</dt><dd>{r.createdByName ?? '—'} · {when(r.requestedAt ?? r.createdAt)}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Order</dt><dd>
              {r.order ? <Link href={`/purchasing/orders/${r.order.id}`} className="text-primary hover:underline" data-testid="link-return-order">Order {r.order.number}{r.order.vendorOrderNumber ? ` (${r.order.vendorOrderNumber})` : ''}</Link> : r.orderNumber ?? '—'}
              {r.orderDate ? ` · ${day(r.orderDate)}` : ''}
            </dd></div>
            {r.shipFrom && <div className="sm:col-span-2"><dt className="text-xs text-muted-foreground">Ships from</dt><dd>{[r.shipFrom.name, r.shipFrom.line1, r.shipFrom.line2, `${r.shipFrom.city}, ${r.shipFrom.state} ${r.shipFrom.postalCode}`].filter(Boolean).join(', ')}</dd></div>}
            {r.notes && <div className="sm:col-span-2"><dt className="text-xs text-muted-foreground">Notes</dt><dd className="whitespace-pre-wrap">{r.notes}</dd></div>}
          </dl>
        </CardContent>
      </Card>

      <ReturnCard r={r} canEdit={canEdit} admin={!!meta?.seesAllCosts} />
      {shipping && <ShippedDialog id={r.id} carrier={r.carrier} tracking={r.trackingNumber} onClose={() => setShipping(false)} />}
    </div>
  );
}

function ShippedDialog({ id, carrier, tracking, onClose }: { id: string; carrier: string | null; tracking: string | null; onClose: () => void }) {
  const act = useAct();
  const [t, setT] = useState(tracking ?? '');
  const [c, setC] = useState(carrier ?? '');
  const [err, setErr] = useState<string | null>(null);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle>Dropped off / shipped</DialogTitle></DialogHeader>
        <div className="grid gap-3">
          <div className="grid gap-1.5"><Label htmlFor="ret-track">Tracking number (if there is one)</Label><Input id="ret-track" className="text-base" value={t} onChange={(e) => setT(e.target.value)} data-testid="input-return-tracking" /></div>
          <div className="grid gap-1.5"><Label htmlFor="ret-carrier">Carrier</Label>
            <select id="ret-carrier" className={cn(nativeSelect, 'h-10 text-base sm:text-sm')} value={c} onChange={(e) => setC(e.target.value)}>
              <option value="">Work it out from the number</option><option value="ups">UPS</option><option value="fedex">FedEx</option><option value="usps">USPS</option><option value="amazon">Amazon</option>
            </select>
          </div>
          <p className="text-xs text-muted-foreground">With a tracking number it shows on ProTrack → Returns (not in the receiving list), and the return moves to “Waiting for refund” when the carrier delivers it to the vendor.</p>
          {err && <p className="text-sm text-red-600">{err}</p>}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button data-testid="button-save-shipped" onClick={async () => {
            try {
              const ok = await act(() => post(`/api/purchasing/returns/${id}/shipped`, { trackingNumber: t.trim() || null, carrier: c || null }), 'Marked as dropped off');
              if (ok) onClose();
            } catch (e) {
              setErr(errorText(e));
            }
          }}>Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
