// Origin Calculator module (Phase 4). The app's routes under /origin; loaded when first opened
// (the PDF library is large). The app's "/" sent signed-in people to the Dashboard, so /origin is it.
import { Redirect, Route, Switch } from "wouter";
import { OriginLayout, OriginPublicLayout } from "./layout";
import { useOriginAccess } from "./lib/access";
import Dashboard from "./dashboard";
import ProjectBuilder from "./project-builder";
import DatabasePage from "./database";
import AnalyticsPage from "./analytics";
import SharedProject from "./shared-project";

export default function OriginApp() {
  const { canManage } = useOriginAccess();
  return (
    <OriginLayout>
      <Switch>
        <Route path="/origin" component={Dashboard} />
        <Route path="/origin/dashboard"><Redirect to="/origin" /></Route>
        <Route path="/origin/project-builder" component={ProjectBuilder} />
        {canManage && <Route path="/origin/database" component={DatabasePage} />}
        {canManage && <Route path="/origin/analytics" component={AnalyticsPage} />}
        <Route>
          <div className="py-20 text-center text-sm text-muted-foreground" data-testid="text-origin-not-found">Page not found.</div>
        </Route>
      </Switch>
    </OriginLayout>
  );
}

export function OriginSharedApp({ token }: { token: string }) {
  return (
    <OriginPublicLayout>
      <SharedProject token={token} />
    </OriginPublicLayout>
  );
}
