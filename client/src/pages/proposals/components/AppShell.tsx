import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { ProposalListOptions } from './DToolsSync';
import { AppOpening } from '@/shell/AppOpening';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AudioLines, BookOpen, Calculator, ClipboardCheck, CreditCard, FolderKanban, LayoutDashboard, Library, Mic, Plug, Command, Search, Settings, Target, Users } from 'lucide-react';
import { Suspense, useEffect, useState } from 'react';
import { Link as RouterLink, Outlet, useLocation, useNavigate } from 'react-router';
import { ModuleTabs, type ModuleTab, type TabLinkComponent } from '@/components/page-chrome';
import { ApiError, apiFetch } from '../lib/api';
import { useWorkspace } from '../lib/workspace';
import { CommandPalette } from './CommandPalette';
import { useCanConsult } from '../pages/consultations/api';
import { ButtonLink, Button, TestBadge } from './ui';

export interface AuthState {
  authenticated: boolean;
  user: { name: string; email: string } | null;
  environment: string;
}

export function useAuthState() {
  return useQuery({ queryKey: ['auth'], queryFn: ({ signal }) => apiFetch<AuthState>('/api/auth/state', { signal }), staleTime: 60_000 });
}

// Keep the same three destinations on desktop and phones. Quotes open from opportunities or the overview.
const TABS: ModuleTab[] = [
  { href: '/overview', label: 'Overview', icon: LayoutDashboard },
  { href: '/opportunities', label: 'Opportunities', phoneLabel: 'Opps', icon: Target },
  { href: '/projects', label: 'Projects', icon: FolderKanban },
];
const MORE: ModuleTab[] = [
  { href: '/clients', label: 'Clients', icon: Users, group: 'Work' },
  { href: '/consultations', label: 'Consultations', icon: AudioLines, group: 'Work' },
  { href: '/engineering', label: 'Engineering', icon: ClipboardCheck, group: 'Work' },
  { href: '/studio', label: 'Studio', icon: Mic, group: 'Work' },
  { href: '/catalog', label: 'Catalog', icon: BookOpen, group: 'Library' },
  { href: '/library', label: 'Rates, payments & plans', icon: Library, group: 'Library' },
  { href: '/payments', label: 'Payments', icon: CreditCard, group: 'Money' },
  { href: '/accounting', label: 'Accounting', icon: Calculator, group: 'Money' },
  { href: '/agents', label: 'Agent connections', icon: Plug, group: 'Connect' },
  { href: '/settings', label: 'Settings', icon: Settings, group: 'Connect' },
];
const RouterTabLink: TabLinkComponent = ({ href, ...rest }) => <RouterLink to={href} {...rest} />;

/** Fieldline's legacy hash routes (/#quotes/{id}, /#projects/{id}, /#assistant, /#dashboard) → their paths. */
export function legacyHashPath(hash: string): string | null {
  const h = hash.replace(/^#\/?/, '');
  if (!h) return null;
  const [section, id] = h.split('/');
  const map: Record<string, string> = { assistant: '/studio', dashboard: '/overview', quotes: '/quotes', projects: '/projects', clients: '/clients', catalog: '/catalog', opportunities: '/opportunities', payments: '/payments' };
  const base = map[section];
  return base ? (id ? `${base}/${encodeURIComponent(id)}` : base) : null;
}

/** Redirects legacy hash routes. (In ProTech OS, ProposalsApp also applies them before the router starts.) */
function useLegacyHashRedirect() {
  const navigate = useNavigate();
  useEffect(() => {
    const target = legacyHashPath(window.location.hash);
    if (target) navigate(target, { replace: true });
  }, [navigate]);
}

/** A paused query is pending but not loading. Never render the workspace or redirect
 * to sign-in until its request has actually returned. */
function Opening({ session = false, error, page = false }: { session?: boolean; error?: unknown; page?: boolean }) {
  const client = useQueryClient();
  const [slow, setSlow] = useState(false);
  const [offline, setOffline] = useState(!navigator.onLine);
  useEffect(() => {
    const connection = () => setOffline(!navigator.onLine);
    window.addEventListener('online', connection);
    window.addEventListener('offline', connection);
    const timer = window.setTimeout(() => setSlow(true), 5000);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('online', connection);
      window.removeEventListener('offline', connection);
    };
  }, []);
  const status = error instanceof ApiError ? error.status : undefined;
  const retry = async () => {
    if (page) { window.location.reload(); return; }
    // A normal refetch can reuse a hung initial request. Cancel only the read in question.
    const filter = { queryKey: [session ? 'auth' : 'workspace'], exact: true };
    await client.cancelQueries(filter);
    await client.refetchQueries(filter);
  };
  if (!error && !slow && !offline) return <div data-testid="proposals-opening"><AppOpening /></div>;
  return (
    <div className="stack" data-testid="proposals-opening">
      <div role={error ? 'alert' : 'status'}>
        {offline ? 'You’re offline. Proposals will reconnect automatically.'
          : status === 401 ? 'Your session expired. Sign in to open Proposals.'
          : status === 403 ? 'This account does not have access to the Proposals workspace.'
          : error ? 'Couldn’t connect to Proposals. Check your connection and try again.'
          : 'Opening Proposals is taking longer than usual.'}
      </div>
      <div className="row">
        {status === 401 ? <ButtonLink variant="primary"><a href="/login">Sign in</a></ButtonLink>
          : <Button onClick={retry} disabled={offline}>{page ? "Reload page" : "Try again"}</Button>}
        <ButtonLink><a href="/">Back home</a></ButtonLink>
      </div>
    </div>
  );
}

export function RequireAuth() {
  const auth = useAuthState();
  if (auth.isPending || auth.isError || !auth.data?.authenticated) {
    return <div className="main"><Opening session error={auth.error ?? (auth.isPending ? undefined : new ApiError(401, 'expired', 'Sign in'))} /></div>;
  }
  return <Suspense fallback={<Opening page />}><Outlet /></Suspense>;
}

export function AppShell() {
  useLegacyHashRedirect();
  const ws = useWorkspace();
  const navigate = useNavigate();
  const location = useLocation();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const canConsult = useCanConsult();
  const pilot = location.pathname.replace(/\/$/, '') === '/opportunities';
  // Use React Router even on a cold link, so the quote editor can block unsaved exits.
  useEffect(() => {
    function goParent(event: Event) {
      const path = (event as CustomEvent<string>).detail;
      if (!path?.startsWith('/proposals/')) return;
      event.preventDefault();
      navigate(path.slice('/proposals'.length), { replace: true });
    }
    window.addEventListener('protech:parent', goParent);
    return () => window.removeEventListener('protech:parent', goParent);
  }, [navigate]);
  const more = MORE.filter(t => canConsult || !['/consultations', '/engineering'].includes(t.href));
  const section = /^\/quotes(?:\/|$)/.test(location.pathname) ? '/opportunities' : location.pathname;

  // A failed background refresh still has the last workspace. Keep the editor mounted
  // so unsaved inputs survive a transient disconnect, but never mask an access failure.
  const accessError = ws.error instanceof ApiError && [401, 403].includes(ws.error.status);
  const ready = !!ws.data && !accessError;
  useEffect(() => {
    if (!ready) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((o) => !o);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [ready]);

  const paletteButton = (
    <Button disabled={!ready} variant="ghost" size="s" iconOnly aria-label="Search (Command K)"
      title="Search and create in Proposals (Ctrl/Cmd K)" onClick={() => setPaletteOpen(true)} icon={<Command aria-hidden />} />
  );

  return (
    <>
      <a href="#main" className="skip-link">
        Skip to content
      </a>
      {!pilot && <ModuleTabs
        className="mb-0 bg-background px-2 sm:px-4 md:max-[900px]:[&_.module-tab>svg]:hidden"
        label="Proposals sections"
        fixedPhoneTabs={TABS.length}
        tabs={TABS}
        more={more}
        moreLabel="More"
        location={section}
        linkComponent={RouterTabLink}
        end={
          ready && location.pathname.replace(/\/$/, '') === '/projects' ? (
            <ProposalListOptions label="Project options" fallback={paletteButton}>
              <DropdownMenuItem onSelect={() => setPaletteOpen(true)}><Search aria-hidden /> Search proposals</DropdownMenuItem>
            </ProposalListOptions>
          ) : paletteButton
        }
      />}
      <div className="shell">
        <div className="main-col">
          <main id="main" data-route-path={`/proposals${location.pathname}`} className="main" tabIndex={-1}>
            {ws.data?.sampleData && !pilot && location.pathname !== '/overview' && <TestBadge>Fictional sample data</TestBadge>}
            {ready && ws.isRefetchError && (
              <div className="row" role="status">
                <span>Couldn’t refresh Proposals. Showing the last loaded version.</span>
                <Button size="s" variant="ghost" disabled={ws.isFetching} onClick={() => void ws.refetch()}>
                  {ws.isFetching ? 'Refreshing…' : 'Try again'}
                </Button>
              </div>
            )}
            {!ready ? (
              <Opening error={ws.error} />
            ) : (
              <Suspense fallback={<Opening page />}>
                <Outlet context={{ openPalette: () => setPaletteOpen(true) }} />
              </Suspense>
            )}
          </main>
        </div>
      </div>
      <CommandPalette open={ready && paletteOpen} onClose={() => setPaletteOpen(false)} />
    </>
  );
}
