// The ProTech OS shell (plan §5): sidebar with only the modules this person may open, global
// search, notifications, light/dark switch and the account menu.
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'wouter';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  BookOpenCheck, Bell, CalendarCheck, CheckSquare, Receipt, Banknote, ChevronsUpDown, DatabaseZap, KeyRound, ListChecks, Plug, LayoutGrid, LogOut, Moon, Scale, Search, Shield, Sun, Sunrise, UserCog, Users, Workflow,
} from 'lucide-react';
import {
  Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupContent, SidebarGroupLabel, SidebarHeader,
  SidebarInset, SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarProvider, SidebarTrigger, useSidebar,
} from '@/components/ui/sidebar';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem,
  DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/hooks/use-auth';
import { useTheme, type ThemeChoice } from '@/hooks/use-theme';
import { post } from '@/lib/api';
import type { ModuleWithLevel } from '@/lib/types';
import { ModuleIcon } from './ModuleIcon';
import { MODULE_HOME } from '@/lib/module-home';
import { navModules } from '@/lib/module-nav';
import { BrandLogo } from '@/components/brand-logo';
import { cn } from '@/lib/utils';


const GROUP_ORDER = ['Customers', 'Sales', 'Delivery', 'Operations', 'Design tools', 'Finance'] as const;

export function AppShell({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  // Technicians and project managers (Projects "edit" or more) get "My day"; admins can still open /my-day.
  const fieldUser = !!user && !user.isAdmin && ['edit', 'manage'].includes((user.access as Record<string, string>).projects ?? 'none');
  // The approvals inbox follows the Mission Control permission (TOD-014).
  const inboxUser = !!user && (user.access.missioncontrol ?? 'none') !== 'none';
  const finances = !!user && (user.isAdmin || ((user.access as Record<string, string>).balances ?? 'none') !== 'none');
  // Project managers read the Automations page (admins reach it under Admin).
  const managerUser = !!user && !user.isAdmin && (user.access as Record<string, string>).projects === 'manage';
  const [location] = useLocation();
  const { data: allModules = [] } = useQuery<ModuleWithLevel[]>({ queryKey: ['/api/modules'] });
  // Origin and KGEAR show as one "Speaker & amp calculator" entry (plan 5.11).
  const modules = navModules(allModules);

  return (
    <SidebarProvider>
      <Sidebar collapsible="icon" data-testid="sidebar">
        <SidebarHeader>
          <Link href="/" className="flex items-center gap-2 px-1 py-1.5" data-testid="link-home">
            <BrandLogo className="h-8 group-data-[collapsible=icon]:hidden dark:group-data-[collapsible=icon]:hidden" />
            <img src="/favicon.png" alt="" className="hidden size-7 rounded group-data-[collapsible=icon]:block" />
          </Link>
        </SidebarHeader>
        <SidebarContent>
          <SidebarGroup>
            <SidebarGroupContent>
              <SidebarMenu>
                <SidebarMenuItem>
                  <SidebarMenuButton asChild isActive={location === '/'} tooltip="Today">
                    <Link href="/" data-testid="nav-home"><Sunrise /><span>Today</span></Link>
                  </SidebarMenuButton>
                </SidebarMenuItem>
                {inboxUser && <InboxNav active={location === '/inbox' || location.startsWith('/inbox/')} />}
                {fieldUser && (
                  // The phone "My day" view for technicians and project managers (plan 5.6, LIF-090).
                  <SidebarMenuItem>
                    <SidebarMenuButton asChild isActive={location === '/my-day'} tooltip="My day">
                      <Link href="/my-day" data-testid="nav-my-day"><CalendarCheck /><span>My day</span></Link>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                )}
                {managerUser && (
                  <SidebarMenuItem>
                    <SidebarMenuButton asChild isActive={location === '/admin/automations'} tooltip="Automations">
                      <Link href="/admin/automations" data-testid="nav-automations"><Workflow /><span>Automations</span></Link>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                )}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
          {GROUP_ORDER.map((group) => {
            const items = modules.filter((m) => m.group === group);
            // Invoices (plan 5.7) sits under Finance for admins and Account Balances users only (business finances, D-39).
            const invoices = group === 'Finance' && finances;
            if (!items.length && !invoices) return null;
            return (
              <SidebarGroup key={group}>
                <SidebarGroupLabel>{group}</SidebarGroupLabel>
                <SidebarGroupContent>
                  <SidebarMenu>
                    {items.map((m) => (
                      <SidebarMenuItem key={m.key}>
                        <SidebarMenuButton asChild isActive={isModuleActive(m.key, location)} tooltip={m.name}>
                          <Link href={MODULE_HOME[m.key]?.href ?? `/m/${m.key}`} data-testid={`nav-module-${m.key}`}>
                            <ModuleIcon name={m.icon} />
                            <span>{m.name}</span>
                          </Link>
                        </SidebarMenuButton>
                      </SidebarMenuItem>
                    ))}
                    {invoices && (
                      <SidebarMenuItem>
                        <SidebarMenuButton asChild isActive={location === '/invoices' || location.startsWith('/invoices/')} tooltip="Invoices">
                          <Link href="/invoices" data-testid="nav-invoices"><Receipt /><span>Invoices</span></Link>
                        </SidebarMenuButton>
                      </SidebarMenuItem>
                    )}
                    {invoices && (
                      <>
                      <SidebarMenuItem>
                        <SidebarMenuButton asChild isActive={location === '/payments'} tooltip="Payments">
                          <Link href="/payments" data-testid="nav-payments"><Banknote /><span>Payments</span></Link>
                        </SidebarMenuButton>
                      </SidebarMenuItem>
                      <SidebarMenuItem>
                        <SidebarMenuButton asChild isActive={location === '/accounting'} tooltip="Accounting">
                          <Link href="/accounting" data-testid="nav-accounting"><BookOpenCheck /><span>Accounting</span></Link>
                        </SidebarMenuButton>
                      </SidebarMenuItem>
                      </>
                    )}
                  </SidebarMenu>
                </SidebarGroupContent>
              </SidebarGroup>
            );
          })}
          {user?.isAdmin && (
            <SidebarGroup>
              <SidebarGroupLabel>Admin</SidebarGroupLabel>
              <SidebarGroupContent>
                <SidebarMenu>
                  {[
                    { href: '/admin/users', label: 'Users', icon: Users },
                    { href: '/admin/roles', label: 'Roles', icon: Shield },
                    { href: '/admin/tokens', label: 'Bot tokens', icon: KeyRound },
                    { href: '/admin/data-move', label: 'Data move', icon: DatabaseZap },
                    { href: '/admin/business-rules', label: 'Business rules', icon: Scale },
                    { href: '/admin/automations', label: 'Automations', icon: Workflow },
                    { href: '/admin/integrations', label: 'Integrations', icon: Plug },
                    { href: '/job-settings', label: 'Job settings', icon: ListChecks },
                  ].map((i) => (
                    <SidebarMenuItem key={i.href}>
                      <SidebarMenuButton asChild isActive={location.startsWith(i.href)} tooltip={i.label}>
                        <Link href={i.href} data-testid={`nav-admin-${i.label.toLowerCase().replace(' ', '-')}`}><i.icon /><span>{i.label}</span></Link>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  ))}
                </SidebarMenu>
              </SidebarGroupContent>
            </SidebarGroup>
          )}
        </SidebarContent>
        <SidebarFooter>
          <UserMenu />
        </SidebarFooter>
      </Sidebar>
      <WideModules location={location} />
      <CloseMenuOnNavigate location={location} />
      <SidebarInset className="min-w-0">
        <header data-shell-header className="sticky top-0 z-20 flex h-14 items-center gap-2 border-b bg-background/95 px-3 backdrop-blur supports-[backdrop-filter]:bg-background/80 sm:px-4">
          <SidebarTrigger data-testid="button-sidebar-toggle" />
          <GlobalSearch />
          <div className="ml-auto flex items-center gap-1">
            <ThemeMenu />
            <NotificationBell />
          </div>
        </header>
        <main data-shell-main className="flex-1 p-4 sm:p-6">{children}</main>
      </SidebarInset>
    </SidebarProvider>
  );
}

function isModuleActive(key: string, location: string) {
  const home = MODULE_HOME[key];
  if (home) return home.paths.some((p) => location === p || location.startsWith(`${p}/`));
  return location.startsWith(`/m/${key}`);
}

function InboxNav({ active }: { active: boolean }) {
  const { data } = useQuery<{ open: number }>({ queryKey: ['/api/inbox/count'], refetchInterval: 60_000 });
  const open = data?.open ?? 0;
  return (
    <SidebarMenuItem>
      <SidebarMenuButton asChild isActive={active} tooltip={`Inbox${open ? ` (${open})` : ''}`}>
        <Link href="/inbox" data-testid="nav-inbox">
          <CheckSquare />
          <span>Inbox</span>
          {open > 0 && <span className="ml-auto rounded-full bg-primary px-1.5 text-[11px] font-semibold leading-5 text-primary-foreground" data-testid="badge-inbox-count">{open > 99 ? '99+' : open}</span>}
        </Link>
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}

interface SearchGroup { type: string; label: string; items: Array<{ id: string; title: string; subtitle: string | null; url: string }> }

/** Federated search (TOD-040..TOD-043): grouped results from every module the person may open; arrows + Enter. */
function GlobalSearch() {
  const { isMobile } = useSidebar();
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [, navigate] = useLocation();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 200);
    return () => clearTimeout(t);
  }, [q]);
  const { data, isFetching } = useQuery<{ groups: SearchGroup[] }>({
    queryKey: [`/api/search?q=${encodeURIComponent(debounced)}`],
    enabled: debounced.length >= 2,
  });
  useEffect(() => {
    const close = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);
  // "/" focuses search from anywhere (not while typing in a field).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.key === '/' && !e.metaKey && !e.ctrlKey && t && !['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName) && !t.isContentEditable) {
        e.preventDefault();
        box.current?.querySelector('input')?.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
  const groups = debounced.length >= 2 ? data?.groups ?? [] : [];
  const flat = groups.flatMap((g) => g.items.map((i) => ({ ...i, type: g.type })));
  // A new result list starts on its first result; a pointer resting where the list opens does not pick one.
  useEffect(() => setActive(0), [debounced, data]);
  const go = (url: string) => {
    setOpen(false);
    setQ('');
    navigate(url);
  };
  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      setOpen(false);
      (e.target as HTMLInputElement).blur();
      return;
    }
    if (!flat.length) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setActive((a) => (a + 1) % flat.length); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => (a - 1 + flat.length) % flat.length); }
    else if (e.key === 'Enter') { e.preventDefault(); const hit = flat[active]; if (hit) go(hit.url); }
  };
  let index = -1;
  return (
    <div ref={box} className="relative w-full max-w-md">
      <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input
        type="search"
        value={q}
        onChange={(e) => { setQ(e.target.value); setOpen(true); }}
        onFocus={() => setOpen(true)}
        onKeyDown={onKeyDown}
        placeholder={isMobile ? 'Search…' : 'Search customers, jobs, packages, stock…'}
        className="h-9 pl-8"
        aria-label="Search"
        role="combobox"
        aria-expanded={open && q.trim().length >= 2}
        aria-controls="global-search-results"
        aria-activedescendant={flat[active] ? `search-hit-${flat[active].type}-${flat[active].id}` : undefined}
        data-testid="input-search"
      />
      {open && q.trim().length >= 2 && (
        <div id="global-search-results" role="listbox" className="absolute left-0 right-0 top-11 z-30 max-h-[70dvh] overflow-y-auto rounded-md border bg-popover text-popover-foreground shadow-md" data-testid="search-results">
          {groups.length === 0 ? (
            <p className="px-3 py-2 text-sm text-muted-foreground">{isFetching || debounced !== q.trim() ? 'Searching…' : 'No matches.'}</p>
          ) : (
            groups.map((g) => (
              <div key={g.type} role="group" aria-label={g.label} data-testid={`search-group-${g.type}`}>
                <p className="border-t px-3 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground first:border-t-0">{g.label}</p>
                {g.items.map((r) => {
                  index += 1;
                  const i = index;
                  return (
                    <button
                      key={`${g.type}-${r.id}`}
                      id={`search-hit-${g.type}-${r.id}`}
                      role="option"
                      aria-selected={i === active}
                      className={cn('flex w-full flex-col items-start px-3 py-1.5 text-left text-sm', i === active ? 'bg-accent text-accent-foreground' : 'hover-elevate')}
                      onMouseMove={() => { if (i !== active) setActive(i); }}
                      onClick={() => go(r.url)}
                      data-testid={`search-result-${g.type}-${r.id}`}
                    >
                      <span className="font-medium">{r.title}</span>
                      {r.subtitle && <span className="text-xs text-muted-foreground">{r.subtitle}</span>}
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}

function NotificationBell() {
  const { data } = useQuery<{ unread: number }>({ queryKey: ['/api/notifications'], refetchInterval: 60_000 });
  const unread = data?.unread ?? 0;
  return (
    <Button variant="ghost" size="icon" asChild aria-label={`Notifications${unread ? `, ${unread} unread` : ''}`} data-testid="button-notifications">
      <Link href="/notifications" className="relative">
        <Bell />
        {unread > 0 && (
          <span className="absolute right-1 top-1 min-w-4 rounded-full bg-destructive px-1 text-center text-[10px] font-semibold leading-4 text-destructive-foreground" data-testid="badge-unread">
            {unread > 99 ? '99+' : unread}
          </span>
        )}
      </Link>
    </Button>
  );
}

function ThemeMenu() {
  const { choice, setChoice } = useTheme();
  // Sun in light mode, moon in dark mode (also when following the device), never a monitor (plan 5.11).
  const dark = useIsDark();
  const Icon = dark ? Moon : Sun;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" aria-label="Light or dark" data-testid="button-theme"><Icon /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuRadioGroup value={choice} onValueChange={(v) => setChoice(v as ThemeChoice)}>
          <DropdownMenuRadioItem value="light">Light</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="dark">Dark</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="system">Match device</DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Whether the page is showing dark mode right now (follows the html.dark class the theme sets). */
function useIsDark() {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains('dark'));
  useEffect(() => {
    const el = document.documentElement;
    const obs = new MutationObserver(() => setDark(el.classList.contains('dark')));
    obs.observe(el, { attributes: true, attributeFilter: ['class'] });
    return () => obs.disconnect();
  }, []);
  return dark;
}

function UserMenu() {
  const { user } = useAuth();
  const qc = useQueryClient();
  const [, navigate] = useLocation();
  if (!user) return null;
  const initials = user.name.split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase();
  async function logout() {
    await post('/api/auth/logout');
    qc.clear();
    navigate('/login');
  }
  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <SidebarMenuButton size="lg" data-testid="button-user-menu">
              <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-primary text-xs font-semibold text-primary-foreground">{initials}</span>
              <span className="grid flex-1 text-left text-sm leading-tight">
                <span className="truncate font-medium" data-testid="text-user-name">{user.name}</span>
                <span className="truncate text-xs text-muted-foreground" data-testid="text-user-role">{user.role}</span>
              </span>
              <ChevronsUpDown className="ml-auto size-4" />
            </SidebarMenuButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" align="start" className="w-56">
            <DropdownMenuLabel className="font-normal">
              <div className="text-sm font-medium">{user.name}</div>
              <div className="text-xs text-muted-foreground">{user.email}</div>
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => navigate('/account')} data-testid="menu-account"><UserCog /> Account</DropdownMenuItem>
            <DropdownMenuItem onSelect={logout} data-testid="menu-logout"><LogOut /> Sign out</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}

// Wide modules fold the sidebar to its icon rail on desktop and open it again on leaving, unless the person changed
// it meanwhile: Rack Builder (its editor was full-screen), the Origin calculator (its rack tables and catalog need the
// width) and Timeclock's Reports (side-by-side check, Dec 10). Proposals no longer folds it: its own left menu became
// top tabs (plan 5.11). Mission Control no longer does: in the shell it is only the Screens page (cut list A5).
const WIDE_MODULES = ['/rack-builder', '/calculator/origin', '/timeclock/admin/reports'];
/** On phones the sidebar is a drawer over the page: close it once a link has taken you somewhere (Dec 10). */
function CloseMenuOnNavigate({ location }: { location: string }) {
  const { isMobile, setOpenMobile } = useSidebar();
  useEffect(() => {
    if (isMobile) setOpenMobile(false);
  }, [location, isMobile, setOpenMobile]);
  return null;
}

function WideModules({ location }: { location: string }) {
  const { open, setOpen, isMobile } = useSidebar();
  const folded = useRef(false);
  const wide = WIDE_MODULES.some((p) => location === p || location.startsWith(`${p}/`));
  useEffect(() => {
    if (isMobile) return;
    if (wide && open && !folded.current) {
      folded.current = true;
      setOpen(false);
    } else if (!wide && folded.current) {
      folded.current = false;
      setOpen(true);
    }
    // Only react to moving between modules, not to the person toggling the sidebar.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wide, isMobile]);
  const wasOpen = useRef(open);
  useEffect(() => {
    // Opened by hand while in a wide module: leave it as they want it, and don't reopen it later either.
    if (wide && open && !wasOpen.current && folded.current) folded.current = false;
    wasOpen.current = open;
  }, [open, wide]);
  return null;
}

