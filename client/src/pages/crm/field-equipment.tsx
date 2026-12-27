import { SearchField } from '@/components/ui/search-field';
import { LayoutRow } from '@/components/ui/layout-stack';
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import { formatCents } from '@shared/proposals/money';
import { Button } from '@/components/ui/button';
import { FieldStack } from '@/components/ui/field-stack';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { get } from '@/lib/api';

type Product = { id: string; name: string; sku: string; priceCents: number };
export type Selection = { product: Product; quantity: string };

export function validItem({ quantity }: Selection) {
  return /^\d{1,3}$/.test(quantity) && Number(quantity) > 0;
}

export function FieldEquipment({ jobId, items, onChange }: {
  jobId: string; items: Selection[]; onChange: (items: Selection[]) => void;
}) {
  const [search, setSearch] = useState('');
  const [term, setTerm] = useState('');
  useEffect(() => {
    const timer = window.setTimeout(() => setTerm(search.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [search]);
  const url = `/api/lifecycle/jobs/${jobId}/field-change/products?q=${encodeURIComponent(term)}`;
  const catalog = useQuery({
    queryKey: [url], queryFn: () => get<{ products: Product[] }>(url),
    enabled: term.length >= 2 && term === search.trim(), retry: false, staleTime: 0,
  });
  function update(item: Selection, changes: Partial<Selection>) {
    onChange(items.map(row => row === item ? { ...row, ...changes } : row));
  }
  function add(product: Product) {
    const existing = items.find(row => row.product.id === product.id);
    if (existing) update(existing, { quantity: String(validItem(existing) ? Number(existing.quantity) + 1 : 1) });
    else onChange([...items, { product, quantity: '1' }]);
    setSearch('');
  }
  return (
    <div className="space-y-2">
      <FieldStack>
        <Label htmlFor="field-catalog">Equipment (optional)</Label>
        <SearchField label="Equipment (optional)" id="field-catalog" maxLength={120} placeholder="Search by name, model or SKU" value={search} onChange={e => setSearch(e.target.value)} />
      </FieldStack>
      {search.trim().length >= 2 && (
        <div className="text-sm text-muted-foreground" aria-live="polite">
          {term !== search.trim() || catalog.isPending ? 'Searching…' : catalog.isError ? 'Unable to search the catalog. Try again.' :
            !catalog.data.products.length ? 'No matches. Try a different model.' :
            <ul className="divide-y rounded-lg border border-line text-ink">
              {catalog.data.products.map(product => (
                <li key={product.id}>
                  <Button disabled={items.length >= 50 || items.some(item => item.product.id === product.id && Number(item.quantity) >= 999)} variant="ghost" inset="compact" className="w-full justify-start whitespace-normal text-left" onClick={() => add(product)}>
                    <Plus className="text-primary" />
                    <span className="min-w-0 flex-1">{product.name}<span className="block text-[13px] font-normal text-muted-foreground">{product.sku}</span></span>
                    <span className="tabular-nums">{formatCents(product.priceCents)}</span>
                  </Button>
                </li>
              ))}
            </ul>
          }
        </div>
      )}
      {items.length >= 50 && <p className="text-[13px] text-muted-foreground">Limit of 50 products per change.</p>}
      {items.map(item => (
        <div key={item.product.id} className="border-t py-2">
          <LayoutRow wrap={false}>
            <div className="min-w-0 flex-1 text-sm font-medium">
              {item.product.name}
              <span className="block text-[13px] font-normal text-muted-foreground">{formatCents(item.product.priceCents)} each</span>
            </div>
            <Label className="flex shrink-0 items-center gap-2 text-[13px]">Qty
              <Input className="w-14 px-2" aria-label={`Quantity for ${item.product.name}`} inputMode="numeric" value={item.quantity} onChange={e => update(item, { quantity: e.target.value })} />
            </Label>
            <Button variant="ghost" size="icon" className="shrink-0" aria-label={`Remove ${item.product.name}`} onClick={() => onChange(items.filter(row => row !== item))}><Trash2 /></Button>
          </LayoutRow>
          {!validItem(item) && <p className="text-[13px] text-destructive">Enter a whole quantity from 1 to 999.</p>}
        </div>
      ))}
    </div>
  );
}
