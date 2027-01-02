import { createContext, useContext, useLayoutEffect, useMemo, useState, type ComponentType, type ReactNode } from 'react';
import { useLocation } from 'wouter';
import {
  Banknote, Bell, MessagesSquare, BookOpenCheck, CalendarCheck, CheckSquare, LayoutGrid, Palette, Receipt,
  Settings, Speaker, Sunrise, UserCog, type LucideIcon,
} from 'lucide-react';
import { MODULES } from '@shared/modules';
import { MODULE_HOME } from '@/lib/module-home';
import { ModuleIcon } from './ModuleIcon';

const extras: Record<string, [string, LucideIcon]> = {
  '': ['Today', Sunrise], inbox: ['Inbox', CheckSquare], 'my-day': ['My Day', CalendarCheck],
  settings: ['Settings', Settings], admin: ['Settings', Settings], 'job-settings': ['Settings', Settings],
  messages: ['Messages', MessagesSquare], notifications: ['Notifications', Bell], account: ['My Profile', UserCog], calculator: ['Speaker & Amp Calculator', Speaker],
  invoices: ['Invoices', Receipt], payments: ['Payments', Banknote], accounting: ['Accounting', BookOpenCheck],
  design: ['Design System', Palette], more: ['Apps', LayoutGrid],
};

// Read the full route outside each app's nested router. Share one delay across
// consecutive fallbacks (session, module code, profile), even on a direct link.
const OpeningRoute = createContext({ path: '/', started: 0, mounted: 0 });
export function AppOpeningScope({ children }: { children: ReactNode }) {
  const [path] = useLocation();
  const value = useMemo(() => ({ path, started: 0, mounted: 0 }), [path]);
  return <OpeningRoute.Provider value={value}>{children}</OpeningRoute.Provider>;
}

export function AppOpening() {
  const route = useContext(OpeningRoute);
  const [shown, setShown] = useState(false);
  useLayoutEffect(() => {
    route.mounted++;
    route.started ||= performance.now();
    const left = 160 - (performance.now() - route.started);
    setShown(left <= 0);
    const timer = left > 0 ? window.setTimeout(() => setShown(true), left) : undefined;
    return () => {
      clearTimeout(timer);
      route.mounted--;
      // A replacement fallback can mount within this same React commit.
      queueMicrotask(() => { if (!route.mounted) route.started = 0; });
    };
  }, [route]);

  // Keep the shell's opening marker during the grace period without painting
  // a spinner, announcing a load or delaying real content by a single frame.
  if (!shown) return <div hidden data-app-opening="" />;
  const segment = route.path.split('/')[1] ?? '';
  const module = MODULES.find(m => MODULE_HOME[m.key]?.paths.includes('/' + segment));
  const [name, Icon] = extras[segment] ?? [module?.name ?? 'ProTech OS', LayoutGrid];
  return (
    <div data-app-opening="" data-testid="app-opening" role="status" aria-label={`Loading ${name}`}
      className="flex min-h-[60dvh] flex-col items-center justify-center gap-3 text-brand">
      <div aria-hidden className="relative grid size-12 place-items-center">
        <span data-loading-ring="" className="absolute inset-0 rounded-full border-2 border-current/20 border-t-current motion-safe:animate-spin" />
        {module ? <ModuleIcon name={module.icon} className="size-5" /> : <Icon className="size-5" />}
      </div>
      <span className="text-[13px] font-medium text-muted-foreground">Loading</span>
    </div>
  );
}

/** Load just the selected app. A normal state update lets its first render
 * start as soon as the import resolves, without waiting for a second Suspense
 * reveal. Keep only the code between visits. Data belongs to the app. */
export function loadApp<P extends object>(importApp: () => Promise<{ default: ComponentType<P> }>) {
  let loaded: ComponentType<P> | undefined;
  let pending: Promise<ComponentType<P>> | undefined;
  function load() {
    pending ??= importApp().then(m => loaded = m.default, error => {
      pending = undefined;
      throw error;
    });
    return pending;
  }
  function Entry(props: P) {
    const [Page, setPage] = useState(() => loaded);
    const [failure, setFailure] = useState<Error>();
    useLayoutEffect(() => {
      if (Page) return;
      let current = true;
      load().then(component => {
        if (current) setPage(() => component);
      }, error => {
        if (current) setFailure(error instanceof Error ? error : new Error('Could not open app'));
      });
      return () => { current = false; };
    }, [Page]);
    if (failure) throw failure;
    return Page ? <Page {...props} /> : <AppOpening />;
  }
  Entry.preload = load;
  return Entry;
}
