import { Table } from '@/components/ui/table';
import { Checkbox } from '@/components/ui/checkbox';
import { CHANGE_ORDER_TECH_CAP, CHANGE_ORDER_TECH_RATE_CENTS, changeOrderHourlyCents, changeOrderTechnicians } from '@shared/field-change';
import { catalogLabor, stockEdit } from '@shared/proposals/crew-plan';
import { useQuery } from '@tanstack/react-query';
import { Plus, Search, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { calculateQuote, validateQuoteContent } from '@shared/proposals/calc';
import { centsToInput, formatCents, parseUsdToCents } from '@shared/proposals/money';
import type { CatalogPageResult } from './types';
import { productLinePrice, canAddProduct } from '../../lib/quoteView';
import type { ChangeOrder, Product, Project, QuoteLine } from '@shared/proposals/schemas';
import { PricingBadge } from '../../components/StatusBadges';
import { Banner, Button, ConfirmDialog, Dialog, Field, Input, IssueList, ProductThumb, Select, Textarea, useToast } from '../../components/ui';
import { apiFetch, errorMessage } from '../../lib/api';
import { useCommand, useWs } from '../../lib/workspace';

let lineSeq = 0;
const newLineId = () => `col-${Date.now().toString(36)}-${(lineSeq++).toString(36)}`;

const technicianCounts = Array.from({ length: changeOrderTechnicians.maxValue! }, (_, i) => i + 1);
function staffingLabel(count: number, rate: number) {
  return `${count} ${count === 1 ? 'tech' : 'techs'} · ${formatCents(rate, { whole: true })}/hr`;
}

export function NewChangeOrderDialog({ open, onOpenChange, project, onCreated }: { open: boolean; onOpenChange: (o: boolean) => void; project: Project; onCreated: (id: string) => void }) {
  const { run, pending } = useCommand();
  const [title, setTitle] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<unknown>(null);
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="New change order"
      description={`Starts from the current contract scope of ${project.number} (${formatCents(project.contractCents)}).`}
      footer={
        <>
          <Button onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button
            variant="primary"
            pending={pending}
            disabled={!title.trim()}
            onClick={async () => {
              setError(null);
              try {
                const res = await run({ type: 'changeOrder.create', projectId: project.id, title, reason });
                setTitle('');
                setReason('');
                onOpenChange(false);
                if (res.selectedId) onCreated(res.selectedId);
              } catch (e) {
                setError(e);
              }
            }}
          >
            Create draft
          </Button>
        </>
      }
    >
      <div className="stack">
        {!!error && <Banner kind="danger">{errorMessage(error)}</Banner>}
        <Field label="Title">{(p) => <Input {...p} value={title} maxLength={180} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Add patio speakers" />}</Field>
        <Field label="Reason">{(p) => <Textarea {...p} rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />}</Field>
      </div>
    </Dialog>
  );
}

export function ChangeOrderEditor({ co, project, onClose }: { co: ChangeOrder; project: Project; onClose: () => void }) {
  const ws = useWs();
  const toast = useToast();
  const { run, pending } = useCommand();
  const [title, setTitle] = useState(co.title);
  const [reason, setReason] = useState(co.reason);
  const [lines, setLines] = useState<QuoteLine[]>(() => structuredClone(co.proposed.lines));
  const [baseRevision, setBaseRevision] = useState(ws.revision);
  const [error, setError] = useState<unknown>(null);
  const [confirmApply, setConfirmApply] = useState(false);
  const [picker, setPicker] = useState(false);
  const editable = co.status === 'open' && !co.appliedAt;
  const stale = !co.appliedAt && co.baseRevision !== project.changeOrderRevision;
  const draft = useMemo(() => ({ ...co.proposed, lines }), [co.proposed, lines]);
  const { issues, totals } = useMemo(() => validateQuoteContent(draft), [draft]);
  const proposedTotal = totals?.totalCents ?? calculateQuote(co.proposed).totalCents;
  const delta = proposedTotal - co.baseContractCents;
  const dirty = title !== co.title || reason !== co.reason || JSON.stringify(lines) !== JSON.stringify(co.proposed.lines);
  // Existing drafts may contain historical labor with no recorded headcount.
  const savedIds = useMemo(() => new Set(co.proposed.lines.map(l => l.id)), [co.proposed.lines]);
  const baseIds = useMemo(() => new Set(co.baseLines.map(l => l.id)), [co.baseLines]);
  const needsCount = (l: QuoteLine) => !savedIds.has(l.id) && (l.kind === 'labor' || l.laborHours > 0) && l.changeOrderTechnicians == null;
  const unpriced = lines.some(needsCount);
  const blocked = pending || stale || unpriced || issues.length > 0 || !title.trim();

  const update = (id: string, patch: Partial<QuoteLine>) => setLines((ls) => ls.map((l) => (l.id === id ? stockEdit({ ...l, ...patch }, l) : l)));

  const save = async () => {
    setError(null);
    try {
      const res = await run({ type: 'changeOrder.save', changeOrderId: co.id, title, reason, patch: { lines } }, { revision: baseRevision });
      setBaseRevision(res.revision);
      // Keep server-normalized prices and fields without discarding a newer local edit.
      const saved = res.workspace.changeOrders.find(order => order.id === co.id);
      if (saved) setLines(current => current === lines ? saved.proposed.lines : current);
      toast.show({ kind: 'success', message: `${co.number} saved` });
      return true;
    } catch (e) {
      setError(e);
      return false;
    }
  };
  const transition = async (to: 'open' | 'presented' | 'accepted' | 'declined') => {
    setError(null);
    try {
      if (dirty && editable && !(await save())) return;
      const res = await run({ type: 'changeOrder.transition', changeOrderId: co.id, to });
      setBaseRevision(res.revision);
      toast.show({ kind: 'success', message: `${co.number} marked ${to}` });
    } catch (e) {
      setError(e);
    }
  };

  return (
    <Dialog
      open
      wide
      onOpenChange={(o) => {
        if (!o && dirty && editable && !window.confirm('Discard unsaved change-order edits?')) return;
        if (!o) onClose();
      }}
      title={`${co.number} · ${co.title}`}
      description={`Status: ${co.appliedAt ? 'Applied' : co.status}. Owner-recorded; not a customer signature.`}
      footer={
        <>
          {ws.canRelease && editable && (
            <Button onClick={() => transition('presented')} disabled={blocked}>
              Mark presented
            </Button>
          )}
          {ws.canRelease && co.status === 'presented' && !co.appliedAt && (
            <>
              <Button onClick={() => transition('open')} disabled={pending || stale}>
                Reopen
              </Button>
              <Button variant="danger" onClick={() => transition('declined')} disabled={pending || stale}>
                Mark declined
              </Button>
              <Button variant="primary" onClick={() => transition('accepted')} disabled={pending || stale}>
                Record accepted
              </Button>
            </>
          )}
          {ws.canRelease && co.status === 'declined' && (
            <Button onClick={() => transition('open')} disabled={pending || stale}>
              Reopen
            </Button>
          )}
          {ws.canRelease && co.status === 'accepted' && !co.appliedAt && (
            <Button variant="primary" onClick={() => setConfirmApply(true)} disabled={pending || stale}>
              Apply to project
            </Button>
          )}
          <span className="grow" />
          {editable && (
            <Button variant="primary" pending={pending} disabled={!dirty || blocked} onClick={save}>
              Save draft
            </Button>
          )}
        </>
      }
    >
      <div className="stack">
        {stale && (
          <Banner kind="warn" title="Drafted against an earlier contract scope">
            Another change order was applied after this one was drafted. Create a new change order from the current scope.
          </Banner>
        )}
        {co.appliedAt && <Banner kind="success">Applied {new Date(co.appliedAt).toLocaleString()}. The project contract and BOM now reflect this scope.</Banner>}
        {!!error && (
          <Banner kind="danger">
            {errorMessage(error)}
            <IssueList error={error} />
          </Banner>
        )}
        <div className="grid-3 co-totals">
          <div className="card stat">
            <span className="stat-label">Contract when drafted</span>
            <span className="stat-value">{formatCents(co.baseContractCents)}</span>
          </div>
          <div className="card stat">
            <span className="stat-label">Proposed contract</span>
            <span className="stat-value">{unpriced ? '—' : formatCents(proposedTotal)}</span>
          </div>
          <div className="card stat">
            <span className="stat-label">Change</span>
            <span className="stat-value" style={{ color: delta >= 0 ? 'var(--fl-ink)' : 'var(--fl-success)' }}>
              {unpriced ? '—' : (delta >= 0 ? '+' : '−') + formatCents(Math.abs(delta))}
            </span>
          </div>
        </div>
        <div className="grid-2">
          <Field label="Title">{(p) => <Input {...p} value={title} disabled={!editable} maxLength={180} onChange={(e) => setTitle(e.target.value)} />}</Field>
          <Field label="Reason">{(p) => <Input {...p} value={reason} disabled={!editable} onChange={(e) => setReason(e.target.value)} />}</Field>
        </div>
        <div className="table-wrap">
          <Table layout="directory" phoneCards="line-items" className="co-lines">
            <thead>
              <tr>
                <th>Line</th>
                <th>Room</th>
                <th className="r">Qty</th>
                <th className="r">Unit price</th>
                <th className="r">Included</th>
                <th>
                  <span className="sr-only">Remove</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {lines.map((l) => (
                <CoLineRow key={l.id} line={l} editable={editable} needsCount={needsCount(l)} inContract={baseIds.has(l.id)}
                  onChange={(p) => update(l.id, p)} onRemove={() => setLines((ls) => ls.filter((x) => x.id !== l.id))} />
              ))}
            </tbody>
          </Table>
        </div>
        {(unpriced || lines.some(l => (l.changeOrderTechnicians ?? 0) > CHANGE_ORDER_TECH_CAP)) && (
          <div className="small muted">
            {unpriced && 'Select the actual crew size. '}
            {formatCents(CHANGE_ORDER_TECH_RATE_CENTS, { whole: true })}/hr per technician · {CHANGE_ORDER_TECH_CAP} billed at most
          </div>
        )}
        {issues.length > 0 && (
          <Banner kind="warn" title="Fix before saving">
            <ul style={{ margin: 0, paddingLeft: 18 }}>
              {issues.slice(0, 5).map((i, n) => (
                <li key={n}>{i.message}</li>
              ))}
            </ul>
          </Banner>
        )}
        {editable && (
          <div className="row">
            <Button size="s" icon={<Search aria-hidden />} onClick={() => setPicker((v) => !v)}>
              {picker ? 'Hide catalog' : 'Add from catalog'}
            </Button>
            <Button
              size="s"
              icon={<Plus aria-hidden />}
              onClick={() =>
                setLines((ls) => [
                  ...ls,
                  { id: newLineId(), productId: null, name: 'Additional crew labor', sku: '', quantity: 1, costCents: co.proposed.laborCostCents, priceCents: 0, laborHours: 0, location: '', system: '', phase: '', category: '', taxable: true, kind: 'labor', description: '', optional: false, selected: true, optionGroup: '', laborType: '', laborRateCents: null, laborCostCents: null, imageUrl: '', manufacturer: '', model: '', ruleKey: '', msrpCents: null },
                ])
              }
            >
              Add labor hours
            </Button>
          </div>
        )}
        {editable && picker && (
          <CatalogQuickAdd
            onAdd={(p, location) =>
              setLines((ls) => [
                ...ls,
                {
                  id: newLineId(),
                  productId: p.id,
                  name: p.name,
                  sku: p.sku,
                  quantity: 1,
                  costCents: p.costCents,
                  priceCents: productLinePrice(p) ?? p.priceCents,
                  ...catalogLabor(p, p.laborHours),
                  location,
                  system: p.category,
                  phase: '',
                  category: p.category,
                  taxable: p.taxable,
                  kind: 'equipment',
                  description: p.description,
                  optional: false,
                  selected: true,
                  optionGroup: '',
                  laborType: '',
                  laborRateCents: null,
                  laborCostCents: null,
                  imageUrl: p.imageUrl,
                  manufacturer: p.manufacturer,
                  model: p.model,
                  ruleKey: '',
                  msrpCents: null,
                },
              ])
            }
          />
        )}
      </div>
      <ConfirmDialog
        open={confirmApply}
        onOpenChange={setConfirmApply}
        title={`Apply ${co.number}?`}
        confirmLabel="Apply change order"
        body={
          <div className="stack small">
            <p>
              The project contract becomes <strong>{formatCents(proposedTotal)}</strong> ({delta >= 0 ? '+' : '−'}
              {formatCents(Math.abs(delta))}) and its equipment list is replaced by this scope.
            </p>
            <p className="muted">The original accepted proposal, base contract and milestone payment amounts stay unchanged. This can be applied only once.</p>
          </div>
        }
        onConfirm={async () => {
          await run({ type: 'changeOrder.apply', changeOrderId: co.id });
          toast.show({ kind: 'success', message: `${co.number} applied to ${project.number}` });
        }}
      />
    </Dialog>
  );
}

function CoLineRow({ line: l, editable, needsCount, inContract, onChange, onRemove }: {
  line: QuoteLine; editable: boolean; needsCount: boolean; inContract: boolean;
  onChange: (p: Partial<QuoteLine>) => void; onRemove: () => void;
}) {
  const [price, setPrice] = useState(centsToInput(l.priceCents));
  const [priceErr, setPriceErr] = useState(false);
  const counted = needsCount || l.changeOrderTechnicians != null;
  const frozen = !editable || inContract || l.changeOrderStaffingLocked;
  return (
    <tr>
      <td>
        <div className="row" style={{ flexWrap: 'nowrap' }}>
          {l.kind !== 'labor' && !counted && <ProductThumb src={l.imageUrl} alt={l.name} />}
          <div style={{ minWidth: 0 }}>
            <div style={{ fontWeight: 650 }} className="truncate">
              {l.name}
            </div>
            {counted && !frozen && (
              <Select
                sizeVariant="s"
                className="min-w-0 md:min-w-44"
                aria-label={`Technicians for ${l.name}`}
                required
                value={l.changeOrderTechnicians ?? ''}
                onChange={e => {
                  const count = Number(e.target.value);
                  const rate = changeOrderHourlyCents(count);
                  onChange({ changeOrderTechnicians: count, changeOrderCrewRateCents: rate,
                    ...(l.kind === 'labor' ? { priceCents: rate } : {}) });
                }}
              >
                <option value="" disabled>Select technicians</option>
                {technicianCounts.map(count => <option key={count} value={count}>{staffingLabel(count, changeOrderHourlyCents(count))}</option>)}
              </Select>
            )}
            {frozen && l.changeOrderTechnicians != null && l.changeOrderCrewRateCents != null && (
              <div className="xs muted">{staffingLabel(l.changeOrderTechnicians, l.changeOrderCrewRateCents)}</div>
            )}
            {!counted && l.kind === 'labor' && <div className="xs muted">Labor (hours)</div>}
          </div>
        </div>
      </td>
      <td data-label="Room">
        <Input sizeVariant="s" aria-label={`Room for ${l.name}`} value={l.location} disabled={!editable} onChange={(e) => onChange({ location: e.target.value })} className="min-w-0 md:min-w-28" />
      </td>
      <td className="r" data-label={l.kind === 'labor' ? 'Hours' : 'Qty'}>
        <Input
          sizeVariant="s"
          aria-label={`${l.kind === 'labor' ? 'Hours' : 'Quantity'} for ${l.name}`}
          type="number"
          min={0.01}
          step="any"
          value={l.quantity}
          disabled={!editable || l.changeOrderStaffingLocked}
          onChange={(e) => onChange({ quantity: Number(e.target.value) })}
          className="w-full text-right md:w-20"
        />
      </td>
      <td className="r" data-label="Unit price" data-phone="value">
        {counted && l.kind === 'labor' ? (
          <span className="num max-md:flex max-md:min-h-control-compact max-md:items-center max-md:justify-end">{needsCount ? '—' : `${formatCents(l.priceCents, { whole: true })}/hr`}</span>
        ) : <Input
          sizeVariant="s"
          aria-label={`Unit price for ${l.name}`}
          aria-invalid={priceErr || undefined}
          inputMode="decimal"
          value={price}
          disabled={!editable}
          onChange={(e) => {
            setPrice(e.target.value);
            try {
              const c = parseUsdToCents(e.target.value);
              setPriceErr(c === null);
              if (c !== null) onChange(l.kind === 'labor' ? { priceCents: c, priceOverride: true } : { priceCents: c });
            } catch {
              setPriceErr(true);
            }
          }}
          className="w-full text-right md:w-28"
        />}
      </td>
      <td className="r" data-label="Included" data-phone={l.optional ? 'meta' : 'hide'}>
        {l.optional ? (
          <Checkbox aria-label={`Include optional ${l.name}`} checked={l.selected} disabled={!editable} onChange={(e) => onChange({ selected: e.target.checked })} />
        ) : (
          <span className="xs muted">Yes</span>
        )}
      </td>
      <td className="r" data-phone="end">
        {editable && <Button size="s" variant="ghost" iconOnly aria-label={`Remove ${l.name}`} icon={<Trash2 aria-hidden />} onClick={onRemove} />}
      </td>
    </tr>
  );
}

function CatalogQuickAdd({ onAdd }: { onAdd: (p: Product, location: string) => void }) {
  const [q, setQ] = useState('');
  const [location, setLocation] = useState('');
  const res = useQuery({
    queryKey: ['co-catalog', q],
    queryFn: ({ signal }) => apiFetch<CatalogPageResult>(`/api/catalog?q=${encodeURIComponent(q)}&limit=8`, { signal }),
    staleTime: 15_000,
  });
  return (
    <div className="card card-pad stack" style={{ background: 'var(--fl-surface-2)' }}>
      <div className="grid-2">
        <Field label="Search catalog">{(p) => <Input {...p} sizeVariant="s" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name, model, SKU…" />}</Field>
        <Field label="Room for added items">{(p) => <Input {...p} sizeVariant="s" value={location} onChange={(e) => setLocation(e.target.value)} />}</Field>
      </div>
      {res.isError && <Banner kind="danger">{errorMessage(res.error)}</Banner>}
      <ul className="co-catalog">
        {(res.data?.products ?? []).map((p) => (
          <li key={p.id}>
            <ProductThumb src={p.imageUrl} alt={p.name} />
            <div className="grow" style={{ minWidth: 0 }}>
              <div className="truncate" style={{ fontWeight: 650 }}>
                {p.name}
              </div>
              {p.category && <div className="xs muted truncate">{p.category}</div>}
            </div>
            <PricingBadge status={p.pricingStatus} />
            <span className="num small">{canAddProduct(p) ? formatCents(productLinePrice(p)!) : 'Needs price'}</span>
            <Button size="s" disabled={!canAddProduct(p)} title={!canAddProduct(p) ? 'Approve a selling price in the catalog first' : undefined} onClick={() => onAdd(p, location)}>
              Add
            </Button>
          </li>
        ))}
        {res.data && res.data.products.length === 0 && <li className="small muted">No products match.</li>}
      </ul>
    </div>
  );
}
