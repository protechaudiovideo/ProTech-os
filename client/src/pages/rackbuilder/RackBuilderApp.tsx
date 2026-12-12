// Rack Builder, rebuilt small (D-42, plan 5.10): racks grouped by job (/rack-builder), a job's racks
// (/rack-builder/jobs/:coreProjectId), the one-screen builder (/rack-builder/racks/:id) and the device list
// (/rack-builder/devices). Links from the old app's screens land on the matching new screen.
import { Redirect, Route, Switch, Router as WouterRouter } from 'wouter';
import HomePage from './HomePage';
import JobPage from './JobPage';
import BuilderPage from './BuilderPage';
import DevicesPage from './DevicesPage';

export const RACKBUILDER_BASE = '/rack-builder';

export default function RackBuilderApp() {
  return (
    <WouterRouter base={RACKBUILDER_BASE}>
      <Switch>
        <Route path="/" component={HomePage} />
        <Route path="/jobs/:coreProjectId">{(p) => <JobPage key={p.coreProjectId} coreProjectId={p.coreProjectId} />}</Route>
        <Route path="/racks/:rackId">{(p) => <BuilderPage key={p.rackId} rackId={p.rackId} />}</Route>
        <Route path="/devices" component={DevicesPage} />
        {/* Old screens (D-42): saved racks open in the new builder; the rest go to the matching page. */}
        <Route path="/projects/:pid/racks/:rid">{(p) => <Redirect to={`/racks/${p.rid}`} replace />}</Route>
        <Route path="/library"><Redirect to="/devices" replace /></Route>
        <Route><Redirect to="/" replace /></Route>
      </Switch>
    </WouterRouter>
  );
}
