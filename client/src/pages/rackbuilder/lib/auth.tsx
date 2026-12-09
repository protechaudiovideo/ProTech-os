// ProTech OS login replaces the app's Clerk sign-in (D-07). The Rack Builder role comes from the server's
// /api/rackbuilder/me: "admin" (module level manage), "team" (edit) or "view" (look only). The API is still
// the real authority; this only chooses what to render, as in the app.
import { createContext, useContext, type ReactNode } from 'react';
import { RotateCcw } from 'lucide-react';
import { getGetMeQueryKey, useGetMe } from '@/pages/rackbuilder/api';
import { AppShell } from '@/pages/rackbuilder/components/app-shell';

export type RackRole = 'view' | 'team' | 'admin';
export type RackUser = { id: string; email: string; role: RackRole };

const MeContext = createContext<RackUser | null>(null);

export function useMe(): RackUser {
  const me = useContext(MeContext);
  if (!me) throw new Error('useMe must be used inside <Protected>');
  return me;
}

/** True for "team" and "admin": the roles that may change Rack Builder data. */
export function useCanEdit(): boolean {
  return useMe().role !== 'view';
}

/** Server role gate (signed-in is guaranteed by the ProTech OS shell). */
export function Protected({ roles, children, bare }: { roles: RackRole[]; children: ReactNode; bare?: boolean }) {
  const me = useGetMe({ query: { queryKey: getGetMeQueryKey(), retry: 1 } });
  if (me.isLoading) return <GateSkeleton />;
  const user = me.data as unknown as RackUser | undefined;
  if (me.isError || !user) {
    const err = me.error as { status?: number; message?: string; data?: { error?: string } } | null;
    const isForbidden = err?.status === 403;
    return (
      <Centered>
        <p className="text-[11px] uppercase tracking-[0.14em] text-destructive font-semibold">
          {isForbidden ? 'No Rack Builder access' : 'Account check failed'}
        </p>
        <h1 className="mt-2 text-xl font-semibold">
          {isForbidden ? 'Your ProTech OS role cannot open Rack Builder.' : 'We could not confirm your ProTech account.'}
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          {isForbidden ? 'Ask an admin to give your role access to Rack Builder.' : 'No project data is shown until your account is confirmed by the server.'}
        </p>
        {!isForbidden && (
          <div className="mt-5 flex flex-wrap gap-2">
            <button onClick={() => me.refetch()} className="h-9 px-3 rounded-md bg-primary text-primary-foreground text-sm font-medium inline-flex items-center gap-2" data-testid="button-retry-me">
              <RotateCcw className="h-4 w-4" /> Try again
            </button>
          </div>
        )}
      </Centered>
    );
  }
  if (!roles.includes(user.role)) {
    return (
      <MeContext.Provider value={user}>
        <AppShell>
          <div className="max-w-lg py-16">
            <p className="text-[11px] uppercase tracking-[0.14em] text-muted-foreground font-semibold">Admin only</p>
            <h1 className="mt-2 text-2xl font-semibold">This area is limited to ProTech admins.</h1>
            <p className="mt-2 text-sm text-muted-foreground">Your account has the {user.role} role. Ask an admin if you need more access.</p>
          </div>
        </AppShell>
      </MeContext.Provider>
    );
  }
  return <MeContext.Provider value={user}>{bare ? children : <AppShell>{children}</AppShell>}</MeContext.Provider>;
}

function Centered({ children }: { children: ReactNode }) {
  return <div className="min-h-[60dvh] flex items-center justify-center px-6"><div className="max-w-md rounded-lg border bg-card p-8 shadow-md">{children}</div></div>;
}

function GateSkeleton() {
  return (
    <div className="bg-background" aria-busy="true" aria-label="Checking account">
      <div className="p-2 space-y-3 max-w-3xl">
        <div className="h-6 w-56 rounded bg-muted skeleton-shimmer" />
        <div className="h-4 w-80 rounded bg-muted skeleton-shimmer" />
        <div className="h-40 rounded-lg bg-muted/70 skeleton-shimmer" />
      </div>
    </div>
  );
}
