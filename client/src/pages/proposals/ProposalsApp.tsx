import { RouteData } from '@/shell/RouteData';
// Proposals module (Fieldline) inside ProTech OS. Fieldline's pages, router and styles are its own
// (plan §1: layouts stay the same); this wrapper gives them the /proposals base path, a scoped style root
// and their own query client and toasts, as Fieldline's main.tsx did.
import './styles/tokens.css';
import './styles/protech.css';
import './styles/base.css';
import './styles/components.css';
import './styles/layout.css';
import './styles/protech-last.css';
import './styles/clean.css';
import './styles/kit.css';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useEffect, useMemo } from 'react';
import { createBrowserRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { useLocation } from 'wouter';
import { routes, Overview } from './App';
import { legacyHashPath } from './components/AppShell';
import { ApiError, setUnauthenticatedHandler } from './lib/api';
import { ToastProvider } from './components/ui/Toast';

export const PROPOSALS_BASE = '/proposals';

/** Fieldline's two print-friendly pages, shown without the ProTech OS shell (as Fieldline showed them without its own). */
export const STANDALONE = /^\/proposals\/(proposal\/[^/]+|quotes\/[^/]+\/preview)\/?$/;

let queryClient: QueryClient | undefined;
function client() {
  queryClient ??= new QueryClient({
    defaultOptions: {
      queries: {
        retry: (count, err) => !(err instanceof ApiError && err.status >= 400 && err.status < 500) && count < 2,
        refetchOnWindowFocus: false,
      },
    },
  });
  return queryClient;
}

export default function ProposalsApp({ standalone = false }: { standalone?: boolean }) {
  const [location] = useLocation();
  const qc = client();
  useEffect(() => {
    if (!standalone && /^\/proposals(?:\/overview)?\/?$/.test(location)) void Overview.preload().catch(() => {});
  }, [location, standalone]);
  const router = useMemo(() => {
    // FLD-077: an old Fieldline hash link becomes its real address before the router starts, so the "/" →
    // "/overview" redirect and the ProTech OS URL sync can't race it.
    const legacy = /^\/proposals\/?$/.test(window.location.pathname) ? legacyHashPath(window.location.hash) : null;
    if (legacy) window.history.replaceState(window.history.state, '', PROPOSALS_BASE + legacy);
    return createBrowserRouter(routes, { basename: PROPOSALS_BASE });
  }, []);

  useEffect(() => {
    setUnauthenticatedHandler(() => void qc.invalidateQueries({ queryKey: ['auth'] }));
  }, [qc]);

  // Links in the ProTech OS shell (wouter) change the URL without telling Fieldline's router.
  useEffect(() => {
    if (!location.startsWith(PROPOSALS_BASE)) return;
    // replaceState above may have resolved a legacy bookmark during this render.
    // Ignore the stale root from the shell until it catches up with the actual path.
    if (/^\/proposals\/?$/.test(location) && !/^\/proposals\/?$/.test(window.location.pathname)) return;
    const want = location.slice(PROPOSALS_BASE.length) || '/';
    if (router.state.location.pathname.replace(/(.)\/$/, '$1') !== want.replace(/(.)\/$/, '$1')) {
      void router.navigate(want + window.location.search, { replace: true });
    }
  }, [location, router]);

  useEffect(() => () => router.dispose(), [router]);

  return (
    <div className={`fl-root ${standalone ? 'fl-standalone' : 'fl-in-shell'}`} data-testid="page-proposals">
      <QueryClientProvider client={qc}>
        <ToastProvider>
          <RouterProvider router={router} />
        </ToastProvider>
        <RouteData />
      </QueryClientProvider>
    </div>
  );
}
