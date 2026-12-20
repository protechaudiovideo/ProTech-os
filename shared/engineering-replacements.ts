/** Internal comparison only. No internal cost, margin or customer documents. */
export interface ReplacementSide {
  productId: string;
  name: string;
  manufacturer: string;
  model: string;
  sku: string;
  description: string;
  /** Unit sell price and installation time per unit. */
  priceCents: number;
  laborHours: number;
  /** Labor and grand total across the whole proposal. */
  laborCents: number;
  totalCents: number;
}

export interface ReplacementPreview {
  id: string;
  lineId: string;
  findingIds: string[];
  room: string;
  quantity: number;
  before: ReplacementSide;
  after: ReplacementSide;
  reasons: string[];
  checks: string[];
  cautions: string[];
}
