// The ProTech OS shell (plan §5): sidebar with only the modules this person may open, global
// search, notifications, light/dark switch and the account menu. On phones (below md) a floating bottom bar is the
// main way around and a page's + button floats above the bar (D-45: PhoneNav.tsx, components/ds/fab.tsx). Inside an
// app the bar shows the app's sections and the header names the app (D-50: app-bar.tsx). In place of the sidebar,
// phones have the side panel: every app, the same list as the Apps page, swiped in from the left edge or opened with
// the header's menu button (D-51: AppsPanel.tsx, AppDirectory.tsx). What a person can open comes from one model
// (nav-model.ts).
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation } from 'wouter';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell, CheckSquare, ChevronsUpDown, LogOut, Moon, Search, Sun, UserCog } from 'lucide-react';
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
import { buildNav, currentModule, isNavActive, isOsPage, phoneTabs, type NavItem } from './nav-model';
import { BottomTabBar } from './PhoneNav';
import { AppsPanel } from './AppsPanel';
import { AppBarProvider, AppBarStore } from './app-bar';
import { useIsPhone } from '@/components/ds/use-phone';
import { FabOutlet, FabProvider } from '@/components/ds/fab';
import { BrandLogo } from '@/components/brand-logo';
import { cn } from '@/lib/utils';
import { scrollPageTop } from '@/lib/scroll-page';
import { GlassLayer, GlassSurfaceLayer, SURFACE_STYLE, surfaceHostProps, useGlassHost } from '@/components/ui/glass';
import type { GlassOptics } from '@/components/liquid-glass/glass-layer';


export function AppShell({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const [location] = useLocation();
  const { data: allModules = [] } = useQuery<ModuleWithLevel[]>({ queryKey: ['/api/modules'] });
  const groups = user ? buildNav(user, allModules) : [];
  const tabs = user ? phoneTabs(user) : [];
  const inboxUser = !!user && (user.access.missioncontrol ?? 'none') !== 'none';
  // The phone bar's state (D-50): which app's tabs hold it, and the slot they are drawn into.
  const [store] = useState(() => new AppBarStore());
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  const phone = useIsPhone();
  // Inventory keeps section links in the page and uses the bottom edge for search.
  const inventorySearch = phone && (location === '/inventory' || location.startsWith('/inventory/'));
  const showBar = tabs.length > 0 && !inventorySearch;
  // Reset only on phone path changes. Keep filter, modal and in-page anchor navigation intact.
  useLayoutEffect(() => {
    if (!phone || window.location.hash) return;
    scrollPageTop('instant');
    document.querySelector('[data-shell-main]')?.scrollTo({ top: 0, behavior: 'instant' });
  }, [phone, location]);
  const osPage = isOsPage(location);
  const app = osPage ? null : currentModule(groups, location);
  const appKey = app?.label;
  const bar = useMemo(() => ({ store, slot: showBar ? slot : null, phone, osPage, app: appKey }), [store, slot, showBar, phone, osPage, appKey]);
  // An OS page ends a hold on the bar at once (app-bar.tsx); another app's page lets that app take it over.
  useLayoutEffect(() => { store.locate(osPage || !showBar ? null : appKey); }, [store, osPage, showBar, appKey]);

  return (
    <AppBarProvider value={bar}>
    <FabProvider>
      <SidebarProvider>
        <PhonePanel />
        {!phone && <Sidebar collapsible="icon" data-testid="sidebar">
          <SidebarHeader>
            <Link href="/" className="flex items-center gap-2 px-1 py-1.5" data-testid="link-home">
              <BrandLogo className="h-8 group-data-[collapsible=icon]:hidden dark:group-data-[collapsible=icon]:hidden" />
              <img src="/favicon.png" alt="" className="hidden size-7 rounded group-data-[collapsible=icon]:block" />
            </Link>
          </SidebarHeader>
          <SidebarContent>
            {groups.map((g) => (
              <SidebarGroup key={g.key}>
                {g.label && <SidebarGroupLabel>{g.label}</SidebarGroupLabel>}
                <SidebarGroupContent>
                  <SidebarMenu>
                    {g.items.map((item) => (item.count === 'inbox' ? (
                      <InboxNav key={item.key} active={isNavActive(item, location)} />
                    ) : (
                      <SidebarMenuItem key={item.key}>
                        <SidebarMenuButton asChild isActive={isNavActive(item, location)} tooltip={item.label}>
                          <Link href={item.href} data-testid={item.testId}><NavItemIcon icon={item.icon} /><span>{item.label}</span></Link>
                        </SidebarMenuButton>
                      </SidebarMenuItem>
                    )))}
                  </SidebarMenu>
                </SidebarGroupContent>
              </SidebarGroup>
            ))}
          </SidebarContent>
          <SidebarFooter>
            <UserMenu />
          </SidebarFooter>
        </Sidebar>}
        <WideModules location={location} />
        <CloseMenuOnNavigate location={location} />
        <SidebarInset className="min-w-0">
          <header data-shell-header className="sticky top-0 z-20 flex h-14 items-center gap-2 border-b bg-background/95 px-3 backdrop-blur supports-[backdrop-filter]:bg-background/80 sm:px-4">
            <SidebarTrigger data-testid="button-sidebar-toggle" />
            {/* Phones: the app you are in, by name (its sections are in the bottom bar). */}
            {app && (
              <span className="flex min-w-0 max-w-[34%] shrink-0 items-center gap-1.5 text-[15px] font-semibold leading-5 md:hidden" data-testid="text-app-title">
                <span className="truncate">{app.label}</span>
              </span>
            )}
            <GlobalSearch />
            <div className="ml-auto flex items-center gap-1">
              <ThemeMenu />
              <NotificationBell />
            </div>
          </header>
          <main data-shell-main className="flex-1 p-4 sm:p-6">{children}</main>
        </SidebarInset>
        {/* Phones: the bottom tab bar and the page's + button (both md:hidden). */}
        {showBar && <BottomTabBar tabs={tabs} location={location} inboxUser={inboxUser} store={store} slotRef={setSlot} />}
        <FabOutlet />
      </SidebarProvider>
    </FabProvider>
    </AppBarProvider>
  );
}

/** A nav item's icon: a lucide component, or a module's icon name (shell/ModuleIcon). */
export function NavItemIcon({ icon, className }: { icon: NavItem['icon']; className?: string }) {
  if (typeof icon === 'string') return <ModuleIcon name={icon} className={className} />;
  const Icon = icon;
  return <Icon className={className} />;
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

/** The header search field's glass (D-46): clear, lightly tinted in the surface colour, bending only the header. */
const SEARCH_OPTICS: GlassOptics = { borderColor: '#000000', borderAlpha: 0.1, borderWidth: 0.5, dark: { tint: 0.6, borderColor: '#ffffff', borderAlpha: 0.18 } };

interface SearchGroup { type: string; label: string; items: Array<{ id: string; title: string; subtitle: string | null; url: string }> }

/** Federated search (TOD-040..TOD-043): grouped results from every module the person may open; arrows + Enter.
 *  Liquid Glass (D-46): the field sits in a pill of clear glass in the header, and the results open on the frosted
 *  glass surface. The input itself stays a plain input. */
function GlobalSearch() {
  const pill = useGlassHost<HTMLDivElement>(true);
  const results = useGlassHost<HTMLDivElement>(true);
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
      <div
        ref={pill.ref}
        data-glass-host={pill.on ? '' : undefined}
        className={cn('relative', pill.on && 'rounded-full border border-input bg-background/70')}
        style={pill.on ? SURFACE_STYLE : undefined}
      >
      {pill.on && <GlassLayer material="clear" tint={0.55} swell={false} pull={false} backdrop="[data-shell-header]" optics={SEARCH_OPTICS} />}
      <Search className="pointer-events-none absolute left-2.5 top-1/2 z-10 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input
        type="search"
        value={q}
        onChange={(e) => { setQ(e.target.value); setOpen(true); }}
        onFocus={() => setOpen(true)}
        onKeyDown={onKeyDown}
        placeholder={isMobile ? 'Search…' : 'Search customers, jobs, packages, stock…'}
        className={cn('h-9 pl-8', pill.on && 'rounded-full border-transparent bg-transparent shadow-none')}
        aria-label="Search"
        role="combobox"
        aria-expanded={open && q.trim().length >= 2}
        aria-controls="global-search-results"
        aria-activedescendant={flat[active] ? `search-hit-${flat[active].type}-${flat[active].id}` : undefined}
        data-testid="input-search"
      />
      </div>
      {open && q.trim().length >= 2 && (
        <div
          ref={results.ref}
          id="global-search-results"
          role="listbox"
          className={cn('absolute left-0 right-0 top-11 z-30 max-h-[70dvh] overflow-y-auto rounded-md border bg-popover text-popover-foreground shadow-md', results.on && 'flex flex-col overflow-visible rounded-xl')}
          data-testid="search-results"
          {...surfaceHostProps(results.on)}
        >
          {results.on && <GlassSurfaceLayer />}
          <div className={results.on ? 'min-h-0 overflow-y-auto overscroll-contain rounded-[inherit]' : 'contents'}>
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
// width), Timeclock's Reports (side-by-side check, Dec 10) and Layout's plan editor (D-49). Proposals no longer folds it: its own left menu became
// top tabs (plan 5.11). Mission Control no longer does: in the shell it is only the Screens page (cut list A5).
const WIDE_MODULES = ['/rack-builder', '/calculator/origin', '/timeclock/admin/reports', '/layout/plans'];
/** Phones: the side panel stands in for the sidebar, opened by the header's menu button (the sidebar's mobile state). */
function PhonePanel() {
  const { isMobile, openMobile, setOpenMobile } = useSidebar();
  if (!isMobile) return null;
  return <AppsPanel open={openMobile} onOpenChange={setOpenMobile} />;
}

/** On phones the side panel is over the page: close it once a link has taken you somewhere (Dec 10). */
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

