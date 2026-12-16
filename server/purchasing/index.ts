// Purchasing module (plan 5.4; docs/features/purchasing.md). Importing this registers its MCP tools, scheduled
// jobs and the job summary's "orders" count.
import './tools';
import './return-tools';
import './watch';
import './lifecycle-wiring';

export { purchasingRoutes, neededRoutes, purchasingWebhookRoutes } from './routes';
export { requestPurchaseApproval, decidePurchaseApproval, prepareOrders } from './orders';
export { createPurchaseRequest } from './requests';
export { purchasingToday, checkInstallDateMoves } from './watch';
export { isDepositCleared } from './requests';
