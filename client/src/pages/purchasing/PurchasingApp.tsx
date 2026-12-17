// Purchasing (plan 5.4; docs/features/purchasing.md): To order, Orders (board and detail), Returns, Vendor inbox,
// and for admins the Payment run and Settings. ProTech OS prepares orders; GrokBot places them (D-37).
import { Redirect, Route, Switch } from 'wouter';
import { useAuth } from '@/hooks/use-auth';
import { NotFoundPage } from '../main';
import { ToOrderPage } from './to-order';
import { LedgerPage } from './ledger';
import { OrderDetailPage, OrdersPage } from './orders';
import { InboxPage, PaymentRunPage, SettingsPage } from './more';

export default function PurchasingApp() {
  const { user } = useAuth();
  return (
    <Switch>
      <Route path="/purchasing" component={ToOrderPage} />
      <Route path="/purchasing/ledger" component={LedgerPage} />
      <Route path="/purchasing/orders" component={OrdersPage} />
      <Route path="/purchasing/orders/:id">{(p) => <OrderDetailPage key={p.id} id={p.id} />}</Route>
      <Route path="/purchasing/returns"><Redirect to="/protrack/returns" /></Route>
      <Route path="/purchasing/returns/:id">{(p) => <Redirect to={`/protrack/returns/${encodeURIComponent(p.id)}`} />}</Route>
      <Route path="/purchasing/inbox" component={InboxPage} />
      {user?.isAdmin && <Route path="/purchasing/payment-run" component={PaymentRunPage} />}
      {user?.isAdmin && <Route path="/purchasing/settings" component={SettingsPage} />}
      <Route component={NotFoundPage} />
    </Switch>
  );
}
