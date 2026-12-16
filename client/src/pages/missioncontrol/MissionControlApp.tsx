// Mission Control module (the Replit "Mission Control" app) inside ProTech OS, at /mission-control. Its own inbox
// inside the shell was removed (cut list A5, Ben Dec 14 2026): every GrokBot question is mirrored into the main Inbox
// (server/inbox/missioncontrol.ts) and answered there. What stays:
//  - people with Mission Control manage get the Screens page here (TV / wall-screen device links, D-30b); the old
//    /mission-control/settings address shows the same page;
//  - everyone else with Mission Control goes to the Inbox;
//  - a device screen gets the TV dashboard alone, full window, with no ProTech OS shell (`MissionControlScreen`).
import { Redirect, useLocation } from 'wouter';
import { useAuth } from '@/hooks/use-auth';
import { NotFoundPage } from '../main';
import Inbox from './inbox';
import MissionControlSettings from './settings';
import { ErrorBoundary } from './components/error-boundary';
import './missioncontrol.css';

export const MISSION_CONTROL_BASE = '/mission-control';

export default function MissionControlApp() {
  const [location] = useLocation();
  const { user } = useAuth();
  const manage = user?.access.missioncontrol === 'manage';
  const known = [MISSION_CONTROL_BASE, `${MISSION_CONTROL_BASE}/`, `${MISSION_CONTROL_BASE}/settings`].includes(location);

  if (!known) return <NotFoundPage />;
  if (!manage) return <Redirect to="/inbox" />;
  return (
    <ErrorBoundary resetKey={location}>
      <MissionControlSettings />
    </ErrorBoundary>
  );
}

/** A device screen (D-30b): Mission Control alone, filling the window like the app on a TV. */
export function MissionControlScreen() {
  return (
    <ErrorBoundary resetKey="screen">
      <Inbox />
    </ErrorBoundary>
  );
}
