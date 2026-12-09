import { useQuery } from '@tanstack/react-query';
import {
  BookOpen,
  Building2,
  Calculator,
  CreditCard,
  FileText,
  FolderKanban,
  LayoutDashboard,
  Library,
  Menu as MenuIcon,
  Mic,
  Plug,
  Search,
  Settings,
  Target,
  Users,
  Waypoints,
} from 'lucide-react';
import { Suspense, useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router';
import { apiFetch } from '../lib/api';
import { useWorkspace } from '../lib/workspace';
import { CommandPalette } from './CommandPalette';
import { Button, ErrorState, Loading, Menu, TestBadge } from './ui';

export interface AuthState {
  authenticated: boolean;
  user: { name: string; email: string } | null;
  setupRequired: boolean;
  signupAllowed: boolean;
  environment: string;
}

export function useAuthState() {
  return useQuery({ queryKey: ['auth'], queryFn: () => apiFetch<AuthState>('/api/auth/state'), staleTime: 60_000 });
}

const NAV = [
  {
    label: 'Work',
    items: [
      { to: '/studio', label: 'Proposal Studio', icon: Mic },
      { to: '/overview', label: 'Overview', icon: LayoutDashboard },
      { to: '/opportunities', label: 'Opportunities', icon: Target },
      { to: '/quotes', label: 'Proposals', icon: FileText },
      { to: '/projects', label: 'Projects', icon: FolderKanban },
      { to: '/clients', label: 'Clients', icon: Users },
    ],
  },
  {
    label: 'Library',
    items: [
      { to: '/catalog', label: 'Catalog', icon: BookOpen },
      { to: '/library', label: 'Rates, payments & plans', icon: Library },
    ],
  },
  {
    label: 'Money',
    items: [
      { to: '/payments', label: 'Payments', icon: CreditCard },
      { to: '/accounting', label: 'Accounting', icon: Calculator },
    ],
  },
  {
    label: 'Connect',
    items: [
      { to: '/agents', label: 'Agent connections', icon: Plug },
      { to: '/settings', label: 'Settings', icon: Settings },
    ],
  },
];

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
  const [navOpen, setNavOpen] = useState(false);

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
  useEffect(() => setNavOpen(false), [location.pathname]);

  const counts: Record<string, number | undefined> = ws.data
    ? {
        '/quotes': ws.data.quotes.filter((q) => q.status === 'open' || q.status === 'presented').length,
        '/projects': ws.data.projects.filter((p) => p.status !== 'complete').length,
        '/opportunities': ws.data.opportunities.filter((o) => o.stage !== 'won' && o.stage !== 'lost').length,
      }
    : {};

  return (
    <>
      <a href="#main" className="skip-link">
        Skip to content
      </a>
      <div className="shell">
        {navOpen && <div className="sidebar-scrim" onClick={() => setNavOpen(false)} aria-hidden />}
        <nav className={`sidebar ${navOpen ? 'open' : ''}`} aria-label="Primary">
          <NavLink to="/overview" className="brand">
            <span className="brand-mark" aria-hidden>
              <Waypoints size={17} />
            </span>
            <span>
              <span className="brand-name">Proposals</span>
              <div className="brand-org truncate" style={{ maxWidth: 170 }}>
                {ws.data?.company.name ?? ' '}
              </div>
            </span>
          </NavLink>
          {NAV.map((g) => (
            <div key={g.label} className="nav-group">
              <div className="nav-group-label">{g.label}</div>
              {g.items.map((it) => (
                <NavLink key={it.to} to={it.to} className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}>
                  <it.icon aria-hidden />
                  <span>{it.label}</span>
                  {counts[it.to] ? <span className="nav-count">{counts[it.to]}</span> : null}
                </NavLink>
              ))}
            </div>
          ))}
          {ws.data?.sampleData && (
            <div className="sidebar-foot stack" style={{ gap: 8 }}>
              <TestBadge>Fictional sample data</TestBadge>
            </div>
          )}
        </nav>
        <div className="main-col">
          <header className="topbar">
            <Button className="mobile-nav" variant="ghost" iconOnly aria-label="Open navigation" onClick={() => setNavOpen(true)} icon={<MenuIcon aria-hidden />} />
            <button type="button" className="search-trigger" onClick={() => setPaletteOpen(true)} aria-label="Search (Command K)">
              <Search aria-hidden />
              <span className="truncate">Search proposals, clients, products…</span>
              <kbd>⌘K</kbd>
            </button>
            <div className="grow" />
            <Menu
              trigger={
                <Button variant="primary" size="s" icon={<Building2 aria-hidden />}>
                  New
                </Button>
              }
              items={[
                { label: 'Opportunity', icon: <Target aria-hidden />, onSelect: () => navigate('/opportunities?new=1') },
                { label: 'Proposal', icon: <FileText aria-hidden />, onSelect: () => navigate('/quotes?new=1') },
                { label: 'Client', icon: <Users aria-hidden />, onSelect: () => navigate('/clients?new=1') },
                { label: 'Import call transcript', icon: <Mic aria-hidden />, onSelect: () => navigate('/studio?import=1'), separatorBefore: true },
              ]}
            />
          </header>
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
