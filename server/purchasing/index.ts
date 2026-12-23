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
import { requireModule } from '../access/middleware';
import { confirmForCurrentJob } from './confirmations';
import { editRequestVendor } from './request-vendor';

export function purchasingRoutes(db:Db) {
  const routes = Router().use(scopePurchaseEvidence(db)).use(checkoutRoutes(db));
  // @mcp skip A person confirms acceptance. Only a signed-in admin may confirm payment.
  routes.post('/jobs/:projectId/flags', requireModule('purchasing', 'edit'), confirmForCurrentJob(db, purchasingBoard));
  // @mcp purchasing_request_vendor
  routes.patch('/requests/:id', requireModule('purchasing', 'edit'), editRequestVendor(db));
  return routes.use(purchasingBoard(db));
}
export { neededRoutes, purchasingWebhookRoutes } from './routes';
export { requestPurchaseApproval, decidePurchaseApproval, prepareOrders } from './orders';
export { createPurchaseRequest } from './requests';
export { purchasingToday, checkInstallDateMoves } from './watch';
export { isDepositCleared } from './requests';
