// Every signed-in module shares one global header and a page toolbar.
import { MessageLauncher } from '@/messages/Launcher';
import { AppBackProvider } from './AppBack';
import { PageRow, PageSlots, usePageSlots } from './PageTools';
import { ModuleTabs } from '@/components/page-chrome';
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { PilotUser, PilotSlot, pilotAppName, pilotPage } from './PilotHeader';
import { Link, useLocation, useSearch } from 'wouter';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Bug, History, Bell, ChevronsUpDown, LogOut, MessageSquarePlus, Moon, Sun, UserCog } from 'lucide-react';
import {
  Sidebar, SidebarContent, SidebarFooter, SidebarHeader,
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
import { cn } from '@/lib/utils';
import type { ModuleWithLevel } from '@/lib/types';
import { DesktopDirectory, SidebarAvatar } from './AppDirectory';
import { buildNav, currentModule, isOsPage } from './nav-model';
import { RouteData } from './RouteData';
import { SectionChange, useRouteReveal } from './useRouteReveal';
import { BugComposer, reportBug } from './ReportBugButton';
import { FeedbackComposer } from './FeedbackComposer';
import { AppsPanel } from './AppsPanel';
import { useIsPhone } from '@/components/ds/use-phone';
import { FabOutlet, FabProvider } from '@/components/ds/fab';
import { BrandLogo } from '@/components/brand-logo';
import { scrollPageTop } from '@/lib/scroll-page';
import { SidebarSearch, SidebarSettings, SearchShortcut } from './SidebarTools';

export function AppShell({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const [location] = useLocation();
  const { data: allModules = [] } = useQuery<ModuleWithLevel[]>({ queryKey: ['/api/modules'] });
  const search = useSearch();
  const pilot = pilotPage(location, search);
  const [pilotSlot, setPilotSlot] = useState<HTMLDivElement | null>(null);
  const groups = user ? buildNav(user, allModules) : [];
  const slots = usePageSlots();
  const phone = useIsPhone();
  const tablet = useTouchTablet();
  const drawer = phone || tablet;
  const editor = /^\/layout\/plans\/[^/]+\/?$/.test(location);
  const immersive = tablet && editor;
  const finance = /^\/(?:balances|accounting|payments|invoices)(?:\/|$)/.test(location);
  const shared = location !== '/messages' && !pilot && !editor && location !== '/design';
  // Reset only on phone path changes. Keep filter, modal and in-page anchor navigation intact.
  useLayoutEffect(() => {
    if (!phone || window.location.hash) return;
    scrollPageTop('instant');
    document.querySelector('[data-shell-main]')?.scrollTo({ top: 0, behavior: 'instant' });
  }, [phone, location]);
  const osPage = isOsPage(location);
  const app = osPage ? null : currentModule(groups, location);
  const activityKey = location === '/inbox' || location.startsWith('/inbox/') ? 'missioncontrol'
    : location === '/conduit' ? 'conduit'
    : app?.key === 'calculator' ? (/^\/(?:calculator\/)?kgear/.test(location) ? 'kgear' : 'origin')
    : app?.key === 'settings' ? undefined : app?.key;
  const showActivity = activityKey && user?.kind !== 'device';
  const appLabel = finance ? 'Finance' : app?.label ?? 'ProTech OS';
  const { main, changeSection } = useRouteReveal(location, search);
  return (
    <PilotUser.Provider value={user}>
    <AppBackProvider>
    <FabProvider>
      <SidebarProvider isMobile={drawer}>
        <SearchShortcut />
        <AppDrawer />
        {!drawer && <Sidebar collapsible="icon" data-testid="sidebar">
          <SidebarHeader data-sidebar-search-area>
            <Link href="/" className="flex items-center gap-2 px-1 py-1.5" data-testid="link-home">
              <BrandLogo className="h-8 group-data-[collapsible=icon]:hidden dark:group-data-[collapsible=icon]:hidden" />
              <img src="/favicon.png" alt="" className="hidden size-7 rounded group-data-[collapsible=icon]:block" />
            </Link>
            <SidebarSearch />
          </SidebarHeader>
          <SidebarContent className="os-sidebar-scroll">
            <DesktopDirectory />
          </SidebarContent>
          <SidebarFooter>
            <div className="os-profile flex items-center gap-1 group-data-[collapsible=icon]:flex-col-reverse">
              <UserMenu />
              <SidebarSettings />
            </div>
          </SidebarFooter>
        </Sidebar>}
        <WideModules location={location} />
        <CloseMenuOnNavigate location={location} />
        <PageSlots.Provider value={shared ? slots : null}>
        <SidebarInset className={immersive ? 'min-w-0 pt-[var(--top-row-start)]' : 'min-w-0'}>
          {!immersive && (
            <header data-pilot={pilot ?? undefined} data-shell-header data-has-activity={showActivity || undefined} className="top-row top-row-divider sticky top-0 z-20 flex gap-2 bg-background px-3 sm:px-4 max-[30rem]:data-[has-activity]:gap-0">
              <SidebarTrigger data-testid="button-sidebar-toggle" />
              <span className="pilot-app min-w-0 max-sm:line-clamp-2 max-sm:leading-tight sm:truncate" data-testid="text-app-title">
                {pilot ? pilotAppName(pilot) : appLabel}
              </span>
              {/* At 320px the six 28px squares leave two lines for the name.
                  Extend their hit areas vertically without crossing adjacent controls. */}
              <div data-has-activity={showActivity || undefined} className={cn(
                'shell-actions ml-auto flex shrink-0 items-center gap-1',
                showActivity && 'max-[30rem]:gap-0 max-[25rem]:[--spacing-control-standard:8.75vw]!',
                // Keep message and notification counts above their own icons.
                showActivity && 'max-[25rem]:[&>*>span.absolute]:-top-2 max-[25rem]:[&>*>span.absolute]:right-0 max-[25rem]:[&>*>span.absolute]:px-px max-[25rem]:[&>*>span.absolute]:leading-3',
                showActivity && 'max-[21rem]:*:min-w-0! max-[21rem]:*:min-h-0! max-[21rem]:*:before:absolute max-[21rem]:*:before:inset-x-0 max-[21rem]:*:before:-inset-y-2',
              )}>
                {user && user.kind !== 'device' && (
                  <Button type="button" variant="ghost" size="icon" title="Report a bug" aria-label="Report a bug"
                    data-testid="button-report-bug" onClick={reportBug}>
                    <Bug aria-hidden />
                  </Button>
                )}
                {user && (
                  <FeedbackComposer key={'feedback-' + user.id} app={appLabel} canReview={user.isAdmin}>
                    <Button variant="ghost" size="icon" aria-label="Give feedback" title="Give feedback" data-testid="button-feedback">
                      <MessageSquarePlus aria-hidden />
                    </Button>
                  </FeedbackComposer>
                )}
                {showActivity && (
                  <Button asChild variant="ghost" size="icon" aria-label="Activity" title="Activity" data-testid={'app-activity-' + activityKey}>
                    <Link href={'/activity/' + activityKey}><History aria-hidden /></Link>
                  </Button>
                )}
                <ThemeMenu />
                {user && user.kind !== 'device' && <MessageLauncher key={user.id} userId={user.id} compact={drawer} />}
                <NotificationBell />
              </div>
            </header>
          )}
          {shared && <PageRow />}
          {shared && finance && user && (user.isAdmin || (user.access.balances ?? 'none') !== 'none') &&
            <ModuleTabs label="Finance sections" tabs={[
              { label: 'Invoices', href: '/invoices' }, { label: 'Payments', href: '/payments' },
              { label: 'Accounting', href: '/accounting' },
              { label: 'Account balances', href: '/balances', hidden: (user.access.balances ?? 'none') === 'none' },
            ]} />}
          {pilot && <div className="pilot-slot" ref={setPilotSlot} />}
          <main ref={main} data-shell-main data-project-sections={phone && /^\/jobs(?:\/|$)/.test(location) ? '' : undefined} className={location === '/messages' ? 'messages-main' : 'flex-1 p-4 sm:p-6'}>
            <SectionChange.Provider value={changeSection}>
              <PilotSlot.Provider value={pilot ? pilotSlot : null}>{children}</PilotSlot.Provider>
            </SectionChange.Provider>
            <RouteData />
          </main>
        </SidebarInset>
        </PageSlots.Provider>
        {user && user.kind !== 'device' && <BugComposer key={user.id + location} app={appLabel} admin={user.isAdmin} />}
        <FabOutlet />
      </SidebarProvider>
    </FabProvider>
    </AppBackProvider>
    </PilotUser.Provider>
  );
}

function NotificationBell() {
  const { data } = useQuery<{ unread: number; crewSignal?: string }>({ queryKey: ['/api/notifications'], refetchInterval: 60_000 });
  const previous = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!data) return;
    const next = data.crewSignal ?? '';
    // A hint carries no visit details. Only a mounted plan observes it, and
    // every refetch is checked against the user's current permissions.
    if (previous.current !== undefined && previous.current !== next) {
      window.dispatchEvent(new Event('protech:crew-refresh'));
    }
    previous.current = next;
  }, [data]);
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
  async function logout() {
    await post('/api/auth/logout');
    window.dispatchEvent(new Event('protech:messages-logout'));
    qc.clear();
    navigate('/login');
  }
  return (
    <SidebarMenu className="min-w-0 flex-1">
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <SidebarMenuButton size="lg" data-testid="button-user-menu">
              <SidebarAvatar name={user.name} />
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

