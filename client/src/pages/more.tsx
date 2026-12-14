// Apps (D-45, D-51, UI-044): the phone OS bar's Apps tab, and where the grid button in front of an app's bar goes.
// Every app the person can open, grouped as the sidebar groups it, each with a line on what it is for, then their own
// pages (notifications, account, the design system) and Sign out. The side panel (swipe in from the right edge)
// shows the same list from anywhere (shell/AppDirectory.tsx). Works on desktop too (/more).
import { useAuth } from '@/hooks/use-auth';
import { PageHeader } from '@/components/ds';
import { AppDirectory } from '@/shell/AppDirectory';

export function MorePage() {
  const { user } = useAuth();
  if (!user) return null;
  return (
    <div className="mx-auto max-w-2xl" data-testid="page-more">
      <PageHeader title="Apps" description={`${user.name} · ${user.role}`} className="mb-2" />
      <AppDirectory variant="page" />
    </div>
  );
}
