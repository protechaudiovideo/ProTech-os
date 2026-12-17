import { Fragment, useLayoutEffect, type ReactNode } from "react";
import { lazySection } from "@/lib/lazy-section";
import { queryClient as shell } from "@/lib/queryClient";
import type { AuthState, Me } from "@/lib/types";
import { queryClient } from "./lib/queryClient";

export const Home = lazySection(() => import("./pages/home"));

function scope(user?: Me | null) {
  return user && JSON.stringify([user.id, user.role, user.isAdmin, user.access.protrack]);
}

// Package Track's module cache outlives its route. Drop it synchronously on
// sign-out or a change of identity/permissions, even while another app is open.
const authKey = ["/api/auth/state"];
let owner = scope(shell.getQueryData<AuthState>(authKey)?.user);
const unsubscribe = shell.getQueryCache().subscribe(({ type, query }) => {
  if ((type !== "removed" && type !== "updated") || query.queryKey[0] !== authKey[0]) return;
  const next = scope(shell.getQueryData<AuthState>(authKey)?.user);
  if (owner !== next) {
    owner = next;
    queryClient.clear();
  }
});
if (import.meta.hot) import.meta.hot.dispose(unsubscribe);

/** Mounted outside the lazy app, inside the OS access check. Start requests
 * alongside the JS downloads. The screen still waits for an authorized profile.
 * React Query shares in-flight requests with the mounted pages and keeps the
 * previous result visible while revalidating on a same-account return. */
export function PackageStartup({ user, home, children }: { user: Me; home: boolean; children: ReactNode }) {
  const key = scope(user);
  useLayoutEffect(() => {
    void queryClient.prefetchQuery({ queryKey: ["/api/auth/user"], staleTime: 0 });
  }, [key]);
  useLayoutEffect(() => {
    if (!home) return;
    void queryClient.prefetchQuery({ queryKey: ["/api/packages", "active"], staleTime: 0 });
    void Home.preload().catch(() => {});
  }, [key, home]);
  return <Fragment key={key}>{children}</Fragment>;
}
