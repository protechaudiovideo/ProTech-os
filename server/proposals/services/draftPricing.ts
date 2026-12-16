import { productLinePrice } from '@shared/proposals/pricing-rules';
import type { Product } from '@shared/proposals/schemas';
import { getDb } from '../../db';
import { getBusinessRule } from '../../rules/store';

// Price suggestions and draft lines from the same trusted inputs, even for older catalog entries.
// Load rules once per batch. Never persist this projection or promote an unapproved product.
export async function draftProductPricing() {
  const rules = await getBusinessRule(getDb(), 'proposalPricing');
  return (product: Product) => product.pricingStatus === 'needs_price' ? null : productLinePrice(product, rules);
}
