import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AudioLines, BookOpen, Calculator, CreditCard, FilePlus2, FileText, FolderKanban, LayoutDashboard, Library, Mic, Plug, Plus, Search, Settings, Target, UserPlus, Users } from 'lucide-react';
import { Suspense, useEffect, useState } from 'react';
import { Link as RouterLink, Outlet, useLocation, useNavigate } from 'react-router';
import { useIsPhone } from '@/components/ds/use-phone';
import { ModuleTabs, type ModuleTab, type TabLinkComponent } from '@/components/page-chrome';
import { ApiError, apiFetch } from '../lib/api';
import { useWorkspace } from '../lib/workspace';
import { CommandPalette } from './CommandPalette';
import { useCanConsult } from '../pages/consultations/api';
import { Button, Loading, Menu, TestBadge } from './ui';

export interface AuthState {
  authenticated: boolean;
  user: { name: string; email: string } | null;
  environment: string;
}

export function useAuthState() {
  return useQuery({ queryKey: ['auth'], queryFn: ({ signal }) => apiFetch<AuthState>('/api/auth/state', { signal }), staleTime: 60_000 });
}

// Fieldline's second sidebar (Work / Library / Money / Connect) became the shared ProTech OS module tabs (plan
// 5.11): the everyday pages are tabs; the library, money and connection pages sit in the "More" menu, grouped.
const TABS: ModuleTab[] = [
  { href: '/overview', label: 'Overview', icon: LayoutDashboard },
  { href: '/consultations', label: 'Consultations', icon: AudioLines },
  { href: '/studio', label: 'Studio', icon: Mic },
  { href: '/opportunities', label: 'Opportunities', phoneLabel: 'Opps', icon: Target },
  { href: '/quotes', label: 'Proposals', icon: FileText },
  { href: '/projects', label: 'Projects', icon: FolderKanban },
  { href: '/clients', label: 'Clients', icon: Users },
  { href: '/catalog', label: 'Catalog', icon: BookOpen },
];
const MORE: ModuleTab[] = [
  { href: '/library', label: 'Rates, payments & plans', icon: Library, group: 'Library' },
  { href: '/payments', label: 'Payments', icon: CreditCard, group: 'Money' },
  { href: '/accounting', label: 'Accounting', icon: Calculator, group: 'Money' },
  { href: '/agents', label: 'Agent connections', icon: Plug, group: 'Connect' },
  { href: '/settings', label: 'Settings', icon: Settings, group: 'Connect' },
];
const phoneSections = ['/overview', '/opportunities', '/projects'];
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
  return (
    <div className="stack" data-testid="proposals-opening">
      <div role={error ? 'alert' : 'status'}>
        {offline ? 'You’re offline. Proposals will reconnect automatically.'
          : status === 401 ? 'Your session expired. Sign in to open Proposals.'
          : status === 403 ? 'This account does not have access to the Proposals workspace.'
          : error ? 'Couldn’t connect to Proposals. Check your connection and try again.'
          : slow ? 'Opening Proposals is taking longer than usual.' : 'Opening Proposals…'}
      </div>
      {error || slow || offline ? (
        <div className="row">
          {status === 401 ? <a className="btn btn-primary" href="/login">Sign in</a>
            : <Button onClick={retry} disabled={offline}>{page ? "Reload page" : "Try again"}</Button>}
          <a className="btn" href="/">Back home</a>
        </div>
      ) : <Loading rows={3} />}
    </div>
  );
}

export function RequireAuth() {
  const auth = useAuthState();
  if (auth.isPending || auth.isError || !auth.data?.authenticated) {
    return <div className="main" data-app-opening=""><Opening session error={auth.error ?? (auth.isPending ? undefined : new ApiError(401, 'expired', 'Sign in'))} /></div>;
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
  const phone = useIsPhone();
  const compactOpps = phone && location.pathname.replace(/\/$/, '') === '/opportunities';
  const sections = TABS.filter(t => canConsult || t.href !== '/consultations');
  const primary = phone ? phoneSections.map(path => TABS.find(t => t.href === path)!) : sections;
  const more = phone ? [...sections.filter(t => !phoneSections.includes(t.href)).map(t => ({ ...t, group: 'Work' })), ...MORE] : MORE;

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

  return (
    <>
      <a href="#main" className="skip-link">
        Skip to content
      </a>
      <ModuleTabs
        className="mb-0 bg-background px-2 sm:px-4"
        label="Proposals sections"
        fixedPhoneTabs={phoneSections.length}
        tabs={primary}
        more={more}
        moreLabel="More"
        location={location.pathname}
        linkComponent={RouterTabLink}
        end={
          <div className={compactOpps ? 'fl-tab-actions opp-toolbar' : 'fl-tab-actions'}>
            {compactOpps && <h1>Opportunities</h1>}
            {ws.data?.sampleData && <TestBadge>Fictional sample data</TestBadge>}
            <Button disabled={!ready} variant="ghost" size="s" iconOnly aria-label="Search (Command K)" title="Search proposals (Ctrl/Cmd K)" onClick={() => setPaletteOpen(true)} icon={<Search aria-hidden />} />
            <Menu
              trigger={
                <Button disabled={!ready} variant="primary" size="s" icon={<Plus aria-hidden />}>
                  New
                </Button>
              }
              items={[
                { label: 'Opportunity', icon: <Target aria-hidden />, onSelect: () => navigate('/opportunities?new=1') },
                { label: 'Proposal', icon: <FilePlus2 aria-hidden />, onSelect: () => navigate('/quotes?new=1') },
                { label: 'Client', icon: <UserPlus aria-hidden />, onSelect: () => navigate('/clients?new=1') },
              ]}
            />
          </div>
        }
      />
      <div className="shell">
        <div className="main-col">
          <main id="main" className="main" tabIndex={-1}>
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
                <Outlet />
              </Suspense>
            )}
          </main>
        </div>
      </div>
      <CommandPalette open={ready && paletteOpen} onClose={() => setPaletteOpen(false)} />
    </>
  );
}
