// Mission Control module (the Replit "Mission Control" app) inside ProTech OS, at /mission-control. The app had one
// page, the inbox; it keeps its own phone and TV layout here (MC-041, MC-042). People with Mission Control manage also
// get a Settings tab for the TV / wall-screen device links (D-30b). A device screen gets the inbox alone, full window,
// with no ProTech OS shell (`MissionControlScreen`).
import { Link, useLocation } from 'wouter';
import { Inbox as InboxIcon, Settings } from 'lucide-react';
import { useAuth } from '@/hooks/use-auth';
import { cn } from '@/lib/utils';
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
  const settings = location === `${MISSION_CONTROL_BASE}/settings`;
  const inbox = location === MISSION_CONTROL_BASE || location === `${MISSION_CONTROL_BASE}/`;

  if (!inbox && !(settings && manage)) return <NotFoundPage />;
  return (
    <ErrorBoundary resetKey={location}>
      {/* The dashboard fills the shell under its 3.5rem header, edge to edge. */}
      <div className={cn('-m-4 flex flex-col sm:-m-6', inbox && 'min-h-[calc(100dvh-3.5rem)] lg:h-[calc(100dvh-3.5rem)]')}>
        {manage && (
          <nav className="flex shrink-0 items-center gap-1 overflow-x-auto border-b px-2 sm:px-4" aria-label="Mission Control sections">
            {[
              { title: 'Inbox', url: MISSION_CONTROL_BASE, icon: InboxIcon, active: inbox },
              { title: 'Settings', url: `${MISSION_CONTROL_BASE}/settings`, icon: Settings, active: settings },
            ].map((item) => (
              <Link
                key={item.title}
                href={item.url}
                data-testid={`link-mc-${item.title.toLowerCase()}`}
                className={cn(
                  'flex items-center gap-2 whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-medium',
                  item.active ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground',
                )}
              >
                <item.icon className="h-4 w-4" />
                {item.title}
              </Link>
            ))}
          </nav>
        )}
        {inbox ? <Inbox /> : <div className="p-4 sm:p-6"><MissionControlSettings /></div>}
      </div>
    </ErrorBoundary>
  );
}

/** A device screen (D-30b): Mission Control alone, filling the window like the app on a TV. */
export function MissionControlScreen() {
  return (
    <ErrorBoundary resetKey="screen">
      <Inbox standalone />
    </ErrorBoundary>
  );
}
