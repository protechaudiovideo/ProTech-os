// Projects and products as imported from D-Tools (read views; the Projects module owns delivery later).
import { useState } from 'react';
import { Link, useLocation } from 'wouter';
import { useQuery } from '@tanstack/react-query';
import { Search } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ApiError } from '@/lib/api';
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
      <PageHeader title="Projects" description="Projects from D-Tools, linked to their customers." />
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

export function ProjectDetailPage({ id }: { id: string }) {
  const { data: p, error, isLoading } = useQuery<Project>({ queryKey: [`/api/crm/projects/${id}`] });
  if (error instanceof ApiError && error.status === 404) return <NotFoundPage />;
  if (isLoading || !p) return <div className="mx-auto max-w-4xl text-sm text-muted-foreground">Loading…</div>;
  const rows: Array<[string, React.ReactNode]> = [
    ['Customer', p.customerId ? <Link href={`/customers/${p.customerId}`} className="hover:underline">{p.customerName}</Link> : '—'],
    ['Status', <ProjectStatus status={p.status} />],
    ['D-Tools stage', [p.dtoolsStageGroup, p.dtoolsStage].filter(Boolean).join(' · ') || '—'],
    ['Price', money(p.priceCents)],
    ['Project manager', p.projectManager ?? '—'],
    ['Created', day(p.dtoolsCreatedAt ?? p.createdAt)],
    ['Completed', day(p.completedAt)],
  ];
  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title={`${p.number ? `${p.number} · ` : ''}${p.name}`} />
      <CrmNav />
      <Card>
        <CardHeader className="flex flex-row items-center gap-2 space-y-0 pb-3"><CardTitle className="text-base">Project</CardTitle><DToolsTag show={!!p.dtoolsId} /></CardHeader>
        <CardContent>
          <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
            {rows.map(([k, v]) => (
              <div key={k}><dt className="text-xs text-muted-foreground">{k}</dt><dd className="mt-0.5">{v}</dd></div>
            ))}
          </dl>
          <p className="mt-4 text-xs text-muted-foreground">Equipment, scheduling and delivery arrive with the Projects module in Phase 3.</p>
        </CardContent>
      </Card>
    </div>
  );
}

interface Product {
  id: string; name: string; brand: string | null; model: string | null; partNumber: string | null; category: string | null; shortDescription: string | null;
  msrpCents: number | null; unitCostCents: number | null; unitPriceCents: number | null; isDiscontinued: boolean; isActive: boolean; imageUrl: string | null;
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
  return (
    <>
    <CrmNav top />
    <div className="mx-auto max-w-6xl">
      <PageHeader title="Products" description="The D-Tools product catalog, read-only." />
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
    </div>
    </>
  );
}
