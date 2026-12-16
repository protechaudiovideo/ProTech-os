// Account Balances module (the Replit "Acount Balances" app, rebuilt to work: D-33) inside ProTech OS:
//   /balances                       the dashboard (web/pages/home.tsx)
//   /balances/invoices/:siteId      open invoices and the Pay dialog (web/pages/invoices.tsx)
// ProTech OS's login, header and light/dark theme replace the app's dark-only page. Banks (Plaid) and Rocket Money
// are not built (D-33).
import { Route, Switch, Router as WouterRouter } from 'wouter';
import Home from './home';
import InvoicesPage from './invoices';
import NotFound from './not-found';

export const BALANCES_BASE = '/balances';

export default function BalancesApp() {
  return (
    <div className="-m-4 sm:-m-6" data-testid="balances-app">
      <WouterRouter base={BALANCES_BASE}>
        <Switch>
          <Route path="/" component={Home} />
          <Route path="/invoices/:siteId" component={InvoicesPage} />
          <Route component={NotFound} />
        </Switch>
      </WouterRouter>
    </div>
  );
}
