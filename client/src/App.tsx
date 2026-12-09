import { Redirect, Route, Switch, useLocation } from 'wouter';
import { QueryClientProvider } from '@tanstack/react-query';
import { TooltipProvider } from '@/components/ui/tooltip';
import { Toaster } from '@/components/ui/toaster';
import { queryClient } from '@/lib/queryClient';
import { useAuth } from '@/hooks/use-auth';
import { AppShell } from '@/shell/AppShell';
import { AccountLinkPage, LoginPage, SetupPage } from '@/pages/auth';
import { AccountPage, HomePage, ModulePage, NotFoundPage, NotificationsPage } from '@/pages/main';
import { UsersPage } from '@/pages/admin/users';
import { RolesPage } from '@/pages/admin/roles';
import { TokensPage } from '@/pages/admin/tokens';

function Routes() {
  const { data, user, isLoading, error } = useAuth();
  const [location] = useLocation();

  if (error && !data) {
    return (
      <div className="flex min-h-svh items-center justify-center p-6 text-center">
        <div className="max-w-sm space-y-2">
          <img src="/brand/protech-logo-trim.png" alt="ProTech Audio & Video" className="mx-auto mb-4 h-12 w-auto" />
          <p className="font-medium" data-testid="text-unavailable">ProTech OS is not available right now.</p>
          <p className="text-sm text-muted-foreground">{error.message}</p>
        </div>
      </div>
    );
  }
  if (isLoading || !data) return <div className="flex min-h-svh items-center justify-center text-sm text-muted-foreground">Loading…</div>;

  const linkMatch = /^\/account\/([A-Za-z0-9_-]{20,})$/.exec(location);
  if (linkMatch) return <AccountLinkPage token={linkMatch[1]!} />;

  if (!user) {
    if (data.needsSetup) return location === '/setup' ? <SetupPage /> : <Redirect to="/setup" />;
    return location === '/login' ? <LoginPage /> : <Redirect to="/login" />;
  }

  return (
    <AppShell>
      <Switch>
        <Route path="/" component={HomePage} />
        <Route path="/login"><Redirect to="/" /></Route>
        <Route path="/setup"><Redirect to="/" /></Route>
        <Route path="/m/:key">{(p) => <ModulePage moduleKey={p.key} />}</Route>
        <Route path="/notifications" component={NotificationsPage} />
        <Route path="/account" component={AccountPage} />
        {user.isAdmin && <Route path="/admin/users" component={UsersPage} />}
        {user.isAdmin && <Route path="/admin/roles" component={RolesPage} />}
        {user.isAdmin && <Route path="/admin/tokens" component={TokensPage} />}
        <Route component={NotFoundPage} />
      </Switch>
    </AppShell>
  );
}

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <Routes />
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>
  );
}
