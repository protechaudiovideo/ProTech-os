// Origin Calculator module (Phase 4), the Origin engine of the "Speaker & amp calculator" page (plan 5.11). The app's
// routes now sit under /calculator/origin (old /origin addresses redirect there); loaded when first opened (the PDF
// library is large). The app's "/" sent signed-in people to the Dashboard, so /calculator/origin is it.
import type { ReactNode } from "react";
import { Link, Redirect, Route, Switch } from "wouter";
import { Button } from "@/components/ui/button";
import { OriginLayout, OriginPublicLayout } from "./layout";
import { useOriginAccess } from "./lib/access";
import { originPath } from "./lib/paths";
import Dashboard from "./dashboard";
import ProjectBuilder from "./project-builder";
import DatabasePage from "./database";
import SharedProject from "./shared-project";

/** `header` is the shared calculator title and section menu. */
export default function OriginApp({ header }: { header?: ReactNode }) {
  const { canManage } = useOriginAccess();
  return (
    <OriginLayout header={header}>
      <Switch>
        <Route path={originPath()} component={Dashboard} />
        <Route path={originPath("dashboard")}><Redirect to={originPath()} /></Route>
        <Route path={originPath("project-builder")} component={ProjectBuilder} />
        {canManage && <Route path={originPath("database")} component={DatabasePage} />}
        <Route>
          <MissingCalculatorPage />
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

function MissingCalculatorPage() {
  return (
    <div className="grid justify-items-center gap-3 py-10">
      <p className="text-sm text-muted-foreground" data-testid="text-origin-not-found">Page not found.</p>
      <Button asChild size="sm" variant="outline"><Link href={originPath()}>Open calculator</Link></Button>
    </div>
  );
}
