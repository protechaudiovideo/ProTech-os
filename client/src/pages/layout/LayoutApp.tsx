import { AppOpening } from '@/shell/AppOpening';
// Layout (D-49; docs/features/layout.md): plans by job (/layout), a job's plans (/layout/jobs/:coreProjectId), the
// icon key (/layout/icons) and the editor (/layout/plans/:id).
import { lazy, Suspense } from 'react';
import { Redirect, Route, Switch, Router as WouterRouter } from 'wouter';
import { LAYOUT_BASE } from './api';
import HomePage from './HomePage';
import JobPage from './JobPage';
import IconsPage from './IconsPage';

const EditorPage = lazy(() => import('./editor/EditorPage'));

export default function LayoutApp() {
  return (
    <WouterRouter base={LAYOUT_BASE}>
      <Switch>
        <Route path="/" component={HomePage} />
        <Route path="/icons" component={IconsPage} />
        <Route path="/jobs/:coreProjectId">{(p) => <JobPage key={p.coreProjectId} coreProjectId={p.coreProjectId} />}</Route>
        <Route path="/plans/:planId">
          {(p) => <Suspense fallback={<AppOpening />}><EditorPage key={p.planId} planId={p.planId} /></Suspense>}
        </Route>
        <Route><Redirect to="/" replace /></Route>
      </Switch>
    </WouterRouter>
  );
}
