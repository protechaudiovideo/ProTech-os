// The phone's one floating bar (D-50): which app, if any, holds it right now. The shell draws the bar
// (PhoneNav.tsx); on OS pages (Today, Inbox, More, ...) it shows the OS tabs, and inside an app the app's section
// tabs take their place. An app's section tabs are the shared ModuleTabs (components/page-chrome.tsx): on a phone,
// the first ModuleTabs on the page claims the bar and draws its tabs into the bar's slot through a React portal, so
// the links keep the app's own router (wouter bases, Proposals' react-router) and their test ids. A second
// ModuleTabs on the same page (Admin → Data move's kinds), and the tabs of an OS page (Inbox), stay in the page.
import { createContext, useContext, useLayoutEffect, useSyncExternalStore, type ReactNode } from 'react';

interface Claim { id: string; label: string }

/** Who holds the bar: the first claim. Listeners hear every change. */
export class AppBarStore {
  private claims: Claim[] = [];
  private listeners = new Set<() => void>();
  /** The label of the app that held the bar last, so moving between pages of one app does not replay the morph. */
  private last: string | null = null;
  private lastId: string | null = null;
  /** Whether the bar's content should play the morph when it appears (a different app, or back from the OS). */
  morph = false;

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  };

  owner = () => this.claims[0]?.id ?? null;

  /** The label of the app holding the bar (null: the OS tabs). */
  ownerLabel = () => this.claims[0]?.label ?? null;

  claim(id: string, label: string) {
    if (this.claims.some((c) => c.id === id)) return;
    this.claims.push({ id, label });
    // (The same id again is React's strict-mode re-run of the effect: keep what was decided.)
    if (this.claims[0].id === id && this.lastId !== id) {
      this.morph = this.last !== label;
      this.last = label;
      this.lastId = id;
    }
    this.emit();
  }

  release(id: string) {
    const was = this.owner();
    this.claims = this.claims.filter((c) => c.id !== id);
    if (was === id && !this.claims.length) {
      // Back to the OS tabs. Keep `last` for one moment: a page of the same app that mounts in this same commit
      // claims straight away and should not morph. Anything later is a real return to the OS.
      const label = this.last;
      queueMicrotask(() => { if (!this.claims.length && this.last === label) this.last = null; });
    }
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
}

const AppBarContext = createContext<AppBarContextValue | null>(null);

export function AppBarProvider({ value, children }: { value: AppBarContextValue; children: ReactNode }) {
  return <AppBarContext.Provider value={value}>{children}</AppBarContext.Provider>;
}

export function useAppBarContext() {
  return useContext(AppBarContext);
}

const noop = () => () => {};

/** Whether some app holds the bar (the shell then hides the OS tabs). */
export function useAppBarTaken(store: AppBarStore) {
  return useSyncExternalStore(store.subscribe, () => store.owner() !== null);
}

/**
 * Claims the bar for this ModuleTabs while `eligible` (a phone, a bar to draw into, not an OS page). Returns true
 * while this one holds it. The claim is made before the first paint, so the tabs never flash in the page.
 */
export function useAppBarClaim(id: string, label: string, eligible: boolean) {
  const ctx = useAppBarContext();
  const store = ctx?.store;
  useLayoutEffect(() => {
    if (!store || !eligible) return;
    store.claim(id, label);
    return () => store.release(id);
  }, [store, id, label, eligible]);
  return useSyncExternalStore(store ? store.subscribe : noop, () => (store ? store.owner() === id : false), () => false);
}
