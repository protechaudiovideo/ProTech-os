import { useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { LockKeyhole } from 'lucide-react';
import { DIRECT_COSTS, profitComparison, type ProfitInputs, type ProfitView } from '@shared/job-profit';
import { Figure } from '@/components/ds/list';
import { StatusBadge } from '@/components/ds/status-badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { FieldStack } from '@/components/ui/field-stack';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/hooks/use-toast';
import { ApiError, put } from '@/lib/api';
import { errorText, longDay, usd } from '../money/common';

type Props = { jobId: string; close: () => void };
const path = (jobId: string) => '/api/money/jobs/' + jobId + '/profitability';
const amount = (value: number | null) => value == null ? 'Unknown' : usd(value);
const signed = (value: number) => (value > 0 ? '+' : '') + usd(value);
const hours = (value: number | null) => value == null ? 'Unknown' : value + ' h';

export function JobProfitReview({ jobId, close }: Props) {
  // Do not request private data just because someone opened a job on site.
  // Only this explicit action mounts the query. Drop its data when it closes.
  const query = useQuery<ProfitView>({
    queryKey: [path(jobId)], staleTime: 0, gcTime: 0, retry: false, refetchOnWindowFocus: false,
  });
  const [saving, setSaving] = useState(false);
  return <Dialog open onOpenChange={open => { if (!open && !saving) close(); }}>
    <DialogContent data-testid="profit-review" data-glass-off="" className="max-w-2xl">
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2"><LockKeyhole className="size-4" />Private job review</DialogTitle>
        <DialogDescription>Owner only. Changes here stay separate from client documents, payroll and billing.</DialogDescription>
      </DialogHeader>
      {query.isError ? <p role="alert">{errorText(query.error)}</p>
        : !query.data ? <p>Checking the job records…</p>
        : <ReviewForm key={query.data.revision} view={query.data} close={close} saving={saving} setSaving={setSaving} />}
    </DialogContent>
  </Dialog>;
}

function Fact({ title, children }: { title: string; children: ReactNode }) {
  return <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-1 py-1">
    <dt className="text-small text-ink-muted">{title}</dt>
    <dd className="min-w-0"><Figure className="text-sm">{children}</Figure></dd>
  </div>;
}

function Comparison({ view, inputs }: { view: ProfitView; inputs: ProfitInputs }) {
  const { estimate, labor, materials, billing } = view.evidence;
  const comparison = profitComparison(view.evidence, inputs);
  const hoursDiff = comparison.hoursDelta;
  return <>
    <section className="grid gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-heading font-semibold">Gross profit</h3>
        <StatusBadge tone={view.final ? 'ok' : 'warn'}>{view.final ? 'Reconciled' : view.stale ? 'Records changed' : 'Provisional'}</StatusBadge>
      </div>
      <dl className="divide-y divide-line">
        <Fact title="Estimated">{amount(comparison.estimatedProfitCents)}{comparison.estimatedMargin != null && ' · ' + comparison.estimatedMargin + '%'}</Fact>
        <Fact title="Recorded sales before tax">{amount(comparison.netCents)}</Fact>
        <Fact title="Actual direct costs">{amount(comparison.costCents)}</Fact>
        <Fact title="Actual gross profit">{amount(comparison.actualProfitCents)}{comparison.actualMargin != null && ' · ' + comparison.actualMargin + '%'}</Fact>
        <Fact title="Change in gross profit">{comparison.deltaCents == null ? 'Unknown' : signed(comparison.deltaCents)}</Fact>
      </dl>
      {view.stale && <p className="text-small text-warn">Job records changed after the last review. Recheck the saved figures.</p>}
      {comparison.drivers.length > 0 && <div className="rounded-lg bg-surface-sunk px-3 py-2">
        <h4 className="font-medium">Why profit changed</h4>
        <dl>{comparison.drivers.map(row => <Fact key={row.label} title={row.label}>{signed(row.impactCents)}</Fact>)}</dl>
        {view.final && inputs.finding && <p className="mt-1">{inputs.finding}</p>}
        {!view.final && <p className="text-small text-ink-muted">Additional costs are shown separately from equipment and labor. Unknown amounts are excluded.</p>}
      </div>}
      {view.final && !comparison.drivers.length && inputs.finding && <p>{inputs.finding}</p>}
      {view.final && inputs.lesson && <p>For the next estimate · {inputs.lesson}</p>}
      {hoursDiff != null && hoursDiff !== 0 && <p>{Math.abs(hoursDiff)} {Math.abs(hoursDiff) === 1 ? 'hour' : 'hours'} {hoursDiff > 0 ? 'over' : 'under'} the labor estimate.</p>}
      {!!billing.unbilledChangesCents && <p className="text-warn">{usd(billing.unbilledChangesCents)} in signed changes still need invoice matching.</p>}
    </section>
    <details className="border-y border-line py-1">
      <summary className="min-h-11 cursor-pointer py-3 font-semibold text-brand">Review the estimate and job records</summary>
      <div className="grid gap-4 pb-3 sm:grid-cols-2">
        <div className="space-y-2">
          <h4 className="font-semibold">{estimate.source || 'No accepted estimate linked'}</h4>
          <dl>
            <Fact title="Base with tax">{amount(estimate.baseCents)}</Fact>
            <Fact title="Net sales">{amount(comparison.estimate.netCents)}</Fact>
            <Fact title="Equipment and allowances">{amount(comparison.estimate.equipmentCents)}</Fact>
            <Fact title="Labor">{amount(comparison.estimate.laborCents)}</Fact>
            <Fact title="Budgeted hours">{hours(estimate.hours ?? labor.budgetHours)}</Fact>
            <Fact title="Project hours excluding service calls">{hours(labor.hours)}</Fact>
            <Fact title="Days with recorded hours">{labor.clockDays}</Fact>
            <Fact title="Open time entries">{labor.openEntries}</Fact>
          </dl>
          <h4 className="font-semibold">Materials and returns</h4>
          <dl>
            <Fact title="Installation unconfirmed">{materials.unconfirmed ?? 'No list'}</Fact>
            <Fact title="Received orders">{materials.receivedOrders}</Fact>
            <Fact title="Reported line costs">{amount(materials.placedCostsCents)}</Fact>
            <Fact title="Unknown line costs">{materials.unknownCosts}</Fact>
            <Fact title="Open orders">{materials.openOrders}</Fact>
            <Fact title="Returns">{materials.returns}</Fact>
            <Fact title="Open returns">{materials.openReturns}</Fact>
            <Fact title="Checked credits">{amount(materials.receivedCreditsCents)}</Fact>
            <Fact title="Credits to verify">{materials.missingCredits}</Fact>
            <Fact title="Warehouse credits pending">{materials.openWarehouseCredits}</Fact>
            <Fact title="Open return requests">{materials.openReturnRequests}</Fact>
            <Fact title="Replacement checks due">{materials.pendingReplacements}</Fact>
            <Fact title="Service credits to verify">{materials.serviceCreditsToReview}</Fact>
          </dl>
          <p className="text-small text-ink-muted">The same unit can appear in several return lists. Count each confirmed refund once.</p>
        </div>
        <div className="space-y-2">
          <h4 className="font-semibold">Contract and receipts</h4>
          <dl>
            <Fact title="Signed additions">{amount(billing.signedChangesCents)}</Fact>
            <Fact title="Signed credits">{amount(billing.signedCreditsCents)}</Fact>
            <Fact title="Authorized with tax">{amount(billing.authorizedCents)}</Fact>
            <Fact title="Invoiced">{amount(billing.invoicedCents)}</Fact>
            <Fact title="Collected">{amount(billing.collectedCents)}</Fact>
            <Fact title="Direct receipts without invoice">{amount(billing.directCents)}</Fact>
            <Fact title="Open receivables">{amount(billing.receivableCents)}</Fact>
            <Fact title="Pending transfers">{amount(billing.pendingCents)}</Fact>
            <Fact title="Still unbilled">{amount(billing.unbilledCents)}</Fact>
            <Fact title="Excess billing">{amount(billing.excessCents)}</Fact>
            <Fact title="Changes awaiting invoice">{amount(billing.unbilledChangesCents)}</Fact>
            <Fact title="Unsigned changes">{billing.unsigned}</Fact>
            <Fact title="Lines without prices">{billing.unpriced}</Fact>
            <Fact title="Courtesy changes">{billing.courtesy}</Fact>
          </dl>
          <p className="text-small text-ink-muted">Open receivables stay on their invoices. Direct receipts reduce unbilled work once. Compare any signed changes to the same invoices before acting.</p>
        </div>
      </div>
    </details>
  </>;
}

type NumericInput = Exclude<keyof ProfitInputs, 'source' | 'finding' | 'lesson'>;
type Fields = Record<keyof ProfitInputs, string>;
function initialFields(inputs: ProfitInputs): Fields {
  return Object.fromEntries(Object.entries(inputs).map(([key, value]) => [key, value == null ? ''
    : typeof value === 'string' ? value : key === 'repeatVisits' ? String(value) : (value / 100).toFixed(2)])) as Fields;
}
function parsedFields(fields: Fields) {
  return Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, ['source','finding','lesson'].includes(key) ? value
    : !value.trim() || !/^\d+(\.\d{1,2})?$/.test(value) ? null
    : key === 'repeatVisits' ? Number(value) : Math.round(Number(value) * 100)])) as ProfitInputs;
}

function ReviewForm({ view, close, saving, setSaving }: {
  view: ProfitView; close: () => void; saving: boolean; setSaving: (value: boolean) => void;
}) {
  const [fields, setFields] = useState(() => initialFields(view.inputs));
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(false);
  const [finalize, setFinalize] = useState(false);
  const [editing, setEditing] = useState(!view.final);
  const { toast } = useToast();
  const qc = useQueryClient();
  const url = path(view.jobId);
  const inputs = parsedFields(fields);
  const gaps = profitComparison(view.evidence, inputs).gaps;
  const { estimate, materials } = view.evidence;
  const update = (key: keyof ProfitInputs, value: string) => {
    setFields(previous => ({ ...previous, [key]: value }));
    setFinalize(false);
  };
  const amountInput = (key: NumericInput, title: string, reference?: string) => (
    <FieldStack key={key}>
      <Label htmlFor={key}>{title}</Label>
      <Input id={key} inputMode={key === 'repeatVisits' ? 'numeric' : 'decimal'} autoComplete="off" maxLength={12}
        pattern={key === 'repeatVisits' ? '[0-9]+' : '[0-9]+([.][0-9]{1,2})?'} placeholder="Unknown"
        value={fields[key]} onChange={e => update(key, e.target.value)} />
      {reference && <p className="text-small text-ink-muted">{reference}</p>}
    </FieldStack>
  );
  const submit = async () => {
    if (saving || !editing || refresh) return;
    setSaving(true);
    setError('');
    try {
      const saved = await put<ProfitView>(url, {
        revision: view.revision, sourceRevision: view.sourceRevision, inputs, finalize: finalize && !gaps.length,
      });
      toast({ title: saved.final ? 'Review reconciled' : 'Private draft saved' });
      close();
    } catch (err) {
      setError(errorText(err));
      setRefresh(err instanceof ApiError && err.code === 'stale_review');
    } finally { setSaving(false); }
  };
  return <form className="grid min-w-0 gap-4 text-sm [overflow-wrap:anywhere]" autoComplete="off" onSubmit={e => { e.preventDefault(); void submit(); }}>
    <Comparison view={editing ? { ...view, final: false } : view} inputs={inputs} />
    {!editing ? <>
      <details>
        <summary className="min-h-11 cursor-pointer py-3 font-semibold text-brand">Verified costs and sources</summary>
        <p className="text-ink-muted">Reconciled {longDay(view.lastReviewedAt)} · {inputs.source}</p>
        <dl>
          {DIRECT_COSTS.map(([key, label]) => <Fact key={key} title={label}>{amount(inputs[key])}</Fact>)}
          <Fact title="Sales tax">{amount(inputs.salesTaxCents)}</Fact>
          <Fact title="Extra visits">{inputs.repeatVisits}</Fact>
        </dl>
      </details>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={close}>Close</Button>
        <Button type="button" onClick={() => setEditing(true)}>Review again</Button>
      </DialogFooter>
    </> : <>
      {(estimate.netCents == null || estimate.equipmentCents == null || estimate.laborCents == null) && <section className="grid gap-3">
        <h3 className="font-semibold">Missing estimate figures</h3>
        <p className="text-small text-ink-muted">Use the original signed estimate. These entries stay in this review.</p>
        <div className="grid gap-3 sm:grid-cols-2">
          {estimate.netCents == null && amountInput('estimateNetCents', 'Estimated sales before tax')}
          {estimate.equipmentCents == null && amountInput('estimateEquipmentCents', 'Estimated equipment cost')}
          {estimate.laborCents == null && amountInput('estimateLaborCents', 'Estimated labor cost')}
        </div>
      </section>}
      <section className="grid gap-3">
        <h3 className="font-semibold">Verified actuals</h3>
        <p className="text-small text-ink-muted">Enter dollars. Use 0 for a verified zero and leave unknowns blank. Record equipment before vendor credits. Exclude separate service calls. Keep labor and materials already counted out of extra trip costs.</p>
        <div className="grid gap-3 sm:grid-cols-2">
          {DIRECT_COSTS.map(([key, label]) => amountInput(key, label, key === 'equipmentCents' && materials.placedCostsCents != null
            ? 'Received order lines · ' + usd(materials.placedCostsCents)
            : key === 'vendorCreditsCents' && materials.receivedCreditsCents != null ? 'Checked returns · ' + usd(materials.receivedCreditsCents) : undefined))}
          {amountInput('salesTaxCents', 'Sales tax in recorded sales', estimate.taxCents != null ? 'Original tax · ' + usd(estimate.taxCents) : undefined)}
          {amountInput('repeatVisits', 'Number of extra visits')}
        </div>
      </section>
      {([['source','Records checked'], ['finding','Why did profit change?'], ['lesson','What to allow for in future estimates']] as const).map(([key, label]) =>
        <FieldStack key={key}>
          <Label htmlFor={'profit-' + key}>{label}</Label>
          <Textarea id={'profit-' + key} maxLength={1200} rows={2} value={fields[key]} onChange={e => update(key, e.target.value)} />
        </FieldStack>)}
      {!!view.lessons.length && <details>
        <summary className="min-h-11 cursor-pointer py-3 text-brand">Lessons from previous reviews</summary>
        {view.lessons.map((note, index) => <p className="py-1" key={index}>{longDay(note.reviewedAt)} · {note.lesson}</p>)}
      </details>}
      {gaps.length > 0 ? <details className="rounded-lg bg-warn-soft px-3">
        <summary className="min-h-11 cursor-pointer py-3 text-warn">{gaps.length} {gaps.length === 1 ? 'check' : 'checks'} left before reconciliation</summary>
        <ul className="list-disc space-y-1 pb-3 pl-5">{gaps.map(g => <li key={g}>{g}</li>)}</ul>
      </details> : <div className="flex items-start gap-2">
        <Checkbox id="profit-confirm" checked={finalize} onCheckedChange={checked => setFinalize(checked === true)} />
        <Label htmlFor="profit-confirm" className="cursor-pointer leading-5">I verified the signed base, settled receipts, taxes and all direct costs. Mark this review reconciled.</Label>
      </div>}
      {error && <p className="text-danger" role="alert">{error}</p>}
      {refresh && <p className="text-small text-ink-muted">Refreshing loads the latest saved review. Copy any changes you need to keep first.</p>}
      {refresh && <Button type="button" variant="outline" onClick={async () => {
        await qc.invalidateQueries({ queryKey: [url] });
        setRefresh(false); setFinalize(false); setError('Records refreshed. Review the new figures against your entries.');
      }}>Refresh job records</Button>}
      <DialogFooter>
        <Button type="button" variant="outline" disabled={saving} onClick={close}>Cancel</Button>
        <Button type="submit" disabled={saving || refresh}>{saving ? 'Saving…' : finalize ? 'Reconcile review' : 'Save private draft'}</Button>
      </DialogFooter>
    </>}
  </form>;
}
