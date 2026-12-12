// Projects and products as imported from D-Tools (read views; the Projects module owns delivery later).
import { useState } from 'react';
import { Link, useLocation } from 'wouter';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Search } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ApiError, patch } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { NotFoundPage, PageHeader } from '../main';
import { canManage, CrmNav, day, DToolsTag, money, Pager, useCrmLevel, useDebounced, type Paged, type Project } from './common';
import { ProjectStatus } from './customers';

interface ProjectRow { id: string; name: string; number: string | null; status: string; stage: string | null; priceCents: number | null; projectManager: string | null; customerId: string | null; customerName: string | null }

export function ProjectsPage() {
  const [, navigate] = useLocation();
  const [q, setQ] = useState('');
  const [status, setStatus] = useState<'active' | 'completed' | 'archived' | 'all'>('active');
  const [page, setPage] = useState(1);
  const query = useDebounced(q.trim());
  const params = new URLSearchParams({ status, page: String(page) });
  if (query) params.set('q', query);
  const { data, isLoading } = useQuery<Paged<ProjectRow>>({ queryKey: [`/api/crm/projects?${params}`] });
  const items = data?.items ?? [];
  return (
    <>
    <CrmNav top />
    <div className="mx-auto max-w-6xl">
      <PageHeader title="D-Tools projects" description="Each D-Tools project is a job: open it to see its equipment, time, packages and documents." />
      <div className="mb-4 flex flex-wrap gap-2">
        <div className="relative min-w-56 flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} placeholder="Project name, number or customer" className="pl-8" aria-label="Search projects" data-testid="input-project-search" />
        </div>
        <Select value={status} onValueChange={(v) => { setStatus(v as typeof status); setPage(1); }}>
          <SelectTrigger className="w-36" aria-label="Status"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="active">Active</SelectItem><SelectItem value="completed">Completed</SelectItem><SelectItem value="archived">Archived</SelectItem><SelectItem value="all">All</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Project</TableHead>
                <TableHead className="hidden md:table-cell">Customer</TableHead>
                <TableHead className="hidden lg:table-cell">Stage</TableHead>
                <TableHead className="text-right">Price</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((p) => (
                <TableRow key={p.id} className="cursor-pointer" onClick={() => navigate(`/projects/${p.id}`)} data-testid={`row-project-${p.id}`}>
                  <TableCell>
                    <div className="font-medium">{p.number ? `${p.number} · ` : ''}{p.name}</div>
                    <div className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground"><ProjectStatus status={p.status} />{p.projectManager && <span>{p.projectManager}</span>}</div>
                  </TableCell>
                  <TableCell className="hidden text-sm md:table-cell">{p.customerName ?? '—'}</TableCell>
                  <TableCell className="hidden text-sm lg:table-cell">{p.stage ?? '—'}</TableCell>
                  <TableCell className="text-right text-sm">{money(p.priceCents)}</TableCell>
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

/** The D-Tools project page is the job hub (SPN-012). */
export { JobHubPage as ProjectDetailPage } from './job';

interface Product {
  id: string; name: string; brand: string | null; model: string | null; partNumber: string | null; category: string | null; shortDescription: string | null;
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
  const { data, isLoading } = useQuery<Paged<Product>>({ queryKey: [`/api/crm/products?${params}`] });
  const items = data?.items ?? [];
  const showCost = canManage(level);
  const qc = useQueryClient();
  const [editing, setEditing] = useState<Product | null>(null);
  return (
    <>
    <CrmNav top />
    <div className="mx-auto max-w-6xl">
      <PageHeader title="Products" description="The D-Tools product catalog, shared by Rack Builder, Inventory and Proposals. Rack sizes are kept here." />
      <div className="relative mb-4">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} placeholder="Brand, model, part number or category" className="pl-8" aria-label="Search products" data-testid="input-product-search" />
      </div>
      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Product</TableHead>
                <TableHead className="hidden md:table-cell">Category</TableHead>
                {showCost && <TableHead className="hidden text-right sm:table-cell">Cost</TableHead>}
                <TableHead className="text-right">Price</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((p) => (
                <TableRow key={p.id} data-testid={`row-product-${p.id}`}>
                  <TableCell>
                    <div className="flex items-center gap-3">
                      {p.imageUrl ? <img src={p.imageUrl} alt="" loading="lazy" className="size-10 shrink-0 rounded border bg-white object-contain" /> : <div className="size-10 shrink-0 rounded border bg-muted" />}
                      <div className="min-w-0">
                        <div className="font-medium">{[p.brand, p.model].filter(Boolean).join(' ') || p.name}</div>
                        <div className="truncate text-xs text-muted-foreground">{[p.partNumber, p.shortDescription].filter(Boolean).join(' · ')}{p.isDiscontinued ? ' · Discontinued' : ''}</div>
                        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                          {rackSummary(p) && <span data-testid={`text-rack-${p.id}`}>Rack: {rackSummary(p)}</span>}
                          {showCost && (
                            <button className="text-primary hover:underline" onClick={() => setEditing(p)} data-testid={`button-edit-rack-${p.id}`}>{rackSummary(p) ? 'Edit rack size' : 'Add rack size'}</button>
                          )}
                        </div>
                      </div>
                    </div>
                  </TableCell>
                  <TableCell className="hidden text-sm md:table-cell">{p.category ?? '—'}</TableCell>
                  {showCost && <TableCell className="hidden text-right text-sm sm:table-cell">{money(p.unitCostCents)}</TableCell>}
                  <TableCell className="text-right text-sm">{money(p.unitPriceCents ?? p.msrpCents)}</TableCell>
                </TableRow>
              ))}
              {!isLoading && items.length === 0 && <TableRow><TableCell colSpan={4} className="py-10 text-center text-sm text-muted-foreground">No products{query ? ' match' : ' yet'}.</TableCell></TableRow>}
            </TableBody>
          </Table>
          {data && <Pager page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />}
        </CardContent>
      </Card>
      {editing && <RackFieldsDialog product={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); void qc.invalidateQueries({ predicate: (x) => String(x.queryKey[0]).startsWith('/api/crm/products') }); }} />}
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
            <label key={f.key} className="space-y-1 text-sm">
              <span className="text-xs text-muted-foreground">{f.label}</span>
              <Input type="number" min={0} step={f.int ? '1' : (f.step ?? '1')} value={values[f.key]} onChange={(e) => setValues({ ...values, [f.key]: e.target.value })} data-testid={`input-rack-${f.key}`} />
            </label>
          ))}
          <label className="space-y-1 text-sm">
            <span className="text-xs text-muted-foreground">Width</span>
            <Select value={width} onValueChange={setWidth}>
              <SelectTrigger aria-label="Width"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="none">Not set</SelectItem><SelectItem value="full">Full width</SelectItem><SelectItem value="half">Half width</SelectItem></SelectContent>
            </Select>
          </label>
          <label className="space-y-1 text-sm">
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
