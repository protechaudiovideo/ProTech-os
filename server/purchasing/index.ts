// Purchasing module (plan 5.4; docs/features/purchasing.md). Importing this registers its MCP tools, scheduled
// jobs and the job summary's "orders" count.
import './tools';
import './return-tools';
import './watch';
import './lifecycle-wiring';

import { Router } from 'express';
import type { Db } from '../db';
import { purchasingRoutes as purchasingBoard } from './routes';
import { scopePurchaseEvidence } from './views';
import { checkoutRoutes } from './checkout';

export function purchasingRoutes(db:Db) {
  return Router().use(scopePurchaseEvidence(db)).use(checkoutRoutes(db)).use(purchasingBoard(db));
}
export { neededRoutes, purchasingWebhookRoutes } from './routes';
export { requestPurchaseApproval, decidePurchaseApproval, prepareOrders } from './orders';
export { createPurchaseRequest } from './requests';
export { purchasingToday, checkInstallDateMoves } from './watch';
export { isDepositCleared } from './requests';
