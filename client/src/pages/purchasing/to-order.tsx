import { PageTools } from '@/shell/PageTools';
import { PageSearch } from '../money/common';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
// To order (PUR-020..PUR-027): what each job still needs, grouped by job and sorted by when it must be ordered
// (order timing from the business rules). Mike or Ben checks the lines, picks vendors where routing could not,
// and prepares the orders. Jobs not accepted or without a cleared deposit are blocked for their own equipment
// lines (D-51: nothing waits on a D-Tools comparison any more). Items technicians flagged wait here until Mike or Ben takes them on.
import { CostReview, EarlyReview, StagingLink } from './procurement';
import { LoadError } from '@/components/load-error';
import { useMemo, useRef, useState } from 'react';
import { Link, useLocation, useSearch } from 'wouter';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, ChevronRight, CheckCircle2, CircleAlert, PackageCheck, Plus, ShoppingCart } from 'lucide-react';
import { PageHeader } from '@/components/page-chrome';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { patch, post } from '@/lib/api';
import { useAuth } from '@/hooks/use-auth';
import { cn } from '@/lib/utils';
import { vendorNameIssue } from '@shared/purchasing-vendor';
import { productCheckHold } from '@shared/product-checks';
import { Chip, day, money, nativeSelect, PurchasingTabs, ownerSetupMessage, SOURCE_LABELS, TIMING_TONE, useAct, useMeta, type JobBlock, type Order, type Request } from './common';
import { pillSelect, Section } from '../clean-kit';

interface ToOrder { jobs: JobBlock[]; other: Request[] }
const expenseLabel = 'Business expenses';

export function ToOrderPage() {
  const { data, isLoading, error, refetch } = useQuery<ToOrder>({ queryKey: ['/api/purchasing/to-order'] });
  const { data: meta } = useMeta();
  const [adding, setAdding] = useState(false);
  // Undefined shows all clients. Null opens requests with no project.
  const [, navigateClient] = useLocation();
  const selection = new URLSearchParams(useSearch()).get('client');
  const selected = selection === null ? undefined : selection === 'expenses' ? null : selection;
  const setSelected = (id: string | null) => navigateClient('/purchasing?client=' + encodeURIComponent(id ?? 'expenses'));
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const clients = useMemo(() => {
    const groups = new Map<string, { id: string; name: string; jobs: JobBlock[] }>();
    for (const job of data?.jobs ?? []) {
      const name = job.customerName?.trim() || job.jobName;
      const id = job.customerId ?? (job.customerName?.trim() ? 'name-' + name.toLowerCase() : job.projectId);
      const group = groups.get(id) ?? { id, name, jobs: [] as JobBlock[] };
      group.jobs.push(job);
      groups.set(id, group);
    }
    return [...groups.values()];
  }, [data]);
  const client = clients.find(c => c.id === selected);
  const expenses = data?.other.filter(r => r.status === 'open' || r.status === 'flagged') ?? [];
  const hasExpenses = expenses.length > 0;
  const viewingExpenses = selected === null && hasExpenses;
  const detail = viewingExpenses || !!client;
  const query = search.trim().toLowerCase();
  const matches = clients.filter(c => c.name.toLowerCase().includes(query));
  const showExpenses = !detail && hasExpenses && expenseLabel.toLowerCase().includes(query);
  const pageSize = 10;
  const lastPage = Math.max(0, Math.ceil(matches.length / pageSize) - 1);
  const current = Math.min(lastPage, page);
  const requests = viewingExpenses ? expenses : client?.jobs.flatMap(j => j.requests) ?? [];
  const units = requests.filter(r => r.status === 'open' && !r.purchaseHold).reduce((sum, r) => sum + r.quantity, 0);
  const held = requests.filter(r => r.status === 'open' && r.purchaseHold).reduce((sum, r) => sum + r.quantity, 0);
  const flags = requests.filter(r => r.status === 'flagged').length;
  return (
    <div className="w-full min-w-0">
      <PurchasingTabs />
      <PageHeader
        title={viewingExpenses ? expenseLabel : client?.name ?? 'To order'}
        description={detail
          ? `${units} ${units === 1 ? 'unit' : 'units'} to order${held ? ` · ${held} on hold` : ''}${flags ? ` · ${flags} flagged for review` : ''}`
          : !clients.length && hasExpenses ? 'Review purchases without a project.' : 'Select a client to review outstanding items and quantities.'}
        className="mb-4"
      />
      <PageTools
        search={!detail && clients.length > 0 && <PageSearch type="text" aria-label="Search clients" placeholder="Search clients" value={search} onChange={e => { setSearch(e.target.value); setPage(0); }} />}
        action={meta?.canEdit && <Button size="sm" onClick={() => setAdding(true)} data-testid="button-add-request"><Plus /> <span>Add item</span></Button>}
      />
      {error ? <LoadError label="items to order" error={error} retry={() => void refetch()} /> : isLoading || !data ? <p className="text-sm text-muted-foreground">Loading…</p> : !clients.length && !hasExpenses ? (
        <Section><p className="px-4 py-8 text-center text-sm text-muted-foreground" data-testid="text-nothing-to-order">Nothing to order for active, accepted projects.</p></Section>
      ) : detail ? (
        <div className="space-y-4">
          {client?.jobs.map(j => <JobCard key={j.projectId} job={j} />)}
          {viewingExpenses && <OtherCard requests={expenses} />}
          <p className="text-sm text-muted-foreground">Preparing orders groups selected items by vendor and runs approval checks. GrokBot can place approved orders with vendors.</p>
        </div>
      ) : (
        <div className="space-y-3">
          {showExpenses && <Button size="sm" variant="outline" className="max-md:h-11" onClick={() => setSelected(null)}>{expenseLabel}</Button>}
          {(matches.length > 0 || !showExpenses) && <div className="divide-y divide-line overflow-hidden rounded-xl bg-surface ring-1 ring-line/70">
            {matches.slice(current * pageSize, (current + 1) * pageSize).map(c => (
              <button key={c.id} type="button" onClick={() => setSelected(c.id)}
                className="flex min-h-12 w-full items-center justify-between gap-3 px-4 py-3 text-left text-sm font-medium hover:bg-surface-sunk focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary">
                <span className="min-w-0 [overflow-wrap:anywhere]">{c.name}</span>
                <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
              </button>
            ))}
            {!matches.length && <p className="p-4 text-sm text-muted-foreground">No matching clients.</p>}
          </div>}
          {lastPage > 0 && <div className="flex items-center justify-between text-sm">
            <Button variant="outline" size="sm" disabled={!current} onClick={() => setPage(current - 1)}>Previous</Button>
            {current + 1} of {lastPage + 1}
            <Button variant="outline" size="sm" disabled={current === lastPage} onClick={() => setPage(current + 1)}>Next</Button>
          </div>}
        </div>
      )}
      {adding && <AddRequestDialog initialJob={client?.jobs.length === 1 ? client.jobs[0]?.projectId : undefined} onClose={() => setAdding(false)} />}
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

function VendorPicker({ r, vendors }: { r: Request; vendors: string[] }) {
  const act = useAct();
  const select = useRef<HTMLSelectElement>(null);
  const [saving, setSaving] = useState(false);
  const [draft, setDraft] = useState<(Pick<Request, 'vendor' | 'requestVersion'> & { name: string }) | null>(null);
  const vendor = r.vendor?.trim() || '';
  const choices = vendor && !vendors.includes(vendor) ? [vendor, ...vendors] : vendors;
  // Keep the request the user saw when opening the form, even if the page refreshes underneath.
  const basis = draft ?? r;
  const stale = basis.vendor !== r.vendor || basis.requestVersion !== r.requestVersion;
  const issue = stale ? 'This request changed. Close and check the current vendor.' : draft && vendorNameIssue(draft.name);
  const warning = stale || draft?.name ? issue : null;
  async function save(name: string | null) {
    if (saving || issue) return;
    setSaving(true);
    const updated = await act(() => patch(`/api/purchasing/requests/${r.id}`, {
      vendor: name,
      ...(basis.requestVersion && { expectedVendor: basis.vendor, expectedRequestVersion: basis.requestVersion }),
    }), 'Vendor changed');
    setSaving(false);
    if (updated) setDraft(null);
  }
  return (
    <>
      <select ref={select} disabled={saving}
        className={cn(pillSelect, 'min-w-0 sm:max-w-60 max-sm:flex-1 max-sm:h-9 max-sm:text-base', vendor ? 'bg-surface-sunk' : 'bg-warn-soft text-warn')}
        value={vendor} aria-label={`Vendor for ${r.itemName}`} data-testid={`select-vendor-${r.id}`}
        onChange={e => {
          if (e.target.value === '__other__') setDraft({ name: '', vendor: r.vendor, requestVersion: r.requestVersion });
          else void save(e.target.value || null);
        }}
      >
        <option value="">Choose a vendor</option>
        {choices.map(v => <option key={v} value={v}>{v}</option>)}
        <option value="__other__">Other vendor…</option>
      </select>
      {draft && (
        <Dialog open onOpenChange={open => { if (!open && !saving) setDraft(null); }}>
          <DialogContent className="max-w-sm" onCloseAutoFocus={e => { e.preventDefault(); select.current?.focus(); }}>
            <DialogHeader>
              <DialogTitle>Other vendor</DialogTitle>
              <DialogDescription className="[overflow-wrap:anywhere]">{r.quantity} × {r.itemName}</DialogDescription>
            </DialogHeader>
            <form className="grid min-w-0 gap-4" onSubmit={e => { e.preventDefault(); void save(draft.name.trim()); }}>
              <div className="grid min-w-0 gap-1.5">
                <Label htmlFor={'vendor-' + r.id}>Vendor name</Label>
                <Input id={'vendor-' + r.id} className="min-w-0 max-sm:text-base" autoComplete="off"
                  value={draft.name} required disabled={saving || stale}
                  onChange={e => setDraft({ ...draft, name: e.target.value })}
                  aria-invalid={!!warning} aria-describedby={'vendor-hint-' + r.id} />
                <p id={'vendor-hint-' + r.id} aria-live="polite" className={cn('text-small', warning ? 'text-destructive' : 'text-ink-muted')}>
                  {warning || 'Leave out links, logins and payment details.'}
                </p>
              </div>
              <DialogFooter className="max-sm:[&>button]:min-h-10!">
                <Button type="button" variant="outline" disabled={saving} onClick={() => setDraft(null)}>Cancel</Button>
                <Button type="submit" disabled={saving || !!issue}>{saving ? 'Saving…' : 'Save vendor'}</Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}

function RequestRow({ r, vendors, canEdit, selected, onToggle }: { r: Request; vendors: string[]; canEdit: boolean; selected: boolean; onToggle: (v: boolean) => void }) {
  const act = useAct();
  const { user } = useAuth();
  const flagged = r.status === 'flagged';
  const vendor = r.vendor?.trim() || '';
  const reviewModel = r.modelReviewRequired ?? (!!r.projectItemId && !r.isSundry && !r.partNumber?.trim());
  const source = (SOURCE_LABELS[r.source] ?? r.source) + (r.requestedByName && r.source !== 'shortage' ? ' by ' + r.requestedByName : '');
  return (
    <li className="flex flex-wrap items-start gap-x-3 gap-y-1.5 px-4 py-2.5 text-sm" data-testid={`row-request-${r.id}`}>
      {canEdit && !flagged && <Checkbox className="mt-0.5" checked={selected} disabled={!!r.purchaseHold}
        aria-describedby={'request-item-' + r.id + (r.purchaseHold ? ' request-hold-' + r.id : '')} onCheckedChange={v => onToggle(v === true)}
        aria-label={`Order ${r.itemName}`} data-testid={`check-request-${r.id}`} />}
      <div className="min-w-0 flex-1 basis-56">
        <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
          <div className="min-w-0 font-medium [overflow-wrap:anywhere]">{r.quantity} × {r.itemName}</div>
          {!r.priceHidden && r.unitCostCents != null && <span className="text-[13px] tabular-nums text-muted-foreground" data-testid={`price-${r.id}`}>{money(r.unitCostCents)} each</span>}
        </div>
        <div className="text-small text-ink-muted [overflow-wrap:anywhere]" id={'request-item-' + r.id}>
          {[r.brand?.trim(), r.partNumber?.trim(), source, !r.purchaseHold && r.neededBy && 'Order by ' + day(r.neededBy)].filter(Boolean).join(' · ')}
        </div>
        {r.purchaseHold && (
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
            <p className="text-small text-warn [overflow-wrap:anywhere]" id={'request-hold-' + r.id}>
              <span className="block font-semibold">On hold{r.productCheckDueOn && ' · Check due ' + day(r.productCheckDueOn)}</span>
              {r.purchaseHold === productCheckHold ? 'Verify the approved model, fit or finish.' : r.purchaseHold}
            </p>
            {r.projectId && r.projectItemId && <StagingLink projectId={r.projectId} itemId={r.projectItemId} />}
          </div>
        )}
        {reviewModel && (r.projectId && user?.access.projects && user.access.projects !== 'none' ? (
          <Link className="inline-flex min-h-8 max-w-full items-center gap-1 text-small font-medium text-brand hover:underline"
            href={'/jobs/projects/' + encodeURIComponent(r.projectId)}
            aria-label={`Verify Model / Part # / SKU for ${r.itemName} in Projects`}>
            Verify Model / Part # / SKU in Projects <ChevronRight className="size-4 shrink-0" />
          </Link>
        ) : <p className="mt-1 text-small text-warn">Ask the project manager to verify Model / Part # / SKU.</p>)}
        {!r.purchaseHold && (r.freeStock ?? 0) > 0 && <div className="mt-1 text-small text-warn">{r.freeStock} free in stock. {r.source === 'shortage' ? 'Reserve in Inventory.' : 'Check inventory first.'}</div>}
        {(r.issueRef || !!r.ancillaryCents) && <div className="mt-1 text-xs text-muted-foreground [overflow-wrap:anywhere]">
          {[r.issueRef && 'Issue ' + r.issueRef,
            r.ancillaryCents ? money(r.ancillaryCents) + ' tax and shipping' : null].filter(Boolean).join(' · ')}
        </div>}
        {r.routeNote && <div className="mt-1 text-xs text-muted-foreground">{r.routeNote}</div>}
        {r.note && <div className="mt-1 text-xs text-muted-foreground">{r.note}</div>}
      </div>
      <div className={`flex flex-wrap items-center gap-2 max-sm:w-full ${canEdit && !flagged ? 'sm:pl-7' : ''}`}>
        {canEdit ? <VendorPicker r={r} vendors={vendors} /> : <span className={cn('min-w-0 text-sm [overflow-wrap:anywhere]', !vendor && 'text-warn')}>{vendor || 'Vendor needed'}</span>}
        {canEdit && !flagged && <CostReview request={r} />}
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

function StockGroup({ lines, check, projectId }: { lines: JobBlock['fromInventory']; check?: boolean; projectId?: string }) {
  if (!lines.length) return null;
  return (
    <div className="space-y-1.5 border-t border-line px-4 py-2.5" data-testid={check ? 'stock-checks' : 'stock-pulls'}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-sm font-semibold">
          {check ? <AlertTriangle className="size-4 text-warn" /> : <PackageCheck className="size-4 text-ink-muted" />}
          {check ? 'Check stock' : 'From inventory'}
        </h3>
        {projectId && <StagingLink projectId={projectId} />}
      </div>
      <ul className="space-y-1 text-sm">
        {lines.map((f, i) => (
          <li key={i} className="flex flex-wrap items-baseline justify-between gap-x-2">
            <span className="min-w-0 [overflow-wrap:anywhere]">{f.quantity} × {f.itemName}</span>
            <span className={cn('text-small tabular-nums', check ? 'font-medium text-warn' : 'text-ink-muted')}>
              {f.freeStock} free{check && ` · ${f.quantity - f.freeStock} short`}
            </span>
          </li>
        ))}
      </ul>
      {check && <p className="text-small text-ink-muted">Verify the model and shelf count before reserving.</p>}
    </div>
  );
}

function useRequestSelection(requests: Request[]) {
  const open = useMemo(() => requests.filter(r => r.status === 'open'), [requests]);
  // Recheck saved selections on every refresh, including while an early review is open.
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const chosen = open.filter(r => !r.purchaseHold && (!picked || picked.has(r.id)));
  const selected = new Set(chosen.map(r => r.id));
  function toggle(id: string, checked: boolean) {
    setPicked(current => {
      const next = new Set(current ?? selected);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }
  return { open, selected, chosen, toggle };
}

function JobCard({ job }: { job: JobBlock }) {
  const { data: meta } = useMeta();
  const act = useAct();
  const prepare = usePrepare();
  const { open, selected, chosen, toggle } = useRequestSelection(job.requests);
  const flagged = job.requests.filter((r) => r.status === 'flagged');
  const checks = job.fromInventory.filter(f => f.quantity > f.freeStock);
  const pulls = job.fromInventory.filter(f => f.quantity > 0 && f.quantity <= f.freeStock);
  const blocked = job.blocked.length > 0;
  const customerReview = job.gates.some(g => g.customerReviewRequired);
  const canEdit = !!meta?.canEdit;
  return (
    <section className="min-w-0 overflow-hidden rounded-xl bg-surface ring-1 ring-line/70" data-testid={`card-job-${job.projectId}`}>
      <div className="space-y-2 px-4 py-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <h2 className="text-[15px] font-semibold leading-5">{job.jobName}{job.name !== job.jobName && ` · ${job.name}`}</h2>
            <p className="mt-0.5 text-[13px] text-muted-foreground">Install {day(job.installDate)}{job.timing.orderBy ? ` · order by ${day(job.timing.orderBy)}` : ''}</p>
          </div>
          <Chip tone={TIMING_TONE[job.timing.state] ?? 'muted'} testId={`timing-${job.projectId}`}>
            {job.timing.state === 'late' || job.timing.state === 'courier' ? <AlertTriangle className="size-3" /> : null}{job.timing.label}
          </Chip>
        </div>
        <GateChips job={job} />
        {canEdit && (
          <div className="flex flex-wrap items-center gap-1.5 empty:hidden">
            {!checks.length && !job.requests.some(r => r.purchaseHold && r.projectItemId) && <StagingLink projectId={job.projectId} />}
            {meta?.canApprove && !customerReview && !job.depositRecorded && !job.gates.some(g => g.key === 'deposit' && g.managed) && (
              <Button size="sm" variant="outline" data-testid={`button-deposit-${job.projectId}`}
                onClick={() => act(() => post(`/api/purchasing/jobs/${job.projectId}/flags`, { depositCleared: !job.depositCleared, expectedCoreProjectId: job.coreProjectId, expectedCustomerId: job.customerId }), job.depositCleared ? 'Deposit marked not cleared' : 'Deposit marked cleared')}>
                {job.depositCleared ? 'Deposit not cleared after all' : 'Mark deposit cleared'}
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
                onToggle={v => toggle(r.id, v)} />
            ))}
          </ul>
        )}
        <StockGroup lines={checks} check projectId={job.projectId} />
        <StockGroup lines={pulls} />
        {canEdit && open.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line bg-surface-sunk/40 px-4 py-2.5">
            <p className="text-xs text-muted-foreground">
              {blocked ? job.blocked.join(' · ') : `${chosen.length} of ${open.length} selected. One order per vendor, shipping to ${job.timing.courier ? 'the site by courier' : 'NextFab'}.`}
            </p>
            {!customerReview && job.accepted && !job.depositCleared && meta?.purchaseOwner === 'owner' && <EarlyReview requests={chosen} />}
            {!customerReview && job.accepted && !job.depositCleared && meta?.purchaseOwner === 'unavailable' && (
              <p className="text-xs text-muted-foreground">{ownerSetupMessage}</p>
            )}
            <Button size="default" disabled={!chosen.length || blocked} onClick={() => prepare(chosen.map((r) => r.id))} data-testid={`button-prepare-${job.projectId}`}>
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
  const { open, selected, chosen, toggle } = useRequestSelection(requests);
  return (
    <Section title="Not for a job (Business Expenses)" testId="card-business-expenses">
      <ul className="divide-y divide-line">
        {requests.map(r => (
          <RequestRow key={r.id} r={r} vendors={meta?.vendors ?? []} canEdit={!!meta?.canEdit}
            selected={r.status === 'open' && selected.has(r.id)} onToggle={v => toggle(r.id, v)} />
        ))}
      </ul>
      {meta?.canEdit && open.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line bg-surface-sunk/40 px-4 py-2.5">
          <p role="status" className="text-small text-ink-muted">{chosen.length} of {open.length} selected</p>
          <Button size="default" disabled={!chosen.length} onClick={() => prepare(chosen.map(r => r.id))} data-testid="button-prepare-business">
            <ShoppingCart /> Prepare {chosen.length === 1 ? 'order' : 'orders'}
          </Button>
        </div>
      )}
    </Section>
  );
}

function AddRequestDialog({ initialJob, onClose }: { initialJob?: string; onClose: () => void }) {
  const { data: meta } = useMeta();
  const { data: jobs } = useQuery<Array<{ projectId: string; name: string; jobName: string; customerName: string | null }>>({ queryKey: ['/api/purchasing/jobs'] });
  const act = useAct();
  const [form, setForm] = useState({ projectId: initialJob ?? '', itemName: '', partNumber: '', quantity: '1', unitCost: '', vendor: '', note: '' });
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
