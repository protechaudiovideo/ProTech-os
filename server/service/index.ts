// The service desk (plan 5.8; docs/features/money-service.md, SVC-xxx): tickets, client sites and equipment,
// service plans. Registers its MCP tools and exports the seams the lead wires (approvals inbox).
import './tools';
import './personal-calls';
import './guide-tools';

export { serviceRoutes } from './routes';
export {
  requestServiceBillingApproval, setServiceBillingApprovalHandler, decideServiceBilling,
  requestPlanRenewalApproval, setPlanRenewalApprovalHandler, decidePlanRenewal,
} from './approvals';
export { createTicket } from './tickets';
