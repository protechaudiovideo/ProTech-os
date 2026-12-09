// Rack Builder module (the Replit "ProTech Rack Builder" app) inside ProTech OS, ported as it is (D-08):
// the app's own routes and pages under the /rack-builder base path, inside the ProTech OS shell. ProTech OS
// sign-in, user admin and theme replace the app's Clerk pages, landing page and Team page (D-07); its top
// navigation becomes the section tabs in components/app-shell.tsx.
import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Redirect, Route, Switch, useLocation, Router as WouterRouter } from 'wouter';
import { ErrorBoundary } from '@/pages/rackbuilder/components/error-boundary';
import { Protected } from '@/pages/rackbuilder/lib/auth';
import NotFound from '@/pages/rackbuilder/pages/not-found';
import Editor from '@/pages/rackbuilder/pages/editor';
import LibraryPage from '@/pages/rackbuilder/pages/library';
import RequestsPage from '@/pages/rackbuilder/pages/requests';
import ProjectsPage from '@/pages/rackbuilder/pages/projects';
import ProjectDetailPage from '@/pages/rackbuilder/pages/project-detail';
import ProjectRackPage from '@/pages/rackbuilder/pages/project-rack';
import NotificationsPage from '@/pages/rackbuilder/pages/notifications';
import ProposalImportPage from '@/pages/rackbuilder/pages/proposal-import';
import ProposalReviewPage from '@/pages/rackbuilder/pages/proposal-review';
import DToolsCloudImportPage from '@/pages/rackbuilder/pages/dtools-cloud-import';
import StandardsPage from '@/pages/rackbuilder/pages/standards';
import ArrangePage from '@/pages/rackbuilder/pages/arrange';
import './rackbuilder.css';

export const RACKBUILDER_BASE = '/rack-builder';

// The app's own query client (default options), as in its App.tsx.
const queryClient = new QueryClient();

/** The editor pages were full-screen; inside the shell they fill the space under the ProTech OS header. */
function Bare({ children }: { children: ReactNode }) {
  return <div className="rackbuilder-bare -m-4 sm:-m-6 h-[calc(100dvh-3.5rem)] overflow-auto">{children}</div>;
}

const ALL = ['view', 'team', 'admin'] as const;
const EditorRoute = () => <Bare><Protected roles={[...ALL]} bare><Editor /></Protected></Bare>;
const LibraryRoute = () => <Protected roles={[...ALL]}><LibraryPage /></Protected>;
const RequestsRoute = () => <Protected roles={[...ALL]}><RequestsPage /></Protected>;
const ProjectsRoute = () => <Protected roles={[...ALL]}><ProjectsPage /></Protected>;
const ProjectDetailRoute = () => <Protected roles={[...ALL]}><ProjectDetailPage /></Protected>;
const ProjectRackRoute = () => <Bare><Protected roles={[...ALL]} bare><ProjectRackPage /></Protected></Bare>;
const ImportRoute = () => <Protected roles={[...ALL]}><ProposalImportPage /></Protected>;
const CloudImportRoute = () => <Protected roles={[...ALL]}><DToolsCloudImportPage /></Protected>;
const ImportReviewRoute = () => <Protected roles={[...ALL]}><ProposalReviewPage /></Protected>;
const StandardsRoute = () => <Protected roles={[...ALL]}><StandardsPage /></Protected>;
const ArrangeRoute = () => <Protected roles={[...ALL]}><ArrangePage /></Protected>;
const AlertsRoute = () => <Protected roles={['admin']}><NotificationsPage /></Protected>;

function RoutedErrorBoundary({ children }: { children: ReactNode }) {
  const [location] = useLocation();
  return <ErrorBoundary resetKey={location}>{children}</ErrorBoundary>;
}

export default function RackBuilderApp() {
  return (
    <div className="rackbuilder-app">
      <QueryClientProvider client={queryClient}>
        <WouterRouter base={RACKBUILDER_BASE}>
          <RoutedErrorBoundary>
            <Switch>
              {/* Signed-in users went straight to the editor (RCK-009). */}
              <Route path="/"><Redirect to="/editor" /></Route>
              <Route path="/editor" component={EditorRoute} />
              <Route path="/library" component={LibraryRoute} />
              <Route path="/requests" component={RequestsRoute} />
              <Route path="/projects" component={ProjectsRoute} />
              <Route path="/projects/:pid/racks/:rid" component={ProjectRackRoute} />
              <Route path="/projects/:id" component={ProjectDetailRoute} />
              <Route path="/import" component={ImportRoute} />
              <Route path="/import/dtools-cloud" component={CloudImportRoute} />
              <Route path="/imports/:id" component={ImportReviewRoute} />
              <Route path="/standards" component={StandardsRoute} />
              <Route path="/arrange" component={ArrangeRoute} />
              <Route path="/alerts" component={AlertsRoute} />
              {/* Team management is ProTech OS user admin now. */}
              <Route path="/team"><Redirect to="/editor" /></Route>
              <Route component={NotFound} />
            </Switch>
          </RoutedErrorBoundary>
        </WouterRouter>
      </QueryClientProvider>
    </div>
  );
}
