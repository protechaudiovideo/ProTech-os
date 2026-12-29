import { LayoutRow } from '@/components/ui/layout-stack';
import { SearchField } from '@/components/ui/search-field';
import { SuggestionMenu, SuggestionLabel, SuggestionOption, navigateSuggestions } from '@/components/ui/suggestion-menu';
import { useQuery } from '@tanstack/react-query';
import { LIMITS } from '@shared/proposals/constants';
import { BookOpen, PackagePlus } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { isPricePerQuote } from '@shared/proposals/catalogPricing';
import { formatCents } from '@shared/proposals/money';
import type { Product } from '@shared/proposals/schemas';
import { apiFetch } from '../../lib/api';
import { canAddProduct, productLinePrice } from '../../lib/quoteView';
import { Button, ProductThumb } from '../ui';

/** Quick-add uses the same eligibility and price rules as the full picker. */
export function CatalogBar({ room, disabled, hidden, onAdd, onBrowse, onOneTime }: { hidden: boolean; room: string; disabled: boolean; onAdd: (p: Product) => void; onBrowse: () => void; onOneTime: (name: string) => void }) {
  const id = useId();
  const [value, setValue] = useState('');
  const [term, setTerm] = useState('');
  const [index, setIndex] = useState(0);
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    const timeout = setTimeout(() => setTerm(value.trim()), 200);
    return () => clearTimeout(timeout);
  }, [value]);
  const open = !hidden && focused && !!value.trim() && !disabled;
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
      setFocused(false);
      onBrowse();
      return;
    }
    onAdd(p);
    setValue('');
    setIndex(0);
  };
  const oneTime = !loading && query.isSuccess && !results.length && !!term && term.length <= LIMITS.name;
  const choose = (i: number) => {
    if (results[i]) return add(results[i]);
    if (!oneTime) return;
    onOneTime(term);
    setFocused(false);
    setValue('');
    setIndex(0);
  };
  const activeId = open && (results[index] || oneTime) ? id + index : undefined;
  // Keep a partially typed product lookup when switching to the line filter.
  if (hidden) return null;
  const field = (
    <LayoutRow className="le-catalog" wrap={false}>
      <SearchField
        className="flex-1"
        role="combobox"
        label="Find a product to add"
        aria-busy={open && loading}
        aria-controls={open ? id : undefined}
        aria-expanded={open}
        aria-autocomplete="list"
        aria-activedescendant={activeId}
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
          if (e.nativeEvent.isComposing) return;
          if (e.key === 'Escape') {
            setValue('');
            return;
          }
          if (e.key === 'Tab') setFocused(false);
          if (open) navigateSuggestions(e, index, oneTime ? 1 : results.length, setIndex, choose);
        }}
      />
      <Button size="s" inset="compact" icon={<BookOpen aria-hidden />} aria-label="Add from catalog" onClick={() => { setFocused(false); onBrowse(); }} disabled={disabled}>
        Catalog
      </Button>
    </LayoutRow>
  );
  return (
    <SuggestionMenu anchor={field} open={open} onDismiss={() => setFocused(false)}
      id={id} label="Matching products" activeId={activeId}>
      <SuggestionLabel>
        {loading ? 'Searching…' : query.isError ? 'Catalog unavailable. Try again.'
          : !results.length ? 'No matches in the catalog' : room ? 'Add to ' + room : 'Add to quote'}
      </SuggestionLabel>
      {oneTime && (
        <SuggestionOption id={id + 0} active onClick={() => choose(0)}
          leading={<PackagePlus aria-hidden />} detail="Only on this proposal">
          Add as a one-time item
        </SuggestionOption>
      )}
      {results.map((p, i) => (
        <SuggestionOption key={p.id} id={id + i} active={index === i}
          onMouseMove={() => { if (i !== index) setIndex(i); }} onClick={() => add(p)}
          leading={<ProductThumb src={p.imageUrl} alt="" />} detail={p.sku}
          trailing={!isPricePerQuote(p) && canAddProduct(p) ? formatCents(productLinePrice(p)!) : 'Review price'}>
          {p.name}
        </SuggestionOption>
      ))}
    </SuggestionMenu>
  );
}
