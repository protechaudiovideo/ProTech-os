import { AppBackProvider, AppBackButton } from "./AppBack";
// The ProTech OS shell (plan §5): sidebar with only the modules this person may open, global
// search, notifications, light/dark switch and the account menu. On phones (below md) a floating bottom bar is the
// main way around and a page's + button floats above the bar (D-45: PhoneNav.tsx, components/ds/fab.tsx). Inside an
// app the bar shows the app's sections and the header names the app (D-50: app-bar.tsx). In place of the sidebar,
// phones and touch tablets have the side panel: every app, the same list as the Apps page, swiped in from the left edge or opened with
// the header's menu button (D-51: AppsPanel.tsx, AppDirectory.tsx). What a person can open comes from one model
// (nav-model.ts).
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { PilotUser, PilotSlot, PilotSections, pilotPage } from './PilotHeader';
import { Link, useLocation, useSearch } from 'wouter';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell, CheckSquare, ChevronsUpDown, LogOut, Moon, Sun, UserCog } from 'lucide-react';
import {
  Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupContent, SidebarGroupLabel, SidebarHeader,
  SidebarInset, SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarProvider, SidebarTrigger, useSidebar,
} from '@/components/ui/sidebar';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem,
  DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/hooks/use-auth';
import { useTouchTablet } from '@/hooks/use-touch-tablet';
import { useTheme, type ThemeChoice } from '@/hooks/use-theme';
import { post } from '@/lib/api';
import type { ModuleWithLevel } from '@/lib/types';
import { ModuleIcon } from './ModuleIcon';
import { buildNav, currentModule, isNavActive, isOsPage, phoneTabs, SETTINGS_ITEM, type NavItem } from './nav-model';
import { BottomTabBar } from './PhoneNav';
import { iosMotion } from '@/components/ds/motion';
import { BarSwitch } from './BarMotion';
import { AppsPanel } from './AppsPanel';
import { AppBarProvider, AppBarStore } from './app-bar';
import { useIsPhone } from '@/components/ds/use-phone';
import { FabOutlet, FabProvider } from '@/components/ds/fab';
import { BrandLogo } from '@/components/brand-logo';
import { scrollPageTop } from '@/lib/scroll-page';
import { SidebarSearch, SidebarSettings, SearchShortcut } from './SidebarTools';

export function AppShell({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const [location] = useLocation();
  const { data: allModules = [] } = useQuery<ModuleWithLevel[]>({ queryKey: ['/api/modules'] });
  const pilot = pilotPage(location, useSearch());
  const [pilotSlot, setPilotSlot] = useState<HTMLDivElement | null>(null);
  const groups = user ? buildNav(user, allModules) : [];
  const tabs = user ? phoneTabs(user) : [];
  const inboxUser = !!user && (user.access.missioncontrol ?? 'none') !== 'none';
  // The phone bar's state (D-50): which app's tabs hold it, and the slot they are drawn into.
  const [store] = useState(() => new AppBarStore());
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  const phone = useIsPhone();
  const tablet = useTouchTablet();
  const drawer = phone || tablet;
  // These modules keep their section links in the page and the bottom edge for local actions.
  const inlineSections = phone && /^\/(inventory|protrack|jobs|calculator|rack-builder)(?:\/|$)/.test(location);
  const layoutEditor = /^\/layout\/plans\/[^/]+\/?$/.test(location);
  const immersive = tablet && /^\/layout(?:\/|$)/.test(location);
  const showBar = !pilot && tabs.length > 0 && !inlineSections && !layoutEditor;
  // Reset only on phone path changes. Keep filter, modal and in-page anchor navigation intact.
  useLayoutEffect(() => {
    if (!phone || window.location.hash) return;
    scrollPageTop('instant');
    document.querySelector('[data-shell-main]')?.scrollTo({ top: 0, behavior: 'instant' });
  }, [phone, location]);
  const osPage = isOsPage(location);
  const app = osPage ? null : currentModule(groups, location);
  const appKey = app?.label;
  const main = useRef<HTMLElement>(null);
  const section = appKey ?? location.split('/')[1];
  const previous = useRef(section);
  useLayoutEffect(() => {
    const changed = section !== previous.current;
    previous.current = section;
    const content = main.current;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    if (!changed || !content || reduced.matches || !content.animate) return;

    // Never hide or remount the page. Wait for the lazy route, not a network
    // request, and never transform the ancestor of fixed controls.
    let animation: Animation | undefined;
    const reveal = () => {
      if (content.querySelector('[data-app-opening]')) return;
      observer.disconnect();
      if (!reduced.matches) animation = content.animate([{ opacity: .84 }, { opacity: 1 }], {
        duration: iosMotion.results.enter, easing: iosMotion.easeOut,
      });
    };
    const observer = new MutationObserver(reveal);
    observer.observe(content, { childList: true, subtree: true });
    reveal();
    return () => { observer.disconnect(); animation?.cancel(); };
  }, [section]);
  const bar = useMemo(() => ({ store, slot: showBar ? slot : null, phone, osPage, app: appKey }), [store, slot, showBar, phone, osPage, appKey]);
  // An OS page ends a hold on the bar at once (app-bar.tsx); another app's page lets that app take it over.
  useLayoutEffect(() => { store.locate(osPage || !showBar ? null : appKey); }, [store, osPage, showBar, appKey]);

  return (
    <AppBarProvider value={bar}>
    <PilotUser.Provider value={user}>
    <AppBackProvider>
    <FabProvider>
      <SidebarProvider isMobile={drawer}>
        <SearchShortcut />
        {phone && <BarSwitch location={location} app={osPage ? "os" : section} store={store} />}
        <AppDrawer />
        {!drawer && <Sidebar collapsible="icon" data-testid="sidebar">
          <SidebarHeader data-sidebar-search-area>
            <Link href="/" className="flex items-center gap-2 px-1 py-1.5" data-testid="link-home">
              <BrandLogo className="h-8 group-data-[collapsible=icon]:hidden dark:group-data-[collapsible=icon]:hidden" />
              <img src="/favicon.png" alt="" className="hidden size-7 rounded group-data-[collapsible=icon]:block" />
            </Link>
            <SidebarSearch />
          </SidebarHeader>
          <SidebarContent>
            {groups.map((g) => (
              <SidebarGroup key={g.key}>
                {g.label && <SidebarGroupLabel>{g.label}</SidebarGroupLabel>}
                <SidebarGroupContent>
                  <SidebarMenu>
                    {g.items.filter(item => item.key !== SETTINGS_ITEM.key).map((item) => (item.count === 'inbox' ? (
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
            <div className="flex items-center gap-1 group-data-[collapsible=icon]:flex-col-reverse">
              <UserMenu />
              <SidebarSettings />
            </div>
          </SidebarFooter>
        </Sidebar>}
        <WideModules location={location} />
        <CloseMenuOnNavigate location={location} />
        <SidebarInset className={immersive ? 'min-w-0 pt-[var(--top-row-start)]' : 'min-w-0'}>
          {!immersive && (
            <header data-pilot={pilot ?? undefined} data-shell-header className="top-row top-row-divider sticky top-0 z-20 flex gap-2 bg-background px-3 sm:px-4">
              <div className="shell-menu-stack"><SidebarTrigger data-testid="button-sidebar-toggle" />{!pilot && <AppBackButton compact />}</div>
              {/* Phones: the app you are in, by name (its sections are in the bottom bar). */}
              {pilot ? <PilotSections kind={pilot} /> : app && (
                <span className="flex min-w-0 items-center gap-1.5 text-[15px] font-semibold leading-5 md:hidden" data-testid="text-app-title">
                  <span className="truncate">{app.label}</span>
                </span>
              )}
              <div className="ml-auto flex items-center gap-1">
                <ThemeMenu />
                <NotificationBell />
              </div>
            </header>
          )}
          {pilot && <div className="pilot-slot" ref={setPilotSlot} />}
          <main ref={main} data-shell-main data-project-sections={phone && /^\/jobs(?:\/|$)/.test(location) ? '' : undefined} className="flex-1 p-4 sm:p-6">
            <PilotSlot.Provider value={pilot ? pilotSlot : null}>{children}</PilotSlot.Provider>
          </main>
        </SidebarInset>
        {/* Phones: the bottom tab bar and the page's + button (both md:hidden). */}
        {showBar && <BottomTabBar tabs={tabs} location={location} inboxUser={inboxUser} store={store} slotRef={setSlot} />}
        <FabOutlet />
      </SidebarProvider>
    </FabProvider>
    </AppBackProvider>
    </PilotUser.Provider>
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
    <SidebarMenu className="min-w-0 flex-1">
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <SidebarMenuButton size="lg" data-testid="button-user-menu">
              <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-primary text-xs font-semibold text-primary-foreground">{initials}</span>
              <span className="grid min-w-0 flex-1 text-left text-sm leading-tight">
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
            <DropdownMenuItem onSelect={() => navigate('/account')} data-testid="menu-account"><UserCog /> My Profile</DropdownMenuItem>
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
// top tabs (plan 5.11).
const WIDE_MODULES = ['/rack-builder', '/calculator/origin', '/timeclock/admin/reports', '/layout/plans'];
/** Phones and tablets use the same left-edge gesture, menu state and shortcuts. */
function AppDrawer() {
  const { isMobile, openMobile, setOpenMobile } = useSidebar();
  if (!isMobile) return null;
  return <AppsPanel open={openMobile} onOpenChange={setOpenMobile} />;
}

/** Close the drawer once a link has taken you somewhere. */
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

