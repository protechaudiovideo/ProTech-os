import { Checkbox } from '@/components/ui/checkbox';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { useQuery, keepPreviousData } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Search, Loader2 } from 'lucide-react';
import { type ReactElement, useEffect, useId, useMemo, useState } from 'react';
import type { PendingProduct } from '@shared/estimating';
import type { Product } from '@shared/proposals/schemas';
import { formatCents, parseUsdToCents } from '@shared/proposals/money';
import { LIMITS } from '@shared/proposals/constants';
import { isClientSupplied, isPricePerQuote } from '@shared/proposals/catalogPricing';
import { useIsPhone } from '@/components/ds/use-phone';
import { apiFetch } from '../../lib/api';
import { canAddProduct, productLinePrice } from '../../lib/quoteView';
import { PricingBadge } from '../StatusBadges';
import { Badge, Banner, Button, Dialog, ErrorState, Field, Input, ProductThumb, Select } from '../ui';
import './quote.css';

interface CatalogPage {
  products: Product[];
  total: number;
  offset: number;
  limit: number;
  categories: string[];
}

const PAGE = 40;

function quotePrice(value: string): number | null {
  try {
    const cents = parseUsdToCents(value);
    return cents !== null && cents > 0 && cents <= LIMITS.unitCentsMax ? cents : null;
  } catch {
    return null;
  }
}

export interface ProductPickerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Custom prices belong to the proposal copy only. */
  onPick: (products: Product[], location: string, quantity?: number) => void;
  pending?: PendingProduct;
  defaultLocation?: string;
  /** Existing rooms offered as suggestions. */
  locations?: string[];
  title?: string;
  replacing?: string;
}

function useDebounced<T>(value: T, ms: number) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** Server-side catalog search picker (works with 10,000+ products; never loads the whole catalog). */
export function ProductPicker({ open, onOpenChange, onPick, defaultLocation = '', locations = [], replacing, pending, title = 'Add products from catalog' }: ProductPickerProps) {
  const phone = useIsPhone();
  const single = !!(replacing || pending);
  const [q, setQ] = useState(pending?.sku || pending?.query || '');
  const [quantity, setQuantity] = useState(String(pending?.quantity ?? 1));
  const validQuantity = Number.isInteger(Number(quantity)) && Number(quantity) >= 1 && Number(quantity) <= LIMITS.quantityMax;
  const [category, setCategory] = useState('');
  const [offset, setOffset] = useState(0);
  const [location, setLocation] = useState(defaultLocation);
  const [chosen, setChosen] = useState<Map<string, Product>>(new Map());
  const [quotePrices, setQuotePrices] = useState<Map<string, string>>(new Map());
  const dq = useDebounced(q.trim(), 220);
  const listId = useId();

  useEffect(() => {
    if (open) {
      setLocation(defaultLocation);
      setChosen(new Map());
      setQuotePrices(new Map());
    }
  }, [open, defaultLocation]);
  useEffect(() => setOffset(0), [dq, category]);

  const query = useQuery({
    queryKey: ['catalog-picker', dq, category, offset],
    queryFn: ({ signal }) =>
      apiFetch<CatalogPage>(`/api/catalog?q=${encodeURIComponent(dq)}&category=${encodeURIComponent(category)}&offset=${offset}&limit=${PAGE}`, { signal }),
    enabled: open,
    placeholderData: keepPreviousData,
    staleTime: pending ? 0 : 10_000,
  });

  const data = query.data;
  const toggle = (p: Product) => {
    setChosen((m) => {
      if (single) return new Map([[p.id,p]]);
      const next = new Map(m);
      if (next.has(p.id)) next.delete(p.id);
      else next.set(p.id, p);
      return next;
    });
  };
  const isChosen = (p: Product) => pending ? chosen.get(p.id) === p : chosen.has(p.id);
  const results = (list: ReactElement) => single ? (
    <RadioGroup asChild className="block gap-0" name={listId} value={data?.products.find(isChosen)?.id ?? ''}
      onValueChange={id => {
        const product = data?.products.find(p => p.id === id);
        if (product) toggle(product);
      }}>
      {list}
    </RadioGroup>
  ) : list;
  const chosenList = useMemo(() => [...chosen.values()].map(p =>
    isPricePerQuote(p) ? { ...p, priceCents: quotePrice(quotePrices.get(p.id) ?? '') ?? 0 } : p
  ), [chosen, quotePrices]);
  // Recheck the selected row when the catalog refreshes after staff edit a price in another tab.
  const staleMatch = !!pending && (query.isFetching || query.isError || q.trim() !== dq || !data?.products.includes(chosenList[0]));
  const missingPrice = chosenList.find(p => isPricePerQuote(p) && !p.priceCents);
  const from = data && data.total ? data.offset + 1 : 0;
  const to = data ? Math.min(data.offset + data.products.length, data.total) : 0;

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      wide
      focusTitle={!!pending}
      pinnedHeader={!!pending}
      title={replacing ? 'Replace '+replacing : title}
      description={pending ? 'Choose a product with an approved price. Check the quantity and room before adding it.' :
        'Prices shown include the UniFi markup where applicable. Later catalog edits will not change these proposal lines.'}
      footer={
        <>
          <div className="grow small muted" aria-live="polite">
            {pending ? chosenList[0]?.name || 'Select a product' : missingPrice ? `Enter a unit price for ${missingPrice.name}` :
              chosen.size ? `${chosen.size} selected${location.trim() ? ` → ${location.trim()}` : ' (no room yet)'}` : replacing?'Select a replacement':'Select one or more products'}
          </div>
          <Button onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button
            variant="primary"
            disabled={!chosen.size || !!missingPrice || staleMatch || (!!pending && !validQuantity)}
            onClick={() => {
              if (missingPrice) return;
              onPick(chosenList, location.trim(), pending ? Number(quantity) : undefined);
              onOpenChange(false);
            }}
          >
            {pending ? 'Add to proposal' : replacing ? 'Replace item' : <>Add {chosen.size || ''} {chosen.size === 1 ? 'item' : 'items'}</>}
          </Button>
        </>
      }
    >
      <div className="stack">
        {!(data?.total === 0 && !q && !dq && !category && !chosen.size) && (
        <div className={pending ? 'picker-controls picker-match' : 'picker-controls'}>
          <div className="field grow">
            <label htmlFor={`${listId}-q`} className="sr-only">
              Search catalog
            </label>
            <div className="input-affix">
              <span className="affix" aria-hidden>
                {query.isFetching ? <Loader2 size={14} className="spin" /> : <Search size={14} />}
              </span>
              <Input id={`${listId}-q`} placeholder="Search your catalog…" value={q} onChange={(e) => {
                setQ(e.target.value);
                if (pending) setChosen(new Map());
              }} autoFocus={!pending || !phone} />
            </div>
          </div>
          {pending ? (
            <Field label="Quantity" error={validQuantity ? undefined : 'Enter a whole number from 1 to ' + LIMITS.quantityMax + '.'}>
              {p => <Input {...p} type="number" inputMode="numeric" min={1} max={LIMITS.quantityMax} value={quantity} onChange={e => setQuantity(e.target.value)} />}
            </Field>
          ) : <Field label="Category" className="picker-cat">
            {(p) => (
              <Select {...p} value={category} onChange={(e) => setCategory(e.target.value)}>
                <option value="">All categories</option>
                {(data?.categories ?? []).map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </Select>
            )}
          </Field>}
          <Field label="Destination room" className="picker-room">
            {(p) => (
              <>
                <Input {...p} list={`${listId}-rooms`} value={location} placeholder="e.g. Living room" onChange={(e) => setLocation(e.target.value)} maxLength={100} />
                <datalist id={`${listId}-rooms`}>
                  {locations.map((l) => (
                    <option key={l} value={l} />
                  ))}
                </datalist>
              </>
            )}
          </Field>
        </div>

        )}
        {query.isError ? (
          <ErrorState error={query.error} onRetry={() => query.refetch()} title="The catalog could not be searched" />
        ) : !data ? (
          <div className="skeleton" style={{ height: 240 }} aria-busy="true" />
        ) : data.products.length === 0 ? (
          <Banner kind="info" title={dq || category ? 'No matching products' : 'Your catalog is empty'}>
            {dq || category ? 'Try a different search or category.' : <>Add products before choosing equipment. <a href="/proposals/catalog" target="_blank" rel="noopener noreferrer">Open catalog in a new tab</a></>}
          </Banner>
        ) : (
          results(<ul className="picker-list" aria-label="Catalog results">
            {data.products.map((p) => {
              const custom = isPricePerQuote(p);
              const draft = quotePrices.get(p.id) ?? '';
              const price = custom ? quotePrice(draft) : productLinePrice(p);
              const checked = isChosen(p);
              const allowed = pending
                ? p.pricingStatus === 'verified' && !custom && !isClientSupplied(p) && price !== null && price > 0 && price <= LIMITS.unitCentsMax
                : custom ? checked || price !== null : canAddProduct(p);
              return (
                <li key={p.id} className={`picker-item ${checked ? 'is-checked' : ''} ${allowed ? '' : 'is-blocked'}`}>
                  <label className="picker-label">
                    {single
                      ? <RadioGroupItem value={p.id} disabled={!allowed} aria-describedby={allowed ? undefined : `${p.id}-why`} />
                      : <Checkbox checked={checked} disabled={!allowed} onChange={() => toggle(p)} aria-describedby={allowed ? undefined : `${p.id}-why`} />}
                    <ProductThumb src={p.imageUrl} alt={p.name} />
                    <span className="grow" style={{ minWidth: 0 }}>
                      <span className="picker-name truncate">{p.name}</span>
                      {p.category && <span className="picker-sub truncate">{p.category}</span>}
                      {!allowed && (
                        <span className="picker-why" id={`${p.id}-why`}>
                          {pending ? 'An approved catalog price is required.' : custom ? 'Enter a price below to select this item.'
                            : price === null ? 'Add a UniFi unit cost in Catalog before adding this item.'
                            : p.pricingStatus === 'needs_price' ? 'Approve the selling price in Catalog before adding this item.'
                            : 'The marked-up price exceeds the unit price limit.'}
                        </span>
                      )}
                    </span>
                    <span className="picker-price">
                      <span className="money">{allowed && price !== null ? formatCents(price) : '—'}</span>
                      {custom ? <Badge plain>Per quote</Badge> : isClientSupplied(p) ? <Badge plain>Client supplied</Badge> : <PricingBadge status={p.pricingStatus} />}
                    </span>
                  </label>
                  {custom && !pending && (
                    <div style={{ padding: '0 12px 10px' }}>
                      <Field label="Unit price for this proposal (USD)" error={(draft || checked) && price === null ? 'Enter a positive amount with up to two decimal places.' : undefined}>
                        {props => (
                          <Input {...props} aria-label={`Unit price for ${p.name}`} inputMode="decimal" placeholder="0.00" value={draft}
                            onChange={e => {
                              const value = e.target.value;
                              setQuotePrices(prev => new Map(prev).set(p.id, value));
                            }} />
                        )}
                      </Field>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>)
        )}

        {data && data.total > 0 && (
          <div className="row-between small muted">
            <span>
              Showing {from}–{to} of {data.total.toLocaleString()}
            </span>
            <span className="row">
              <Button size="s" icon={<ChevronLeft aria-hidden />} disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>
                Previous
              </Button>
              <Button size="s" disabled={to >= data.total} onClick={() => setOffset(offset + PAGE)}>
                Next <ChevronRight aria-hidden />
              </Button>
            </span>
          </div>
        )}
        {chosenList.some((p) => p.pricingStatus === 'sample') && (
          <Banner kind="test">Some selected products carry fictional sample prices. Replace them with approved prices before presenting.</Banner>
        )}
      </div>
    </Dialog>
  );
}
