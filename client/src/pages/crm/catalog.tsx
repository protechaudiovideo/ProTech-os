import { projectScope } from '@shared/project-display';
import { CatalogSupplier, ProductPageLink } from '@/components/catalog-source';
import { SearchAddButton } from '@/components/ds/search-dock';
import { LayoutRow } from '@/components/ui/layout-stack';
import { useIsPhone } from '@/components/ds/use-phone';
import { Checkbox } from '@/components/ui/checkbox';
import { ChoiceField } from '@/components/ui/choice-field';
import { PageTools } from '@/shell/PageTools';
// The CRM's Projects (jobs) list and the product catalog.
import { LoadError } from '@/components/load-error';
import { useState } from 'react';
import { Link, useLocation } from 'wouter';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { fieldLabelClass } from '@/components/ui/kit-styles';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ApiError, patch, post } from '@/lib/api';
import { Textarea } from '@/components/ui/textarea';
import { Button } from '@/components/ui/button';
import { EditIcon } from '@/components/ds/edit-icon';
import { DisclosureSummary } from '@/components/ui/disclosure';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { NotFoundPage, PageHeader } from '../main';
import { canManage, CrmNav, day, money, Pager, useCrmLevel, useDebounced, type Paged, type Project } from './common';
import { ProjectStatus } from './customers';
import { PROJECT_STAGES } from '@shared/project-stages';
import { FilterSwitch, directoryFilters, DirectorySearch } from '../grouped';

interface ProjectRow { displayProjectName?: string; siteAddress?: string | null; id: string; name: string; number: string | null; status: string; stage: string | null; priceCents: number | null; projectManager: string | null; customerId: string | null; customerName: string | null }

export function ProjectsPage() {
  const phone = useIsPhone();
  const [, navigate] = useLocation();
  const [q, setQ] = useState('');
  const [status, setStatus] = useState<'active' | 'completed' | 'archived' | 'all'>('active');
  const [page, setPage] = useState(1);
  const [stage, setStage] = useState('');
  const query = useDebounced(q.trim());
  const params = new URLSearchParams({ status, page: String(page) });
  if (query) params.set('q', query);
  if (stage) params.set('stage', stage);
  const { data, isLoading, error, refetch } = useQuery<Paged<ProjectRow> & { stageCounts?: Array<{ stage: string | null; n: number }> }>({ queryKey: [`/api/crm/projects?${params}`] });
  // Stage choices in stage order (Deposit Paid … Completed), then any other stage words on imported jobs.
  const counts = new Map((data?.stageCounts ?? []).map((c) => [(c.stage ?? '').trim(), c.n]));
  const countFor = (st: string) => [...counts].filter(([k]) => k.toLowerCase() === st.toLowerCase()).reduce((t, [, n]) => t + n, 0);
  const others = [...counts.keys()].filter((k) => k && !PROJECT_STAGES.some((st) => st.toLowerCase() === k.toLowerCase()));
  const allCount = [...counts.values()].reduce((t, n) => t + n, 0);
  const chips = [...PROJECT_STAGES.filter((st) => countFor(st) > 0 || stage === st), ...others];
  const items = data?.items ?? [];
  const stagePicker = (
    <label className="flex min-w-0 items-center gap-2 text-sm max-md:ml-auto max-md:w-3/4" data-testid="group-project-stage">Stage
      <ChoiceField value={stage} onChange={(event) => { setStage(event.target.value); setPage(1); }}
        className="max-w-48 max-md:max-w-none max-md:flex-1">
        <option value="">All ({allCount})</option>
        {chips.map(st => <option key={st} value={st}>{st} ({countFor(st)})</option>)}
      </ChoiceField>
    </label>
  );
  if (error) return <><CrmNav top /><LoadError label="projects" error={error} retry={() => void refetch()} /></>;
  return (
    <>
    <CrmNav top />
    <div className="min-w-0">
      <PageHeader title="Projects" description="Open a job to see its scope, equipment, deliveries, time and documents." />
      <PageTools
        search={<DirectorySearch value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} hint="Client, address, scope or number" label="Search projects" testId="input-project-search" />}
      />
      <div className="mb-4 space-y-2">
        <div className={directoryFilters}>
          <FilterSwitch mobileSummary={stagePicker} label="Status" value={status} onChange={(v) => { setStatus(v); setPage(1); }} options={[{ value: 'active', label: 'Active' }, { value: 'completed', label: 'Completed' }, { value: 'archived', label: 'Archived' }, { value: 'all', label: 'All' }]} />
          {!phone && stagePicker}
        </div>
      </div>
      <Card density="compact">
        <CardContent className="p-0">
          <Table phoneCards>
            <TableHeader>
              <TableRow>
                <TableHead>Client and project</TableHead>
                <TableHead className="hidden md:table-cell">Site</TableHead>
                <TableHead className="hidden lg:table-cell">Stage</TableHead>
                <TableHead className="text-right">Price</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((p) => (
                <TableRow key={p.id} className="cursor-pointer" onClick={() => navigate(`/projects/${p.id}`)} data-testid={`row-project-${p.id}`}>
                  <TableCell className="[overflow-wrap:anywhere]">
                    {p.customerId && p.customerName && (
                      <Link href={`/customers/${p.customerId}`} onClick={event => event.stopPropagation()} className="font-medium hover:underline">{p.customerName}</Link>
                    )}
                    <Link href={`/projects/${p.id}`} onClick={event => event.stopPropagation()} data-tap="inline"
                      className={p.customerId && p.customerName ? 'block min-h-0 text-xs hover:underline' : 'font-medium hover:underline'}>
                      <span className={p.customerId && p.customerName ? 'text-ink-muted' : undefined}>
                        {p.displayProjectName || projectScope(p.name, p.customerName) || 'Open job'}
                      </span>
                    </Link>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground"><ProjectStatus status={p.status} />{p.siteAddress && <span className="md:hidden">{p.siteAddress}</span>}{p.stage && <span className="lg:hidden" data-testid={`text-project-stage-${p.id}`}>{p.stage}</span>}{p.projectManager && <span>{p.projectManager}</span>}</div>
                  </TableCell>
                  <TableCell className="max-md:!hidden text-sm md:table-cell">{p.siteAddress || '—'}</TableCell>
                  <TableCell className="max-lg:!hidden text-sm lg:table-cell">{p.stage ?? '—'}</TableCell>
                  <TableCell className="text-right text-sm" data-phone="end">{money(p.priceCents)}</TableCell>
                </TableRow>
              ))}
              {!isLoading && items.length === 0 && <TableRow><TableCell colSpan={4} className="py-10 text-center text-sm text-muted-foreground">No projects{query ? ' match' : ''}.</TableCell></TableRow>}
            </TableBody>
          </Table>
          {data && <Pager page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />}
        </CardContent>
      </Card>
    </div>
    </>
  );
}

/** The project page is the job hub (SPN-012). */
export { JobHubPage as ProjectDetailPage } from './job';

interface Product {
  displayName?: string;
  id: string; name: string; brand: string | null; model: string | null; partNumber: string | null; category: string | null; shortDescription: string | null;
  supplier: string | null; productUrl: string | null; description: string | null; laborHours: number | null; dtoolsId: string | null; editedAt: string | null;
  msrpCents: number | null; unitCostCents: number | null; unitPriceCents: number | null; isDiscontinued: boolean; isActive: boolean; imageUrl: string | null;
  rackUnits: number | null; depthIn: number | null; rackWidth: 'full' | 'half' | null; watts: number | null; weightLb: number | null; poeBudgetW: number | null;
  poeDrawW: number | null; networkPorts: number | null; outletCount: number | null; btuOverride: number | null; rackMountable: boolean | null; rackFieldsSource: string | null;
}

/** "1U · 14.5 in · 300 W" for the catalog list (SPN-020). */
function rackSummary(p: Product) {
  const parts = [
    p.rackUnits != null ? `${p.rackUnits}U${p.rackWidth === 'half' ? ' half' : ''}` : null,
    p.depthIn != null ? `${p.depthIn} in deep` : null,
    p.watts != null ? `${p.watts} W` : null,
    p.weightLb != null ? `${p.weightLb} lb` : null,
  ].filter(Boolean);
  return parts.join(' · ');
}

export function ProductsPage() {
  const level = useCrmLevel();
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const query = useDebounced(q.trim());
  const params = new URLSearchParams({ page: String(page) });
  if (query) params.set('q', query);
  const { data, isLoading, error, refetch } = useQuery<Paged<Product> & { canEdit?: boolean }>({ queryKey: [`/api/crm/products?${params}`] });
  const items = data?.items ?? [];
  // Dealer cost and product editing: Customers or Proposals manage (the server decides; D-43).
  const showCost = data?.canEdit ?? canManage(level);
  const qc = useQueryClient();
  const [editing, setEditing] = useState<Product | null>(null);
  const [details, setDetails] = useState<Product | 'new' | null>(null);
  const refresh = () => void qc.invalidateQueries({ predicate: (x) => String(x.queryKey[0]).startsWith('/api/crm/products') });
  const editButton = (p: Product) => (
    <Button type="button" variant="outline" size="sm" aria-label={`Edit ${p.displayName ?? p.name}`} onClick={() => setDetails(p)} data-testid={`button-edit-product-${p.id}`}><EditIcon /><span className="hidden sm:inline">Edit</span></Button>
  );
  const supplierFor = (product: Product) => (
    <CatalogSupplier name={product.displayName ?? product.name} value={product.supplier} save={showCost ? async supplier => {
      await patch(`/api/catalog/products/${product.id}`, { supplier: supplier || null });
      await qc.invalidateQueries({ predicate: x => String(x.queryKey[0]).startsWith('/api/crm/products') });
    } : undefined} />
  );
  if (error) return <><CrmNav top /><LoadError label="products" error={error} retry={() => void refetch()} /></>;
  return (
    <>
    <CrmNav top />
    <div className="min-w-0">
      <PageHeader
        title="Products"
        description="The one product catalog, shared by Proposals, Rack Builder and Inventory. Add and change products here."
      />
      <PageTools
        search={<DirectorySearch value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} hint="Brand, model, part number, category or supplier" label="Search products" testId="input-product-search" />}
        action={showCost && <SearchAddButton label="New product" onClick={() => setDetails('new')} data-testid="button-new-product" />}
      />
      <Card density="compact">
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Product</TableHead>
                <TableHead className="hidden md:table-cell">Category</TableHead>
                <TableHead className="hidden sm:table-cell">Supplier</TableHead>
                {showCost && <TableHead className="hidden text-right sm:table-cell">Cost</TableHead>}
                <TableHead className="text-right">Price</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((p) => (
                <TableRow key={p.id} className={showCost ? "cursor-pointer" : undefined} onClick={(e) => { if (showCost && e.currentTarget.contains(e.target as Node) && !(e.target as Element).closest("button,details,a,select")) setDetails(p); }} data-testid={`row-product-${p.id}`}>
                  <TableCell>
                    <LayoutRow space="group" wrap={false}>
                      {p.imageUrl ? <img src={p.imageUrl} alt="" loading="lazy" className="size-10 shrink-0 rounded border bg-white object-contain" /> : null}
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 font-medium">
                          <span className="min-w-0 break-words">{p.displayName ?? p.name}</span>
                          <ProductPageLink name={p.displayName ?? p.name} url={p.productUrl} />
                        </div>
                        <div className="text-xs text-muted-foreground max-sm:flex max-sm:flex-wrap max-sm:items-center max-sm:gap-x-2">
                          <div className="truncate">{[p.partNumber, p.shortDescription].filter(Boolean).join(' · ')}{p.isDiscontinued ? ' · Discontinued' : ''}</div>
                          <div className="contents sm:flex sm:flex-wrap sm:items-center sm:gap-2">
                            {rackSummary(p) && <span data-testid={`text-rack-${p.id}`}>Rack: {rackSummary(p)}</span>}
                            {/* Keep the phone actions together and leave room for the supplier label. */}
                            <div className="flex min-w-0 basis-full flex-wrap items-center gap-x-2 sm:contents">
                              <div className="min-w-0 grow basis-20 sm:hidden">{supplierFor(p)}</div>
                              {showCost && (
                                <div className="flex min-w-0 flex-wrap items-center gap-x-2">
                                  <div className="hidden sm:contents">{editButton(p)}</div>
                                  <details>
                                    <DisclosureSummary className="text-brand" aria-label={'Rack actions for ' + (p.displayName ?? p.name)}>Rack<span className="hidden sm:contents"> actions</span></DisclosureSummary>
                                    <Button type="button" variant="outline" size="sm" onClick={() => setEditing(p)} data-testid={`button-edit-rack-${p.id}`}>
                                      {rackSummary(p) ? <><EditIcon /> Edit rack size</> : <><Plus /> Add rack size</>}
                                    </Button>
                                  </details>
                                </div>
                              )}
                            </div>
                            {!p.isActive && <span>Switched off</span>}
                          </div>
                        </div>
                      </div>
                    </LayoutRow>
                  </TableCell>
                  <TableCell className="hidden text-sm md:table-cell">{p.category ?? '—'}</TableCell>
                  <TableCell className="hidden w-56 sm:table-cell">{supplierFor(p)}</TableCell>
                  {showCost && <TableCell className="hidden text-right text-sm sm:table-cell">{money(p.unitCostCents)}</TableCell>}
                  <TableCell className="text-right text-sm">
                    {money(p.unitPriceCents ?? p.msrpCents)}
                    {showCost && <div className="sm:hidden">{editButton(p)}</div>}
                  </TableCell>
                </TableRow>
              ))}
              {!isLoading && items.length === 0 && <TableRow><TableCell colSpan={5} className="py-10 text-center text-sm text-muted-foreground">No products{query ? ' match' : ' yet'}.</TableCell></TableRow>}
            </TableBody>
          </Table>
          {data && <Pager page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />}
        </CardContent>
      </Card>
      {editing && <RackFieldsDialog product={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); refresh(); }} />}
      {details && <ProductDialog product={details === 'new' ? null : details} onClose={() => setDetails(null)} onSaved={() => { setDetails(null); refresh(); }} />}
    </div>
    </>
  );
}

const RACK_INPUTS: Array<{ key: keyof Product; label: string; step?: string; int?: boolean }> = [
  { key: 'rackUnits', label: 'Rack units (U)', step: '0.5' },
  { key: 'depthIn', label: 'Depth (in)', step: '0.1' },
  { key: 'watts', label: 'Power (W)' },
  { key: 'weightLb', label: 'Weight (lb)', step: '0.1' },
  { key: 'networkPorts', label: 'Network ports', int: true },
  { key: 'poeBudgetW', label: 'PoE budget (W)' },
  { key: 'poeDrawW', label: 'PoE draw (W)', step: '0.1' },
  { key: 'outletCount', label: 'Outlets', int: true },
  { key: 'btuOverride', label: 'Heat (BTU/h, if known)' },
];

function RackFieldsDialog({ product, onClose, onSaved }: { product: Product; onClose: () => void; onSaved: () => void }) {
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(RACK_INPUTS.map((f) => [f.key, product[f.key] == null ? '' : String(product[f.key])])));
  const [width, setWidth] = useState<string>(product.rackWidth ?? 'none');
  const [mountable, setMountable] = useState<string>(product.rackMountable == null ? 'unknown' : product.rackMountable ? 'yes' : 'no');
  const [error, setError] = useState<string | null>(null);
  async function save() {
    const body: Record<string, unknown> = { rackWidth: width === 'none' ? null : width, rackMountable: mountable === 'unknown' ? null : mountable === 'yes' };
    for (const f of RACK_INPUTS) body[f.key] = values[f.key] === '' ? null : Number(values[f.key]);
    try {
      await patch(`/api/catalog/products/${product.id}/rack`, body);
      onSaved();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Not saved.');
    }
  }
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Rack size</DialogTitle>
          <DialogDescription>{[product.brand, product.model].filter(Boolean).join(' ') || product.name}. Rack Builder uses these.</DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-2 gap-3">
          {RACK_INPUTS.map((f) => (
            <label key={f.key} className={fieldLabelClass}>
              <span className="text-xs text-muted-foreground">{f.label}{f.key === 'name' && ' (required)'}</span>
              <Input type="number" min={0} step={f.int ? '1' : (f.step ?? '1')} value={values[f.key]} onChange={(e) => setValues({ ...values, [f.key]: e.target.value })} data-testid={`input-rack-${f.key}`} />
            </label>
          ))}
          <label className={fieldLabelClass}>
            <span className="text-xs text-muted-foreground">Width</span>
            <Select value={width} onValueChange={setWidth}>
              <SelectTrigger aria-label="Width"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="none">Not set</SelectItem><SelectItem value="full">Full width</SelectItem><SelectItem value="half">Half width</SelectItem></SelectContent>
            </Select>
          </label>
          <label className={fieldLabelClass}>
            <span className="text-xs text-muted-foreground">Rack-mountable</span>
            <Select value={mountable} onValueChange={setMountable}>
              <SelectTrigger aria-label="Rack-mountable"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="unknown">Not set</SelectItem><SelectItem value="yes">Yes</SelectItem><SelectItem value="no">No</SelectItem></SelectContent>
            </Select>
          </label>
        </div>
        {error && <p className="text-sm text-destructive">{error}</p>}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button onClick={save} data-testid="button-save-rack">Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const TEXT_FIELDS: Array<{ key: 'name' | 'brand' | 'model' | 'partNumber' | 'category' | 'supplier' | 'productUrl'; label: string }> = [
  { key: 'name', label: 'Name' }, { key: 'brand', label: 'Brand' }, { key: 'model', label: 'Model' },
  { key: 'partNumber', label: 'Part number' }, { key: 'category', label: 'Category' }, { key: 'supplier', label: 'Supplier' },
  { key: 'productUrl', label: 'Product page (HTTPS)' },
];
const MONEY_FIELDS: Array<{ key: 'msrpCents' | 'unitPriceCents' | 'unitCostCents'; label: string }> = [
  { key: 'msrpCents', label: 'MSRP ($)' }, { key: 'unitPriceCents', label: 'Sell price ($)' }, { key: 'unitCostCents', label: 'Dealer cost ($)' },
];

/** Add or change a product (D-43, DTM-041): after the cut over the catalog lives here. */
function ProductDialog({ product, onClose, onSaved }: { product: Product | null; onClose: () => void; onSaved: () => void }) {
  const [text, setText] = useState<Record<string, string>>(() => Object.fromEntries(TEXT_FIELDS.map((f) => [f.key, product?.[f.key] ?? ''])));
  const [prices, setPrices] = useState<Record<string, string>>(() => Object.fromEntries(MONEY_FIELDS.map((f) => [f.key, product?.[f.key] == null ? '' : (product[f.key]! / 100).toFixed(2)])));
  const [hours, setHours] = useState(product?.laborHours == null ? '' : String(product.laborHours));
  const [description, setDescription] = useState(product?.shortDescription ?? '');
  const [active, setActive] = useState(product?.isActive ?? true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  async function save() {
    const body: Record<string, unknown> = { ...text, shortDescription: description, isActive: active, laborHours: hours === '' ? null : Number(hours) };
    for (const f of MONEY_FIELDS) body[f.key] = prices[f.key] === '' ? null : Math.round(Number(prices[f.key]) * 100);
    setSaving(true);
    try {
      if (product) {
        for (const [key, value] of Object.entries(body)) {
          if ((value ?? '') === (product[key as keyof Product] ?? '')) delete body[key];
        }
        if (Object.keys(body).length) await patch(`/api/catalog/products/${product.id}`, body);
      }
      else await post('/api/catalog/products', body);
      onSaved();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Not saved.');
    } finally {
      setSaving(false);
    }
  }
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent viewport="dynamic" className="max-w-lg grid-rows-[auto_minmax(0,1fr)_auto] gap-3">
        <DialogHeader>
          <DialogTitle>{product ? 'Edit product' : 'New product'}</DialogTitle>
          <DialogDescription>
            {product ? 'Changes are saved to the ProTech OS catalog.' : 'Added in ProTech OS.'}
          </DialogDescription>
        </DialogHeader>
        <div className="grid min-h-control-row grid-cols-1 gap-3 overflow-y-auto overscroll-contain -m-1 p-1 sm:grid-cols-2">
          <h3 className="text-sm font-medium sm:col-span-2">Product details</h3>
          {TEXT_FIELDS.map((f) => (
            <label key={f.key} className={fieldLabelClass + (f.key === 'name' || f.key === 'productUrl' ? ' sm:col-span-2' : '')}>
              <span className="text-xs text-muted-foreground">{f.label}</span>
              <Input required={f.key === "name"} value={text[f.key]} onChange={(e) => setText({ ...text, [f.key]: e.target.value })} data-testid={`input-product-${f.key}`} />
            </label>
          ))}
          <h3 className="text-sm font-medium sm:col-span-2">Pricing and labor</h3>
          {MONEY_FIELDS.map((f) => (
            <label key={f.key} className={fieldLabelClass}>
              <span className="text-xs text-muted-foreground">{f.label}</span>
              <Input type="number" min={0} step="0.01" inputMode="decimal" value={prices[f.key]} onChange={(e) => setPrices({ ...prices, [f.key]: e.target.value })} data-testid={`input-product-${f.key}`} />
            </label>
          ))}
          <label className={fieldLabelClass}>
            <span className="text-xs text-muted-foreground">Install labor (hours each)</span>
            <Input type="number" min={0} step="0.25" inputMode="decimal" value={hours} onChange={(e) => setHours(e.target.value)} data-testid="input-product-laborHours" />
          </label>
          <label className={fieldLabelClass + ' sm:col-span-2'}>
            <span className="text-xs text-muted-foreground">Short description</span>
            <Textarea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} data-testid="input-product-description" />
          </label>
          <label className="flex items-center gap-2 text-sm sm:col-span-2">
            <Checkbox checked={active} onChange={(e) => setActive(e.target.checked)} data-testid="checkbox-product-active" />
            Offered (shows in searches and proposals)
          </label>
        </div>
        <DialogFooter layout="compact">
          {error && <p role="alert" className="basis-full break-words text-sm text-destructive" data-testid="text-product-error">{error}</p>}
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button onClick={save} disabled={saving || !text.name.trim()} data-testid="button-save-product">Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
