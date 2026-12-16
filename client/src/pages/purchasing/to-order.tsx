import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
// To order (PUR-020..PUR-027): what each job still needs, grouped by job and sorted by when it must be ordered
// (order timing from the business rules). Mike or Ben checks the lines, picks vendors where routing could not,
// and prepares the orders. Jobs not accepted or without a cleared deposit are blocked for their own equipment
// lines (D-51: nothing waits on a D-Tools comparison any more). Items technicians flagged wait here until Mike or Ben takes them on.
import { LoadError } from '@/components/load-error';
import { useMemo, useState } from 'react';
import { Link, useLocation } from 'wouter';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, CircleAlert, PackageCheck, Plus, ShoppingCart } from 'lucide-react';
import { PageHeader } from '@/components/page-chrome';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { patch, post } from '@/lib/api';
import { Chip, day, money, nativeSelect, PurchasingTabs, SOURCE_LABELS, TIMING_TONE, useAct, useMeta, type JobBlock, type Order, type Request } from './common';
import { pillSelect, Section } from '../clean-kit';

interface ToOrder { jobs: JobBlock[]; other: Request[] }

export function ToOrderPage() {
  const { data, isLoading, error, refetch } = useQuery<ToOrder>({ queryKey: ['/api/purchasing/to-order'] });
  const { data: meta } = useMeta();
  const [adding, setAdding] = useState(false);
  const count = (data?.jobs.reduce((t, j) => t + j.requests.length, 0) ?? 0) + (data?.other.length ?? 0);
  return (
    <div className="mx-auto max-w-6xl">
      <PurchasingTabs />
      <PageHeader
        title="To order"
        description="What each job still needs, by order-by date. ProTech OS prepares the orders; GrokBot places them."
        actions={meta?.canEdit && <Button size="sm" onClick={() => setAdding(true)} data-testid="button-add-request"><Plus /> Add item</Button>}
        className="mb-4"
      />
      {error ? <LoadError label="items to order" error={error} retry={() => void refetch()} /> : isLoading || !data ? <p className="text-sm text-muted-foreground">Loading…</p> : count === 0 && !data.jobs.length ? (
        <Section><p className="px-4 py-8 text-center text-sm text-muted-foreground" data-testid="text-nothing-to-order">Nothing to order. Every job line is ordered, in stock or on its way.</p></Section>
      ) : (
        <div className="space-y-5">
          {data.jobs.map((j) => <JobCard key={j.projectId} job={j} />)}
          {data.other.length > 0 && <OtherCard requests={data.other} />}
        </div>
      )}
      {adding && <AddRequestDialog onClose={() => setAdding(false)} />}
    </div>
  );
}

function GateChips({ job }: { job: JobBlock }) {
  return (
    <div className="flex flex-wrap gap-1.5" data-testid={`gates-${job.projectId}`}>
      {job.gates.map((g) => (
        <Chip key={g.key} tone={g.ok ? 'good' : 'bad'} testId={`gate-${g.key}-${g.ok ? 'ok' : 'blocked'}`}>
          {g.ok ? <CheckCircle2 className="size-3" /> : <CircleAlert className="size-3" />}{g.label}
        </Chip>
      ))}
    </div>
  );
}

function RequestRow({ r, vendors, canEdit, selected, onToggle }: { r: Request; vendors: string[]; canEdit: boolean; selected: boolean; onToggle: (v: boolean) => void }) {
  const act = useAct();
  const flagged = r.status === 'flagged';
  const vendorList = r.vendor && !vendors.includes(r.vendor) ? [r.vendor, ...vendors] : vendors;
  return (
    <li className="flex flex-wrap items-start gap-x-3 gap-y-1.5 px-4 py-2.5 text-sm" data-testid={`row-request-${r.id}`}>
      {canEdit && !flagged && <Checkbox className="mt-0.5" checked={selected} onCheckedChange={(v) => onToggle(v === true)} aria-label={`Order ${r.itemName}`} data-testid={`check-request-${r.id}`} />}
      <div className="min-w-0 flex-1 basis-56">
        <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
          <div className="min-w-0 font-medium [overflow-wrap:anywhere]">{r.quantity} × {r.itemName}</div>
          {!r.priceHidden && r.unitCostCents != null && <span className="text-[13px] tabular-nums text-muted-foreground" data-testid={`price-${r.id}`}>{money(r.unitCostCents)} each</span>}
        </div>
        <div className="text-xs text-muted-foreground">
          {[r.brand, r.partNumber].filter(Boolean).join(' · ')}{r.brand || r.partNumber ? ' · ' : ''}{SOURCE_LABELS[r.source] ?? r.source}
          {r.requestedByName && r.source !== 'shortage' ? ` by ${r.requestedByName}` : ''}
        </div>
        {(r.freeStock ?? 0) > 0 && <div className="mt-1 text-xs text-amber-700 dark:text-amber-300">{r.freeStock} free in stock: pull from inventory if you can.</div>}
        {r.routeNote && <div className="mt-1 text-xs text-muted-foreground">{r.routeNote}</div>}
        {r.note && <div className="mt-1 text-xs text-muted-foreground">{r.note}</div>}
      </div>
      <div className={`flex flex-wrap items-center gap-2 max-sm:w-full ${canEdit && !flagged ? 'sm:pl-7' : ''}`}>
        {canEdit ? (
          <select
            className={`${pillSelect} max-sm:min-w-0 max-sm:flex-1 max-sm:min-h-10`} value={r.vendor ?? ''} aria-label={`Vendor for ${r.itemName}`} data-testid={`select-vendor-${r.id}`}
            onChange={(e) => act(() => patch(`/api/purchasing/requests/${r.id}`, { vendor: e.target.value || null }), 'Vendor changed')}
          >
            <option value="">Pick a vendor…</option>
            {vendorList.map((v) => <option key={v} value={v}>{v}</option>)}
          </select>
        ) : <span className="text-sm">{r.vendor ?? 'No vendor yet'}</span>}
        {canEdit && flagged && (
          <>
            <Button size="sm" onClick={() => act(() => post(`/api/purchasing/requests/${r.id}/convert`), 'Added to the order list')} data-testid={`button-take-on-${r.id}`}>Take it on</Button>
            <Button size="sm" variant="ghost" onClick={() => act(() => post(`/api/purchasing/requests/${r.id}/cancel`), 'Dismissed')} data-testid={`button-dismiss-${r.id}`}>Dismiss</Button>
          </>
        )}
        {canEdit && !flagged && r.source !== 'shortage' && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="sm" variant="outline" className="max-sm:min-h-10" aria-label={'Actions for ' + r.itemName}>Actions</Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem className="min-h-10 text-destructive" onSelect={() => void act(() => post(`/api/purchasing/requests/${r.id}/cancel`), 'Removed')} data-testid={`button-remove-${r.id}`}>Remove from list</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
    </li>
  );
}

function usePrepare() {
  const act = useAct();
  const [, navigate] = useLocation();
  return async (requestIds: string[], shipTo?: 'primary' | 'site') => {
    const out = await act(() => post<{ orders: Order[] }>('/api/purchasing/orders/prepare', { requestIds, shipTo }), 'Orders prepared') as { orders: Order[] } | undefined;
    if (out?.orders.length === 1) navigate(`/purchasing/orders/${out.orders[0]!.id}`);
    else if (out) navigate('/purchasing/orders');
  };
}

function JobCard({ job }: { job: JobBlock }) {
  const { data: meta } = useMeta();
  const act = useAct();
  const prepare = usePrepare();
  const open = useMemo(() => job.requests.filter((r) => r.status === 'open'), [job.requests]);
  const flagged = job.requests.filter((r) => r.status === 'flagged');
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const selected = picked ?? new Set(open.map((r) => r.id));
  const chosen = open.filter((r) => selected.has(r.id));
  const blockedForShortages = job.blocked.length > 0 && chosen.some((r) => r.source === 'shortage');
  const canEdit = !!meta?.canEdit;
  return (
    <section className="min-w-0 overflow-hidden rounded-xl bg-surface ring-1 ring-line/70" data-testid={`card-job-${job.projectId}`}>
      <div className="space-y-2 px-4 py-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <h2 className="text-[15px] font-semibold leading-5">{job.customerName ? `${job.customerName} · ${job.jobName}` : job.jobName}</h2>
            <p className="mt-0.5 text-[13px] text-muted-foreground">Install {day(job.installDate)}{job.timing.orderBy ? ` · order by ${day(job.timing.orderBy)}` : ''}</p>
          </div>
          <Chip tone={TIMING_TONE[job.timing.state] ?? 'muted'} testId={`timing-${job.projectId}`}>
            {job.timing.state === 'late' || job.timing.state === 'courier' ? <AlertTriangle className="size-3" /> : null}{job.timing.label}
          </Chip>
        </div>
        <GateChips job={job} />
        {canEdit && (
          <div className="flex flex-wrap items-center gap-1.5">
            {meta?.canApprove && (
              <Button size="sm" variant="outline" data-testid={`button-deposit-${job.projectId}`}
                onClick={() => act(() => post(`/api/purchasing/jobs/${job.projectId}/flags`, { depositCleared: !job.depositCleared }), job.depositCleared ? 'Deposit marked not cleared' : 'Deposit marked cleared')}>
                {job.depositCleared ? 'Deposit not cleared after all' : 'Mark deposit cleared'}
              </Button>
            )}
            {!job.fromDTools && (
              <Button size="sm" variant="outline" data-testid={`button-accepted-${job.projectId}`}
                onClick={() => act(() => post(`/api/purchasing/jobs/${job.projectId}/flags`, { accepted: !job.accepted }), job.accepted ? 'Marked not accepted' : 'Marked accepted')}>
                {job.accepted ? 'Not accepted after all' : 'Mark project accepted'}
              </Button>
            )}
          </div>
        )}
      </div>
      <div>
        {flagged.length > 0 && (
          <div className="border-t border-line">
            <p className="px-4 pt-2.5 text-xs font-medium text-muted-foreground">Flagged in the field (waiting for Mike or Ben)</p>
            <ul className="divide-y divide-line">{flagged.map((r) => <RequestRow key={r.id} r={r} vendors={meta?.vendors ?? []} canEdit={canEdit} selected={false} onToggle={() => {}} />)}</ul>
          </div>
        )}
        {open.length > 0 && (
          <ul className="divide-y divide-line border-t border-line">
            {open.map((r) => (
              <RequestRow key={r.id} r={r} vendors={meta?.vendors ?? []} canEdit={canEdit} selected={selected.has(r.id)}
                onToggle={(v) => { const next = new Set(selected); if (v) next.add(r.id); else next.delete(r.id); setPicked(next); }} />
            ))}
          </ul>
        )}
        {job.fromInventory.length > 0 && (
          <div className="border-t border-line px-4 py-2.5 text-sm">
            <p className="mb-1 flex items-center gap-1.5 text-xs font-medium text-muted-foreground"><PackageCheck className="size-3.5" /> From inventory, not ordered</p>
            <ul className="space-y-0.5">{job.fromInventory.map((f, i) => <li key={i}>{f.quantity} × {f.itemName} <span className="text-xs text-muted-foreground">{f.note}</span></li>)}</ul>
          </div>
        )}
        {canEdit && open.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line bg-surface-sunk/40 px-4 py-2.5">
            <p className="text-xs text-muted-foreground">
              {blockedForShortages ? `Blocked: ${job.blocked.join('; ')}.` : `${chosen.length} of ${open.length} selected. One order per vendor; ship-to ${job.timing.courier ? 'the site by courier' : 'NextFab'}.`}
            </p>
            <Button size="sm" disabled={!chosen.length || blockedForShortages} onClick={() => prepare(chosen.map((r) => r.id))} data-testid={`button-prepare-${job.projectId}`}>
              <ShoppingCart /> Prepare {chosen.length === 1 ? 'order' : 'orders'}
            </Button>
          </div>
        )}
      </div>
    </section>
  );
}

function OtherCard({ requests }: { requests: Request[] }) {
  const { data: meta } = useMeta();
  const prepare = usePrepare();
  const open = requests.filter((r) => r.status === 'open');
  return (
    <Section title="Not for a job (Business Expenses)" testId="card-business-expenses">
        <ul className="divide-y divide-line">{requests.map((r) => <RequestRow key={r.id} r={r} vendors={meta?.vendors ?? []} canEdit={!!meta?.canEdit} selected onToggle={() => {}} />)}</ul>
        {meta?.canEdit && open.length > 0 && (
          <div className="flex justify-end border-t border-line px-4 py-2.5">
            <Button size="sm" onClick={() => prepare(open.map((r) => r.id))} data-testid="button-prepare-business"><ShoppingCart /> Prepare orders</Button>
          </div>
        )}
    </Section>
  );
}

function AddRequestDialog({ onClose }: { onClose: () => void }) {
  const { data: meta } = useMeta();
  const { data: jobs } = useQuery<Array<{ projectId: string; name: string; jobName: string; customerName: string | null }>>({ queryKey: ['/api/purchasing/jobs'] });
  const act = useAct();
  const [form, setForm] = useState({ projectId: '', itemName: '', partNumber: '', quantity: '1', unitCost: '', vendor: '', note: '' });
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });
  const save = async () => {
    const ok = await act(() => post('/api/purchasing/requests', {
      projectId: form.projectId || null, itemName: form.itemName, partNumber: form.partNumber || null, quantity: Number(form.quantity) || 1,
      unitCost: form.unitCost ? Number(form.unitCost) : null, vendor: form.vendor || null, note: form.note || null,
    }), 'Added to the order list');
    if (ok) onClose();
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader><DialogTitle>Add an item to order</DialogTitle></DialogHeader>
        <div className="grid gap-3">
          <div className="grid gap-1.5">
            <Label htmlFor="req-job">Job</Label>
            <select id="req-job" className={nativeSelect} value={form.projectId} onChange={set('projectId')} data-testid="select-request-job">
              <option value="">Not for a job (Business Expenses)</option>
              {jobs?.map((j) => <option key={j.projectId} value={j.projectId}>{j.customerName ? `${j.customerName} · ${j.jobName}` : j.jobName}</option>)}
            </select>
          </div>
          <div className="grid gap-1.5"><Label htmlFor="req-item">Item</Label><Input id="req-item" value={form.itemName} onChange={set('itemName')} data-testid="input-request-item" /></div>
          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-1.5"><Label htmlFor="req-part">Part number</Label><Input id="req-part" value={form.partNumber} onChange={set('partNumber')} /></div>
            <div className="grid gap-1.5"><Label htmlFor="req-qty">Quantity</Label><Input id="req-qty" type="number" min={1} value={form.quantity} onChange={set('quantity')} data-testid="input-request-qty" /></div>
          </div>
          <div className="grid gap-3">
            <div className="grid gap-1.5"><Label htmlFor="req-cost">Price each ($)</Label><Input id="req-cost" type="number" min={0} step="0.01" value={form.unitCost} onChange={set('unitCost')} data-testid="input-request-cost" /></div>
            <div className="grid gap-1.5">
              <Label htmlFor="req-vendor">Vendor</Label>
              <select id="req-vendor" className={nativeSelect + " w-full min-w-0"} value={form.vendor} onChange={set('vendor')} data-testid="select-request-vendor">
                <option value="">By the routing rules</option>
                {meta?.vendors.map((v) => <option key={v} value={v}>{v}</option>)}
              </select>
            </div>
          </div>
          <div className="grid gap-1.5"><Label htmlFor="req-note">Note</Label><Textarea id="req-note" rows={2} value={form.note} onChange={set('note')} /></div>
        </div>
        <p role="status" className="rounded-xl bg-surface-sunk px-3 py-2 text-sm [overflow-wrap:anywhere]">
          Destination · {form.projectId ? jobs?.find(j => j.projectId === form.projectId)?.jobName ?? "Selected job" : "Business Expenses"}
        </p>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button disabled={!form.itemName.trim()} onClick={save} data-testid="button-save-request">{form.projectId ? "Add to job" : "Add to business expenses"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
