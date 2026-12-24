import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { post } from '@/lib/api';
import { normalizePart, partKey } from '@shared/proposals/catalogIdentity';
import type { QuoteLine } from '@shared/proposals/schemas';

type CatalogUnit = Pick<QuoteLine, 'sku' | 'manufacturer' | 'model'> & { productId: string; unit: string; available?: number };
type Stock = { unit?: string; length?: string; available?: number };

// Match saved line identity before showing current metadata. Only a measured
// sell unit makes quantity a length. A fixed-length cable sold as one does not.
export function quoteStockByLine(lines: QuoteLine[], units: CatalogUnit[]): Map<string, Stock> {
  const products = new Map(units.map((p) => [p.productId, p]));
  const stock = new Map<string, Stock>();
  for (const line of lines) {
    if (!line.productId || line.kind !== 'equipment') continue;
    const p = products.get(line.productId);
    if (
      !p ||
      partKey(line.manufacturer, line.sku) !== partKey(p.manufacturer, p.sku) ||
      normalizePart(line.model) !== normalizePart(p.model)
    )
      continue;
    const unit = p.unit.trim();
    const measured = /^(?:ft\.?|foot|feet|linear (?:ft\.?|foot|feet)|in\.?|inch(?:es)?|yd\.?|yards?|mm|cm|m|meters?|metres?)$/i.test(unit);
    stock.set(line.id, { unit: unit || undefined, length: measured ? `${line.quantity} ${unit}` : undefined, available: p.available });
  }
  return stock;
}

export function useQuoteStock(lines: QuoteLine[], enabled: boolean, includeInventory: boolean): Map<string, Stock> {
  const productIds = useMemo(
    () => (enabled ? [...new Set(lines.flatMap((l) => (l.productId && l.kind === 'equipment' ? [l.productId] : [])))].sort() : []),
    [enabled, lines],
  );
  const query = useQuery({
    queryKey: ['quote-stock', productIds, includeInventory],
    enabled: productIds.length > 0,
    queryFn: () => post<{ result: CatalogUnit[] }>('/api/agent/tools/proposals_quote_stock', { productIds, includeInventory }),
    gcTime: 0,
    refetchOnWindowFocus: true,
    retry: false,
  });
  return useMemo(
    () => (query.data && !query.isError && enabled ? quoteStockByLine(lines, query.data.result) : new Map<string, Stock>()),
    [enabled, lines, query.data, query.isError],
  );
}
