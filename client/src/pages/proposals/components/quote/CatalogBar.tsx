import { Button as KitButton } from '@/components/ui/button';
import { useQuery } from '@tanstack/react-query';
import { Loader2, Plus, Search } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { isPricePerQuote } from '@shared/proposals/catalogPricing';
import { formatCents } from '@shared/proposals/money';
import type { Product } from '@shared/proposals/schemas';
import { apiFetch } from '../../lib/api';
import { canAddProduct, productLinePrice } from '../../lib/quoteView';
import { Button, Input, ProductThumb } from '../ui';
import { menuSurfaceClass } from '@/components/ui/kit-styles';
import { cn } from '@/lib/utils';

/** Quick-add uses the same eligibility and price rules as the full picker. */
export function CatalogBar({ room, disabled, onAdd, onBrowse }: { room: string; disabled: boolean; onAdd: (p: Product) => void; onBrowse: () => void }) {
  const id = useId();
  const [value, setValue] = useState('');
  const [term, setTerm] = useState('');
  const [index, setIndex] = useState(0);
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    const timeout = setTimeout(() => setTerm(value.trim()), 200);
    return () => clearTimeout(timeout);
  }, [value]);
  const open = focused && !!value.trim() && !disabled;
  const query = useQuery({
    queryKey: ['catalog-picker', term, '', 0, 6],
    queryFn: ({ signal }) => apiFetch<{ products: Product[] }>(`/api/catalog?q=${encodeURIComponent(term)}&offset=0&limit=6`, { signal }),
    enabled: open && !!term && term === value.trim(),
    staleTime: 10_000,
  });
  const loading = term !== value.trim() || query.isPending;
  const results = loading ? [] : (query.data?.products ?? []);
  const add = (p: Product) => {
    if (isPricePerQuote(p) || !canAddProduct(p)) {
      onBrowse();
      return;
    }
    onAdd(p);
    setValue('');
    setIndex(0);
  };
  return (
    <div
      className="le-catalog"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setFocused(false);
      }}
    >
      <span aria-hidden className="pointer-events-none absolute left-3 z-10 text-ink-muted">
        {open && loading ? <Loader2 size={16} className="spin" /> : <Plus size={16} />}
      </span>
      <Input
        leadingIconInset className="flex-1"
        role="combobox"
        aria-label="Find a product to add"
        aria-controls={open ? id : undefined}
        aria-expanded={open}
        aria-autocomplete="list"
        aria-activedescendant={open && results[index] ? id + index : undefined}
        value={value}
        disabled={disabled}
        placeholder="Find a product"
        title="Add products by name, brand or SKU"
        onFocus={() => setFocused(true)}
        onChange={(e) => {
          setValue(e.target.value);
          setIndex(0);
          setFocused(true);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            setValue('');
            return;
          }
          if (!open || !results.length) return;
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            setIndex((i) => (i + (e.key === 'ArrowUp' ? -1 : 1) + results.length) % results.length);
          } else if (e.key === 'Enter' && results[index]) {
            e.preventDefault();
            add(results[index]);
          }
        }}
      />
      <Button size="s" inset="compact" icon={<Search aria-hidden />} aria-label="Add from catalog" onClick={onBrowse} disabled={disabled}>
        Catalog
      </Button>
      {open && (
        <div id={id} role="listbox" aria-label="Matching products" className={cn(menuSurfaceClass, 'le-results p-1')}>
          <div className="le-result-note">
            {loading
              ? 'Searching…'
              : query.isError
                ? 'Catalog unavailable. Try again.'
                : !results.length
                  ? 'No matches in the catalog'
                  : room
                    ? 'Add to ' + room
                    : 'Add to quote'}
          </div>
          {results.map((p, i) => (
            <KitButton surface="result"
              type="button"
              key={p.id}
              id={id + i}
              role="option"
              className="justify-between"
              data-highlighted={index === i ? '' : undefined}
              aria-selected={index === i}
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => setIndex(i)}
              onClick={() => add(p)}
            >
              <ProductThumb src={p.imageUrl} alt="" />
              <span>
                {p.name}
                <small className="block text-ink-muted">{p.sku}</small>
              </span>
              <span>{!isPricePerQuote(p) && canAddProduct(p) ? formatCents(productLinePrice(p)!) : 'Review price'}</span>
            </KitButton>
          ))}
        </div>
      )}
    </div>
  );
}
