// The phone's one floating bar (D-50): which app, if any, holds it right now. The shell draws the bar
// (PhoneNav.tsx); on OS pages (Today, Inbox, More, ...) it shows the OS tabs, and inside an app the app's section
// tabs take their place. An app's section tabs are the shared ModuleTabs (components/page-chrome.tsx): on a phone,
// the first ModuleTabs on the page claims the bar and draws its tabs into the bar's slot through a React portal, so
// the links keep the app's own router (wouter bases, Proposals' react-router) and their test ids. A second
// ModuleTabs on the same page (Admin → Data move's kinds), and the tabs of an OS page (Inbox), stay in the page.
import { createContext, useContext, useLayoutEffect, useRef, useSyncExternalStore, type ReactNode } from 'react';

interface Claim { id: string; app: string }

/** How long the bar keeps an app's places after its tabs went away, waiting for the same app to claim it again. */
export const BAR_HOLD_MS = 800;

/**
 * Who holds the bar: the first claim, by app. The bar changes hands (and plays its morph) only when the app changes:
 * the OS tabs and an app, or two apps. Moving between one app's sections never does, even when the app's tabs are
 * gone for a moment in between (its page remounts, or a section's code is still loading behind a Suspense fallback):
 * the bar is then held for the app (`holding`, the shell keeps a still copy of its places) until the same app claims
 * it again, the person leaves for an OS page, or BAR_HOLD_MS pass. Listeners hear every change.
 */
export class AppBarStore {
  private claims: Claim[] = [];
  private listeners = new Set<() => void>();
  /** The app whose places the bar shows (null: the OS tabs), held or claimed. */
  private shown: string | null = null;
  private held: string | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** Counts real changes of hands: the bar plays its morph when this moves. */
  handovers = 0;

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  };

  /** The ModuleTabs that draws into the bar (null while the bar is held or shows the OS tabs). */
  owner = () => this.claims[0]?.id ?? null;

  /** The app the bar shows (null: the OS tabs). Stays set while the bar is held. */
  holder = () => this.shown;

  /** Whether the bar is held for an app whose tabs are gone for a moment. */
  holding = () => this.held !== null && !this.claims.length;

  claim(id: string, app: string) {
    if (this.claims.some((c) => c.id === id)) return;
    this.claims.push({ id, app });
    if (this.claims[0].id === id) this.show(app);
    this.emit();
  }

  /** The same claim under a better app key (the shell learned which app this is): never a change of hands. */
  rename(id: string, app: string) {
    const c = this.claims.find((x) => x.id === id);
    if (!c || c.app === app) return;
    c.app = app;
    if (this.claims[0] === c) this.shown = app;
    this.emit();
  }

  release(id: string) {
    const was = this.owner();
    const gone = this.claims.find((c) => c.id === id);
    this.claims = this.claims.filter((c) => c.id !== id);
    if (was === id && gone) {
      if (this.claims.length) this.show(this.claims[0].app);
      else this.hold(gone.app);
    }
    this.emit();
  }

  /**
   * Where the person is, by app (the shell's): null on an OS page, which ends a hold at once (the OS tabs come
   * back); undefined when it is not known. Another app keeps the hold until that app claims the bar (one morph,
   * straight from one app to the other) or the hold runs out.
   */
  locate(app: string | null | undefined) {
    if (app === null && this.holding()) this.endHold();
  }

  private show(app: string) {
    this.clearHold();
    if (this.shown !== app) this.handovers++;
    this.shown = app;
  }

  private hold(app: string) {
    this.clearHold();
    this.held = app;
    this.timer = setTimeout(() => this.endHold(), BAR_HOLD_MS);
  }

  private clearHold() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.held = null;
  }

  private endHold() {
    if (!this.holding()) return;
    this.clearHold();
    if (this.shown !== null) this.handovers++;
    this.shown = null;
    this.emit();
  }

  private emit() {
    for (const fn of this.listeners) fn();
  }
}

export interface AppBarContextValue {
  store: AppBarStore;
  /** Where an app's tabs go: the bar's slot (null until it is in the page, or when there is no bar). */
  slot: HTMLElement | null;
  /** Below md, where the bar is the navigation. */
  phone: boolean;
  /** An OS page (Today, Inbox, More, ...): its own tabs stay in the page and the bar keeps the OS tabs. */
  osPage: boolean;
  /** The app these pages belong to (the shell's, from the path; undefined while not known): who claims the bar. */
  app?: string;
}

const AppBarContext = createContext<AppBarContextValue | null>(null);

export function AppBarProvider({ value, children }: { value: AppBarContextValue; children: ReactNode }) {
  return <AppBarContext.Provider value={value}>{children}</AppBarContext.Provider>;
}

export function useAppBarContext() {
  return useContext(AppBarContext);
}

const noop = () => () => {};

/** Whether some app holds the bar, or it is held for one (the shell then hides the OS tabs). */
export function useAppBarTaken(store: AppBarStore) {
  return useSyncExternalStore(store.subscribe, () => store.holder() !== null);
}

/**
 * Claims the bar for this ModuleTabs while `eligible` (a phone, a bar to draw into, not an OS page). Returns true
 * while this one holds it. The claim is made before the first paint, so the tabs never flash in the page. The claim
 * is by app (the shell's app for the path, else `fallback`), so pages of one app share the bar without a morph.
 */
export function useAppBarClaim(id: string, fallback: string, eligible: boolean) {
  const ctx = useAppBarContext();
  const store = ctx?.store;
  const app = ctx?.app ?? fallback;
  const appRef = useRef(app);
  appRef.current = app;
  useLayoutEffect(() => {
    if (!store || !eligible) return;
    store.claim(id, appRef.current);
    return () => store.release(id);
  }, [store, id, eligible]);
  useLayoutEffect(() => {
    if (store && eligible) store.rename(id, app);
  }, [store, id, eligible, app]);
  return useSyncExternalStore(store ? store.subscribe : noop, () => (store ? store.owner() === id : false), () => false);
}
