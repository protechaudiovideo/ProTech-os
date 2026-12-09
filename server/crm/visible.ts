import { and, isNull } from 'drizzle-orm';
import { customers } from '@shared/schema';

/** Customers shown in lists, search and matching: not folded into another record, not removed. */
export const visibleCustomer = () => and(isNull(customers.mergedIntoId), isNull(customers.removedAt));
