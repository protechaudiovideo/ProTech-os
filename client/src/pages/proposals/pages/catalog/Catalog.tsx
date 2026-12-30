import { CatalogSupplier, ProductPageLink } from '@/components/catalog-source';
import { useRouteSection } from '@/shell/useRouteReveal';
import { DisclosureSummary } from '@/components/ui/disclosure';
import { Table } from '@/components/ui/table';
import { Button as KitButton } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { DirectoryTools } from '../../components/DirectoryTools';
import './catalog.css';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { BookOpen, ChevronLeft, ChevronRight, Download, ExternalLink, FileDown, FileUp, History, PackageSearch, Plus, Search } from 'lucide-react';
import { EditIcon } from '@/components/ds/edit-icon';
import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import { LIMITS, PRICING_STATUSES, PRICING_STATUS_LABELS, type PricingStatus } from '@shared/proposals/constants';
import type { Product } from '@shared/proposals/schemas';
import { formatInstant } from '@shared/proposals/dates';
import { apiFetch, downloadFromApi, errorMessage } from '../../lib/api';
import { useCommand, useWs } from '../../lib/workspace';
import { isPricePerQuote, isClientSupplied } from '@shared/proposals/catalogPricing';
import { PricingBadge } from '../../components/StatusBadges';
import { productLabor } from '../../components/catalog/productLabor';
import { ProductForm } from '../../components/catalog/ProductForm';
import { Badge, Banner, Button, EmptyState, ErrorState, Loading, Money, PageHeader, ProductThumb, Select, Tabs, useToast } from '../../components/ui';
import { CatalogMaintenance } from './CatalogMaintenance';
import { ImportWizard } from './ImportWizard';

interface CatalogPage {
  products: Product[];
  total: number;
  offset: number;
  limit: number;
  categories: string[];
}

interface LibraryListing {
  id: string;
  name: string;
  manufacturer: string;
  model: string;
  sku: string;
  category: string;
  description: string;
  imageUrl: string;
  sourceUrl: string;
  unit: string;
  verifiedAt: string;
  inCatalog: boolean;
  productId: string | null;
}

interface ImportRun {
  id: string;
  name: string;
  status: 'running' | 'completed' | 'partial';
  added: number;
  updated: number;
  batches: number;
  rowCount: number;
  createdAt: string;
  updatedAt: string;
}

type TabId = 'products' | 'library' | 'history';
const PAGE = LIMITS.catalogPageSize;

function useDebounced<T>(value: T, ms = 220) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

export default function Catalog() {
  const ws = useWs();
  const qc = useQueryClient();
  const { run } = useCommand();
  async function setSupplier(p: Product, supplier: string) {
    await run({ type: 'product.source', id: p.id, updatedAt: p.updatedAt, supplier });
    await Promise.all(['catalog', 'catalog-picker', 'co-catalog'].map(key => qc.invalidateQueries({ queryKey: [key] })));
  }
  const [params, setParams] = useSearchParams();
  const [tab, setTab] = useState<TabId>((params.get('tab') as TabId) || 'products');
  useRouteSection(tab);
  const [q, setQ] = useState(params.get('q') ?? '');
  const [category, setCategory] = useState('');
  const [pricing, setPricing] = useState<PricingStatus | ''>((params.get('pricing') as PricingStatus) || '');
  const [offset, setOffset] = useState(0);
  const [editing, setEditing] = useState<Product | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const toast = useToast();
  const dq = useDebounced(q.trim());

  useEffect(() => setOffset(0), [dq, category, pricing]);

  const query = useQuery({
    queryKey: ['catalog', 'page', { q: dq, category, pricing, offset }],
    queryFn: ({ signal }) => {
      const sp = new URLSearchParams({ q: dq, offset: String(offset), limit: String(PAGE) });
      if (category) sp.set('category', category);
      if (pricing) sp.set('pricing', pricing);
      return apiFetch<CatalogPage>(`/api/catalog?${sp}`, { signal });
    },
    placeholderData: keepPreviousData,
  });

  // Deep link: /catalog?focus=<productId> opens the editor for that product.
  const focusId = params.get('focus');
  useEffect(() => {
    if (!focusId) return;
    let cancelled = false;
    apiFetch<Product>(`/api/catalog/products/${encodeURIComponent(focusId)}`)
      .then((p) => {
        if (cancelled) return;
        setEditing(p);
        setFormOpen(true);
      })
      .catch((e) => toast.show({ kind: 'error', message: errorMessage(e) }))
      .finally(() => {
        const next = new URLSearchParams(params);
        next.delete('focus');
        setParams(next, { replace: true });
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusId]);

  const openNew = () => {
    setEditing(null);
    setFormOpen(true);
  };
  const openEdit = (p: Product) => {
    setEditing(p);
    setFormOpen(true);
  };
  const exportCsv = async () => {
    setExporting(true);
    try {
      await downloadFromApi('/api/catalog/export.csv', 'fieldline-catalog.csv');
    } catch (e) {
      toast.show({ kind: 'error', message: errorMessage(e) });
    } finally {
      setExporting(false);
    }
  };

  const data = query.data;
  const categories = data?.categories ?? [];
  const from = data && data.total ? data.offset + 1 : 0;
  const to = data ? Math.min(data.offset + data.products.length, data.total) : 0;

  return (
    <>
      {tab === 'products' && <DirectoryTools label="Search catalog" value={q} setValue={setQ} create={{ label: 'Add product', open: openNew }} />}
      <PageHeader
        title="Catalog"
        sub={`${ws.catalogCount.toLocaleString()} ${ws.catalogCount === 1 ? 'product' : 'products'} in your catalog. Prices in USD. Edits apply to future proposal lines only.`}
        actions={
          <>
            <Button size="s" className="cat-head-btn" icon={<FileUp aria-hidden />} onClick={() => setImportOpen(true)}>
              Import price sheet
            </Button>
            <Button size="s" className="cat-head-btn" icon={<Download aria-hidden />} pending={exporting} onClick={exportCsv}>
              Export CSV
            </Button>
          </>
        }
      />

      <Tabs<TabId>
        label="Catalog sections"
        value={tab}
        onChange={setTab}
        tabs={[
          { id: 'products', label: <><PackageSearch className="max-lg:hidden" aria-hidden /> Products</> },
          {
            id: 'library',
            label: <>
              <BookOpen className="max-lg:hidden" aria-hidden />
              <span><span className="max-lg:sr-only">Manufacturer </span><span className="max-lg:capitalize">library</span></span>
            </>,
          },
          {
            id: 'history',
            label: <>
              <History className="max-lg:hidden" aria-hidden />
              <span><span className="max-lg:sr-only">Import </span><span className="max-lg:capitalize">history</span></span>
            </>,
          },
        ]}
      />

      <div className="cat-panel" role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`}>
        {tab === 'products' && (
          <div className="stack-l">
            {(ws.catalogCount > 0 || !!q || !!category || !!pricing) && (
            <div className="cat-filters">
              <Select aria-label="Category" value={category} onChange={(e) => setCategory(e.target.value)}>
                <option value="">All categories</option>
                {categories.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </Select>
              <Select aria-label="Price status" value={pricing} onChange={(e) => setPricing(e.target.value as PricingStatus | '')}>
                <option value="">Any price status</option>
                {PRICING_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {PRICING_STATUS_LABELS[s]}
                  </option>
                ))}
              </Select>
            </div>

            )}
            {query.isLoading ? (
              <Loading rows={6} label="Loading catalog" />
            ) : query.isError ? (
              <ErrorState error={query.error} onRetry={() => query.refetch()} title="The catalog could not be loaded" />
            ) : data && data.products.length === 0 ? (
              dq || category || pricing ? (
                <EmptyState title="No products match" icon={<Search size={22} />} action={<Button onClick={() => { setQ(''); setCategory(''); setPricing(''); }}>Clear filters</Button>}>
                  Nothing in your catalog matches these filters.
                </EmptyState>
              ) : (
                <EmptyState
                  title="Your catalog is empty"
                  icon={<PackageSearch size={22} />}
                  action={
                    <div className="row">
                      <Button icon={<BookOpen aria-hidden />} onClick={() => setTab('library')}>
                        Browse library
                      </Button>
                    </div>
                  }
                >
                  Add the equipment you sell — with exact device photos — so proposals and agents can use real products and approved prices.
                </EmptyState>
              )
            ) : data ? (
              <div className="card" aria-busy={query.isFetching}>
                <ul className="cat-list" aria-label="Products">
                  {data.products.map((p) => (
                    <li key={p.id} className="cat-row">
                      <ProductThumb src={p.imageUrl} alt={p.name} />
                      <div className="cat-main">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <KitButton surface="record" type="button" className="min-w-0" title={p.name} onClick={() => openEdit(p)}>
                            <span className="line-clamp-2 [overflow-wrap:anywhere]">{p.name}</span>
                          </KitButton>
                          <ProductPageLink name={p.name} url={p.sourceUrl} />
                        </div>
                        <div className="cat-meta">
                          {[p.manufacturer, p.model && p.model !== p.name ? p.model : p.sku !== p.name ? p.sku : ''].filter(Boolean).join(' · ')}
                          {p.category && <span className="cat-chip">{p.category}</span>}
                        </div>
                      </div>
                      <div className="cat-supplier">
                        <span className="xs muted">Supplier</span>
                        <CatalogSupplier name={p.name} value={p.supplier} save={isClientSupplied(p) ? undefined : supplier => setSupplier(p, supplier)} />
                      </div>
                      <div className="cat-price">
                        <div className="xs muted num cat-labor">{productLabor(p, p.laborHours).label}</div>
                        <div className="num cat-sell">
                          {isPricePerQuote(p) ? 'Per quote' : isClientSupplied(p) ? 'Client supplied' : p.pricingStatus === 'needs_price' ? <span className="muted">—</span> : <Money cents={p.priceCents} />}
                        </div>
                        <div className="xs muted num">
                          cost <Money cents={p.costCents} />
                        </div>
                      </div>
                      <div className="cat-status">
                        {isPricePerQuote(p) ? <Badge plain>Per quote</Badge> : isClientSupplied(p) ? <Badge plain>Client supplied</Badge> : <PricingBadge status={p.pricingStatus} />}
                        {!p.taxable && <Badge plain>Tax exempt</Badge>}
                        {!p.imageUrl && <Badge plain>No photo</Badge>}
                      </div>
                      <Button size="s" variant="ghost" iconOnly aria-label={`Edit ${p.name}`} icon={<EditIcon />} onClick={() => openEdit(p)} />
                    </li>
                  ))}
                </ul>
                <div className="card-foot row-between">
                  <span className="small muted num">
                    {from.toLocaleString()}–{to.toLocaleString()} of {data.total.toLocaleString()}
                  </span>
                  <div className="row">
                    <Button size="s" icon={<ChevronLeft aria-hidden />} disabled={offset === 0 || query.isFetching} onClick={() => setOffset(Math.max(0, offset - PAGE))}>
                      Previous
                    </Button>
                    <Button size="s" disabled={offset + PAGE >= data.total || query.isFetching} onClick={() => setOffset(offset + PAGE)}>
                      Next <ChevronRight aria-hidden />
                    </Button>
                  </div>
                </div>
              </div>
            ) : null}
            <div className="row small muted">
              <FileDown size={14} aria-hidden />
              <a
                href="/api/proposals/catalog/template.csv"
                onClick={(e) => {
                  e.preventDefault();
                  void downloadFromApi('/api/catalog/template.csv', 'fieldline-price-sheet-template.csv').catch((err) => toast.show({ kind: 'error', message: errorMessage(err) }));
                }}
              >
                Download a blank price-sheet template (CSV)
              </a>
            </div>
          </div>
        )}

        {tab === 'library' && <LibraryPanel />}
        {tab === 'history' && <><CatalogMaintenance /><ImportHistory /></>}
      </div>

      <ProductForm open={formOpen} onOpenChange={setFormOpen} product={editing} categories={categories} />
      <ImportWizard open={importOpen} onOpenChange={setImportOpen} />
    </>
  );
}

function LibraryPanel() {
  const qc = useQueryClient();
  const toast = useToast();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [pending, setPending] = useState(false);
  const lib = useQuery({ queryKey: ['catalog', 'library'], queryFn: ({ signal }) => apiFetch<{ entries: LibraryListing[] }>('/api/catalog/library', { signal }) });
  const entries = lib.data?.entries ?? [];
  const available = useMemo(() => entries.filter((e) => !e.inCatalog), [entries]);

  const add = async () => {
    setPending(true);
    try {
      const res = await apiFetch<{ added: Product[]; skipped: unknown[] }>('/api/catalog/library/add', { method: 'POST', body: { ids: [...selected] } });
      setSelected(new Set());
      await qc.invalidateQueries({ queryKey: ['catalog'] });
      await qc.invalidateQueries({ queryKey: ['workspace'] });
      toast.show({ kind: 'success', message: `${res.added.length} product${res.added.length === 1 ? '' : 's'} added as “Needs price”. Add approved selling prices before agents can use them.` });
    } catch (e) {
      toast.show({ kind: 'error', message: errorMessage(e) });
    } finally {
      setPending(false);
    }
  };

  if (lib.isLoading) return <Loading rows={4} label="Loading library" />;
  if (lib.isError) return <ErrorState error={lib.error} onRetry={() => lib.refetch()} />;
  return (
    <div className="stack-l">
      <Banner kind="info" title="Curated manufacturer records">
        Check manufacturer details and pricing before adding products.
        <details><DisclosureSummary>Sources and limitations</DisclosureSummary>
        Names, model numbers, descriptions and photos come from each manufacturer’s official product page (linked on every card, checked {entries[0]?.verifiedAt ?? 'recently'}). Library items arrive without prices and are marked <strong>Needs price</strong> until you enter an approved selling price. ProTech OS does not sync distributor pricing.
        </details>
      </Banner>
      <div className="row-between">
        <span className="small muted">
          {selected.size} selected · {available.length} not yet in your catalog
        </span>
        <div className="row">
          <Button size="s" variant="ghost" inset="compact" disabled={!available.length} onClick={() => setSelected(new Set(available.map((e) => e.id)))}>
            <span>Select all<span className="max-sm:sr-only"> available</span></span>
          </Button>
          <Button size="s" variant="primary" icon={<Plus aria-hidden />} disabled={!selected.size} pending={pending} onClick={add}>
            Add {selected.size || ''} to catalog
          </Button>
        </div>
      </div>
      <ul className="lib-grid" aria-label="Manufacturer library">
        {entries.map((e) => {
          const checked = selected.has(e.id);
          return (
            <li key={e.id} className={`lib-card card ${checked ? 'is-selected' : ''}`}>
              <div className="lib-photo">{e.imageUrl ? <img src={e.imageUrl} alt={e.name} loading="lazy" referrerPolicy="no-referrer" /> : <ProductThumb alt={e.name} size="l" />}</div>
              <div className="lib-body">
                <div className="eyebrow">{e.manufacturer} · {e.category}</div>
                <h3>{e.name}</h3>
                <div className="lib-foot">
                  {e.inCatalog ? (
                    <Badge tone="success">In catalog</Badge>
                  ) : (
                    <label className="check">
                      <Checkbox
                        checked={checked}
                        onChange={(ev) =>
                          setSelected((s) => {
                            const n = new Set(s);
                            if (ev.target.checked) n.add(e.id);
                            else n.delete(e.id);
                            return n;
                          })
                        }
                      />
                      <span>Select<span className="sr-only"> {e.name}</span></span>
                    </label>
                  )}
                </div>
                <div className="mono xs muted">{e.sku}</div>
                <p className="small muted">{e.description}</p>
                <a className="xs" href={e.sourceUrl} target="_blank" rel="noopener noreferrer">
                  Official product page <ExternalLink size={12} aria-hidden />
                </a>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function ImportHistory() {
  const hist = useQuery({ queryKey: ['catalog', 'imports'], queryFn: ({ signal }) => apiFetch<{ imports: ImportRun[] }>('/api/catalog/imports', { signal }) });
  if (hist.isLoading) return <Loading rows={3} label="Loading import history" />;
  if (hist.isError) return <ErrorState error={hist.error} onRetry={() => hist.refetch()} />;
  const runs = hist.data?.imports ?? [];
  if (!runs.length) {
    return (
      <p className="card card-pad small muted">No imports yet. Completed price sheets show how many products were added and updated.</p>
    );
  }
  return (
    <div className="card">
      <div className="table-wrap">
        <Table layout="directory">
          <thead>
            <tr>
              <th>Import</th>
              <th>Started</th>
              <th>Status</th>
              <th className="r">Added</th>
              <th className="r">Updated</th>
              <th className="r">Batches</th>
            </tr>
          </thead>
          <tbody>
            {runs.map((r) => (
              <tr key={r.id}>
                <td style={{ fontWeight: 650 }}>{r.name}</td>
                <td className="small">{formatInstant(r.createdAt)}</td>
                <td>
                  {r.status === 'completed' ? (
                    <Badge tone="success">Completed</Badge>
                  ) : r.status === 'partial' ? (
                    <Badge tone="danger">Partially imported</Badge>
                  ) : (
                    <Badge tone="signal">Incomplete</Badge>
                  )}
                </td>
                <td className="r num">{r.added.toLocaleString()}</td>
                <td className="r num">{r.updated.toLocaleString()}</td>
                <td className="r num">{r.batches}</td>
              </tr>
            ))}
          </tbody>
        </Table>
      </div>
      <div className="card-foot xs muted">“Partially imported” means a batch failed; batches before it were saved. Re-importing the same sheet updates those products rather than duplicating them.</div>
    </div>
  );
}

