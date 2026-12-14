import { useQuery } from '@tanstack/react-query';
import { AudioLines, BookOpen, Calculator, CreditCard, FileText, FolderKanban, LayoutDashboard, Library, Mic, Plug, Plus, Search, Settings, Target, Users } from 'lucide-react';
import { Suspense, useEffect, useState } from 'react';
import { Link as RouterLink, Outlet, useLocation, useNavigate } from 'react-router';
import { useIsPhone } from '@/components/ds/use-phone';
import { ModuleTabs, type ModuleTab, type TabLinkComponent } from '@/components/page-chrome';
import { apiFetch } from '../lib/api';
import { useWorkspace } from '../lib/workspace';
import { CommandPalette } from './CommandPalette';
import { useCanConsult } from '../pages/consultations/api';
import { Button, ErrorState, Loading, Menu, TestBadge } from './ui';

export interface AuthState {
  authenticated: boolean;
  user: { name: string; email: string } | null;
  environment: string;
}

export function useAuthState() {
  return useQuery({ queryKey: ['auth'], queryFn: () => apiFetch<AuthState>('/api/auth/state'), staleTime: 60_000 });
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

export function RequireAuth() {
  const auth = useAuthState();
  if (auth.isLoading) return <div className="main"><Loading /></div>;
  if (auth.isError) return <div className="main"><ErrorState error={auth.error} onRetry={() => auth.refetch()} /></div>;
  if (!auth.data?.authenticated) {
    // ProTech OS signs people in (D-07).
    window.location.assign('/login');
    return null;
  }
  return <Outlet />;
}

export function AppShell() {
  useLegacyHashRedirect();
  const auth = useAuthState();
  const ws = useWorkspace();
  const navigate = useNavigate();
  const location = useLocation();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const canConsult = useCanConsult();
  const phone = useIsPhone();
  const compactOpps = phone && location.pathname.replace(/\/$/, '') === '/opportunities';
  const sections = TABS.filter(t => canConsult || t.href !== '/consultations');
  const primary = phone ? phoneSections.map(path => TABS.find(t => t.href === path)!) : sections;
  const more = phone ? [...sections.filter(t => !phoneSections.includes(t.href)), ...MORE] : MORE;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((o) => !o);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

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
            <Button variant="ghost" size="s" iconOnly aria-label="Search (Command K)" title="Search proposals (Ctrl/Cmd K)" onClick={() => setPaletteOpen(true)} icon={<Search aria-hidden />} />
            <Menu
              trigger={
                <Button variant="primary" size="s" icon={<Plus aria-hidden />}>
                  New
                </Button>
              }
              items={[
                { label: 'Opportunity', icon: <Target aria-hidden />, onSelect: () => navigate('/opportunities?new=1') },
                { label: 'Proposal', icon: <FileText aria-hidden />, onSelect: () => navigate('/quotes?new=1') },
                { label: 'Client', icon: <Users aria-hidden />, onSelect: () => navigate('/clients?new=1') },
              ]}
            />
          </div>
        }
      />
      <div className="shell">
        <div className="main-col">
          <main id="main" className="main" tabIndex={-1}>
            {ws.isLoading ? (
              <Loading rows={5} />
            ) : ws.isError ? (
              <ErrorState error={ws.error} onRetry={() => ws.refetch()} title="Your workspace could not be loaded" />
            ) : (
              <Suspense fallback={<Loading rows={5} />}>
                <Outlet />
              </Suspense>
            )}
          </main>
        </div>
      </div>
      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
    </>
  );
}
