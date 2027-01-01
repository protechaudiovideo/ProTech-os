import './catalog-components.css';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { PRICING_STATUSES, PRICING_STATUS_LABELS, type PricingStatus } from '@shared/proposals/constants';
import { equipmentRates, isPricePerQuote, isClientSupplied, PER_QUOTE, CLIENT_SUPPLIED } from '@shared/proposals/catalogPricing';
import { DEFAULT_BUSINESS_RULES } from '@shared/business-rules';
import { isUnifiLine, unifiPrice } from '@shared/proposals/pricing-rules';
import { centsToInput, parseUsdToCents } from '@shared/proposals/money';
import { isSafeHttpsUrl, type Product, type ProductInput } from '@shared/proposals/schemas';
import type { ManufacturerSpecs } from '@shared/catalog-specs';
import { formatInstant } from '@shared/proposals/dates';
import { DisclosureSummary } from '@/components/ui/disclosure';
import { errorMessage, ApiError } from '../../lib/api';
import { useCommand } from '../../lib/workspace';
import { Button as KitButton } from '@/components/ui/button';
import { Banner, Button, Checkbox, ConfirmDialog, Dialog, Field, Input, IssueList, Select, Textarea, useToast } from '../ui';
import { CatalogManuals } from './CatalogManuals';
import { EquipmentIntelligence } from '../../pages/engineering/EquipmentIntelligence';
import { productLabor } from './productLabor';
import { ImageUpload } from './ImageUpload';

function PortDetails({ specs }: { specs: ManufacturerSpecs }) {
  const review = specs.portReview;
  if (!review) return null;
  const { groups, conflicts } = review;
  return (
    <details className="min-w-0">
      <DisclosureSummary data-testid="review-ports" contentClassName="flex flex-wrap items-baseline justify-between gap-x-2">
        Verify ports
        <span className="text-xs font-normal text-muted-foreground">
          {conflicts.length ? 'Conflicting counts' : groups.length === 1 ? '1 group' : groups.length + ' groups'}
        </span>
      </DisclosureSummary>
      <p className="text-small text-muted-foreground">Check the printed labels. Groups can share a jack.</p>
      {conflicts.length > 0 && (
        <p className="text-small text-warn">Counts disagree for {conflicts.join(', ')}. Check the exact model and manual.</p>
      )}
      <div role="list" className="divide-y">
        {groups.map((port, index) => {
          const source = port.source === 'page' ? 'Product page' : port.source === 'sheet' ? 'Data sheet' : 'Source unconfirmed';
          const href = port.source === 'page' ? specs.url : port.source === 'sheet' ? specs.dataSheetUrl : null;
          return (
            <div role="listitem" key={index} className="py-1">
              <div>{port.count} × {port.label}{port.direction !== 'unknown' && ' ' + port.direction}{port.face && ' · ' + port.face}</div>
              <div className="text-small text-muted-foreground">
                {href && isSafeHttpsUrl(href)
                  ? <a href={href} target="_blank" rel="noopener noreferrer" className="text-brand">{source} ↗</a>
                  : source}
                {' · '}{port.field} · {port.value}
              </div>
            </div>
          );
        })}
      </div>
    </details>
  );
}

function ManufacturerDetails({ specs }: { specs: ManufacturerSpecs }) {
  const { status, power, reason, fields, url, dataSheetUrl, checkedAt } = specs;
  const entries = Object.entries(fields);
  const labels = { maximum: 'max', rated: 'rated', typical: 'typical', base: 'base', supply: 'supply', standby: 'standby',
    poe: 'PoE', stored: '', reference: '', passive: 'passive', unknown: '' };
  const summary = status === 'pending' ? 'Pending' : status === 'review' ? 'Review'
    : power?.watts != null ? `${power.watts} W ${labels[power.basis]}`.trim()
      : entries.length === 1 ? '1 spec' : `${entries.length} specs`;
  const checked = formatInstant(checkedAt, { dateStyle: 'medium' });
  return (
    <details className="min-w-0 [overflow-wrap:anywhere]">
      <DisclosureSummary data-testid="manufacturer-specs" contentClassName="flex flex-wrap items-baseline justify-between gap-x-2">
        Manufacturer specs
        <span className="text-xs font-normal text-muted-foreground">{summary}</span>
      </DisclosureSummary>
      <div className="space-y-2 pb-3 text-sm">
        {status === 'pending' && <p className="muted">Checking the manufacturer’s site. Reopen this product later for results.</p>}
        {reason && <p className="muted">{reason}</p>}
        <PortDetails specs={specs} />
        {entries.length > 0 && (
          <dl className="divide-y">
            {entries.map(([key, value]) => (
              <div key={key} className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] items-baseline gap-3 py-1.5">
                <dt className="text-muted-foreground">{key}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        )}
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-xs">
          {url && isSafeHttpsUrl(url) && <a href={url} target="_blank" rel="noopener noreferrer" className="text-brand">Product page ↗</a>}
          {dataSheetUrl && dataSheetUrl !== url && isSafeHttpsUrl(dataSheetUrl) && (
            <a href={dataSheetUrl} target="_blank" rel="noopener noreferrer" className="text-brand">Data sheet ↗</a>
          )}
          {checked && <span className="text-muted-foreground">Checked {checked}</span>}
        </div>
      </div>
    </details>
  );
}

interface FormState {
  name: string;
  sku: string;
  manufacturer: string;
  model: string;
  category: string;
  supplier: string;
  supplierSku: string;
  unit: string;
  price: string;
  cost: string;
  laborHours: string;
  taxable: boolean;
  pricingStatus: PricingStatus;
  description: string;
  imageUrl: string;
  sourceUrl: string;
}

function toForm(p?: Product | null): FormState {
  return {
    name: p?.name ?? '',
    sku: p?.sku ?? '',
    manufacturer: p?.manufacturer ?? '',
    model: p?.model ?? '',
    category: p?.category ?? '',
    supplier: p?.supplier ?? '',
    supplierSku: p?.supplierSku ?? '',
    unit: p?.unit ?? 'ea',
    price: p ? centsToInput(p.priceCents) : '',
    cost: p ? centsToInput(p.costCents) : '',
    laborHours: p ? String(p.laborHours) : '0',
    taxable: p?.taxable ?? true,
    pricingStatus: p?.pricingStatus ?? 'verified',
    description: p?.description ?? '',
    imageUrl: p?.imageUrl ?? '',
    sourceUrl: p?.sourceUrl ?? '',
  };
}

type Errors = Partial<Record<keyof FormState, string>>;

function validate(f: FormState): { errors: Errors; input?: ProductInput } {
  const errors: Errors = {};
  if (!f.name.trim()) errors.name = 'Name is required.';
  if (!f.sku.trim()) errors.sku = 'SKU / model number is required.';
  let priceCents = 0;
  let costCents = 0;
  try {
    priceCents = parseUsdToCents(f.price) ?? 0;
  } catch (e) {
    errors.price = (e as Error).message;
  }
  try {
    costCents = parseUsdToCents(f.cost) ?? 0;
  } catch (e) {
    errors.cost = (e as Error).message;
  }
  const hours = Number(f.laborHours || '0');
  if (!/^\d+(\.\d{1,3})?$/.test((f.laborHours || '0').trim()) || hours > 1000) errors.laborHours = 'Enter 0–1,000 hours (up to 3 decimals).';
  if (f.pricingStatus === 'verified' && priceCents === 0 && !errors.price && f.supplier !== CLIENT_SUPPLIED) errors.price = 'An approved product needs a selling price (or mark it Needs price).';
  if (Object.keys(errors).length) return { errors };
  return {
    errors,
    input: {
      name: f.name.trim(),
      sku: f.sku.trim(),
      manufacturer: f.manufacturer.trim(),
      model: f.model.trim(),
      category: f.category.trim(),
      supplier: f.supplier.trim(),
      supplierSku: f.supplierSku.trim(),
      unit: f.unit.trim() || 'ea',
      priceCents,
      costCents,
      laborHours: hours,
      taxable: f.taxable,
      pricingStatus: f.pricingStatus,
      description: f.description,
      imageUrl: f.imageUrl,
      sourceUrl: f.sourceUrl.trim(),
    },
  };
}

/** Add/edit product dialog. Product edits affect future quote insertions only. */
export function ProductForm({
  open,
  onOpenChange,
  product,
  categories,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  product: Product | null;
  categories: string[];
  onSaved?: (id: string) => void;
}) {
  const [removing, setRemoving] = useState(false);
  const [mode, setMode] = useState<'standard' | 'variable' | 'supplied'>('standard');
  const [form, setForm] = useState<FormState>(() => toForm(product));
  const [editingHours, setEditingHours] = useState(false);
  const [errors, setErrors] = useState<Errors>({});
  const [serverError, setServerError] = useState<unknown>(null);
  const { run, pending } = useCommand();
  const qc = useQueryClient();
  const toast = useToast();
  const listId = useMemo(() => `cat-${Math.random().toString(36).slice(2)}`, []);

  useEffect(() => {
    if (open) {
      setRemoving(false);
      setMode(product && isPricePerQuote(product) ? 'variable' : product && isClientSupplied(product) ? 'supplied' : 'standard');
      const fields = toForm(product);
      if (fields.unit === PER_QUOTE) fields.unit = 'Each';
      if (fields.supplier === CLIENT_SUPPLIED) fields.supplier = '';
      setForm(fields);
      setEditingHours(false);
      setErrors({});
      setServerError(null);
    }
  }, [open, product]);

  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setForm((f) => ({ ...f, [k]: v }));
  const text = (k: keyof FormState) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => set(k, e.target.value as never);

  const { unifiBrands, unifiMarkupPercent } = DEFAULT_BUSINESS_RULES.proposalPricing;
  // Keep the raw catalog value in form state until the user edits labor.
  const hours = Number(form.laborHours);
  const labor = productLabor({ ...form, id: product?.id }, Number.isFinite(hours) ? hours : 0);
  const supplied = mode === 'supplied';
  const variable = mode === 'variable';
  const autoPrice = mode === 'standard' && isUnifiLine({ ...form, kind: 'equipment' }, unifiBrands);
  let price = supplied ? '0.00' : variable ? '' : form.price;
  if (autoPrice) {
    try {
      const sell = unifiPrice(parseUsdToCents(form.cost), unifiMarkupPercent);
      price = sell === null ? '' : centsToInput(sell);
    } catch {
      price = ''; // Validation on submit explains the invalid cost.
    }
  }
  let rates = null;
  if (mode === 'standard' && form.pricingStatus !== 'needs_price') {
    try {
      rates = equipmentRates(parseUsdToCents(price), parseUsdToCents(form.cost));
    } catch { /* Incomplete entries have no rate until both values parse. */ }
  }
  const refreshCatalog = () => Promise.all(['catalog', 'catalog-picker', 'co-catalog'].map(key => qc.invalidateQueries({ queryKey: [key] })));
  const submit = async () => {
    const { errors: errs, input } = validate({
      ...form, price,
      cost: supplied ? '0.00' : form.cost,
      pricingStatus: supplied ? 'verified' : variable ? 'needs_price' : form.pricingStatus,
      unit: variable ? PER_QUOTE : form.unit,
      supplier: supplied ? CLIENT_SUPPLIED : form.supplier,
    });
    if (autoPrice && errs.price && !price) {
      delete errs.price;
      errs.cost ??= 'Enter a unit cost for UniFi pricing or choose Needs price.';
    }
    setErrors(errs);
    setServerError(null);
    if (!input) return;
    try {
      const res = await run({ type: 'product.save', product: product ? { ...input, id: product.id } : input });
      await refreshCatalog();
      toast.show({ kind: 'success', message: product ? 'Product saved. Existing proposals keep their own prices.' : 'Product added to your catalog.' });
      onSaved?.(res.selectedId ?? '');
      onOpenChange(false);
    } catch (e) {
      setServerError(e);
    }
  };

  return (
    <>
    <Dialog
      open={open}
      onOpenChange={(o) => !pending && onOpenChange(o)}
      wide
      pinnedHeader
      title={product ? `Edit ${product.name}` : 'Add product'}
      description="Changes apply to future proposal lines only; saved proposals keep their own copies."
      footer={
        <>
          <Button onClick={() => onOpenChange(false)} disabled={pending}>
            Cancel
          </Button>
          <Button variant="primary" pending={pending} onClick={submit}>
            {product ? 'Save product' : 'Add product'}
          </Button>
        </>
      }
    >
      <form
        className="stack-l"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        noValidate
      >
        {!!serverError && (
          <Banner kind="danger" title="The product was not saved">
            {errorMessage(serverError)}
            {serverError instanceof ApiError && <IssueList error={serverError} />}
          </Banner>
        )}
        <div className="grid-2">
          <Field label="Product name" error={errors.name}>
            {(p) => <Input {...p} value={form.name} onChange={text('name')} maxLength={180} />}
          </Field>
          <Field label="SKU / model number" error={errors.sku}>
            {(p) => <Input {...p} className="mono" value={form.sku} onChange={text('sku')} maxLength={80} />}
          </Field>
          <Field label="Manufacturer">{(p) => <Input {...p} value={form.manufacturer} onChange={text('manufacturer')} maxLength={180} />}</Field>
          <Field label="Category">
            {(p) => (
              <>
                <Input {...p} list={listId} value={form.category} onChange={text('category')} maxLength={100} />
                <datalist id={listId}>
                  {categories.map((c) => (
                    <option key={c} value={c} />
                  ))}
                </datalist>
              </>
            )}
          </Field>
          <Field label="Unit" hint="e.g. ea, pair, ft">
            {(p) => <Input {...p} readOnly={variable} value={variable ? PER_QUOTE : form.unit} onChange={text('unit')} maxLength={40} />}
          </Field>
        </div>

        <fieldset className="cat-fieldset">
          <legend>Pricing (USD)</legend>
          <div className="grid-4">
            <Field label="Selling price" hint={autoPrice ? `Cost + ${unifiMarkupPercent}%` : undefined} error={errors.price}>
              {(p) => (
                <div className="input-affix">
                  <span className="affix">$</span>
                  <Input {...p} inputMode="decimal" className="num" readOnly={autoPrice || mode !== 'standard'} placeholder={variable ? PER_QUOTE : undefined} value={price} onChange={text('price')} />
                </div>
              )}
            </Field>
            <Field label="Unit cost" hint="Internal only" error={errors.cost}>
              {(p) => (
                <div className="input-affix">
                  <span className="affix">$</span>
                  <Input {...p} inputMode="decimal" className="num" readOnly={supplied} value={supplied ? '0.00' : form.cost} onChange={text('cost')} />
                </div>
              )}
            </Field>
            <Field label={labor.byRoute ? 'Cable labor' : 'Labor hours / unit'} error={errors.laborHours}
              hint={labor.byRoute ? 'Set hours on the proposal' : labor.label}>
              {(p) => <Input {...p} inputMode="decimal" className="num" readOnly={labor.byRoute}
                value={labor.byRoute ? labor.label : editingHours ? form.laborHours : String(labor.hours)}
                onChange={(event) => { setEditingHours(true); set('laborHours', event.target.value); }} />}
            </Field>
            <Field label="Price status" hint={variable ? 'Set the amount when adding to a proposal' : supplied ? 'Equipment is free. Install hours stay separate.' : 'Agents only use approved or sample prices'}>
              {(p) => (
                <Select {...p} value={mode === 'standard' ? form.pricingStatus : mode} onChange={(e) => {
                  const v = e.target.value;
                  if (v === 'supplied' || v === 'variable') setMode(v);
                  else { setMode('standard'); set('pricingStatus', v as PricingStatus); }
                }}>
                  <option value="variable">Per quote</option>
                  <option value="supplied">Client supplied</option>
                  {PRICING_STATUSES.map((s) => (
                    <option key={s} value={s}>
                      {PRICING_STATUS_LABELS[s]}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </div>
          <div className="cat-rates small muted" aria-live="polite">
            <span>Gross margin <strong className="num">{rates ? rates.margin.toFixed(1) + '%' : '—'}</strong></span>
            <span>Markup <strong className="num">{rates ? rates.markup.toFixed(1) + '%' : '—'}</strong></span>
            <span className="xs">Equipment only</span>
          </div>
          <Checkbox label="Taxable" checked={form.taxable} onChange={(e) => set('taxable', e.target.checked)} />
        </fieldset>

        <Field label="Customer description" hint="One short sentence about what the product does.">
          {(p) => <Textarea {...p} rows={2} value={form.description} onChange={text('description')} maxLength={3000} />}
        </Field>

        <ImageUpload label="Device photo" value={form.imageUrl} onChange={(v) => set('imageUrl', v)} alt={form.name || 'Product photo'} />
        <Field label="Supplier / distributor">{(p) => <Input {...p} readOnly={supplied} value={supplied ? CLIENT_SUPPLIED : form.supplier} onChange={text('supplier')} maxLength={180} />}</Field>
        <Field label="Product page (HTTPS)">{(p) => <Input {...p} type="url" value={form.sourceUrl} onChange={text('sourceUrl')} />}</Field>
        {product && (
          <div key={product.id} className="min-w-0 divide-y">
            {product.manufacturerSpecs && product.sku === form.sku && product.model === form.model &&
              product.manufacturer === form.manufacturer && product.sourceUrl === form.sourceUrl && (
                <ManufacturerDetails specs={product.manufacturerSpecs} />
              )}
            <CatalogManuals product={product} />
            <EquipmentIntelligence productId={product.id} />
          </div>
        )}
        {product && <Button type="button" variant="ghost" className="danger-text" disabled={pending} onClick={() => setRemoving(true)}>Delete from catalog</Button>}
        <KitButton type="submit" hidden className="hidden" />
      </form>
    </Dialog>
    {product && <ConfirmDialog
      open={removing && open}
      onOpenChange={setRemoving}
      title="Delete from catalog?"
      body={<>Remove <strong>{product.manufacturer} {product.name}</strong> ({product.sku}) from the catalog? Saved proposals keep their existing lines.</>}
      confirmLabel="Delete product"
      danger
      onConfirm={async () => {
        await run({ type: 'product.remove', id: product.id, updatedAt: product.updatedAt });
        await refreshCatalog();
        onOpenChange(false);
        toast.show({ kind: 'success', message: 'Product removed from the catalog.' });
      }}
    />}
    </>
  );
}
