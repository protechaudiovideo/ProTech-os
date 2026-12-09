import type { Product } from '@shared/proposals/schemas';

export interface CatalogPageResult {
  products: Product[];
  total: number;
  offset: number;
  limit: number;
  categories?: string[];
}
