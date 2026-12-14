// Fab, the floating + button (docs/design-system/component-BottomTabBar.md): 56px, brand, above the phone tab bar,
// doing the page's main "new" action (Add package, New job, Take photo). Phones only; on desktop the same action is
// the PageHeader's primary button.
//
// A page registers it with a hook; the shell draws it (FabOutlet) and gives the page room under its last line:
//
//   useFab({ label: 'Add package', icon: Plus, onClick: () => setAdding(true) });
//   useFab({ label: 'New job', href: '/jobs/new' });
//   useFab(canAdd ? { label: 'Add item', onClick } : null);   // null: no button
//
// The latest page to register wins; the button goes away when the page unmounts. `Fab` is the plain button, for the
// /design showcase or a page that places its own.
//
// Liquid Glass (D-46): the button is tinted glass in the brand blue (the kit's GlassLayer on our own button or link),
// that holds still (it floats over the list, and swelling glass melts into glass passing under it); a press scales
// it as before. Without WebGL2 it keeps its solid CSS look.
import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type ComponentType, type ReactNode } from 'react';
import { Link } from 'wouter';
import { Plus } from 'lucide-react';
import { cn } from '@/lib/utils';
import { GlassLayer, useGlassHost } from '@/components/ui/glass';

export interface FabOptions {
  /** The action, read out and shown as the tooltip ("Add package"). */
  label: string;
  icon?: ComponentType<{ className?: string }>;
  onClick?: () => void;
  /** Go to this address instead of running onClick. */
  href?: string;
  testId?: string;
}

const fabClass = 'flex size-14 items-center justify-center rounded-full bg-brand text-on-brand shadow-sheet hover:bg-brand-hover active:scale-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand transition-transform';

export function Fab({ label, icon: Icon = Plus, onClick, href, testId = 'button-fab', className }: FabOptions & { className?: string }) {
  const glass = useGlassHost<HTMLElement>(true);
  const inner = (
    <>
      {/* It floats over the list: it does not swell, so buttons passing under it never melt into it. */}
      {glass.on && <GlassLayer material="tinted" swell={false} pull={false} disabled={glass.covered} />}
      <Icon className="size-6" />
    </>
  );
  const host = { 'data-glass-host': glass.on ? '' : undefined, className: cn(fabClass, className) };
  if (href) return <Link ref={glass.ref as (el: HTMLAnchorElement | null) => void} href={href} aria-label={label} title={label} {...host} data-testid={testId} onClick={onClick}>{inner}</Link>;
  return <button ref={glass.ref as (el: HTMLButtonElement | null) => void} type="button" aria-label={label} title={label} {...host} data-testid={testId} onClick={onClick}>{inner}</button>;
}

type Registry = { set: (id: string, opts: FabOptions | null) => void; current: FabOptions | null };
const FabContext = createContext<Registry | null>(null);

/** Holds the page's + button; the shell wraps everything in it. */
export function FabProvider({ children }: { children: ReactNode }) {
  const [entries, setEntries] = useState<Array<[string, FabOptions]>>([]);
  const set = useCallback((id: string, opts: FabOptions | null) => {
    setEntries((list) => {
      const rest = list.filter(([k]) => k !== id);
      return opts ? [...rest, [id, opts]] : rest.length === list.length ? list : rest;
    });
  }, []);
  const current = entries.length ? entries[entries.length - 1]![1] : null;
  const value = useMemo(() => ({ set, current }), [set, current]);
  return <FabContext.Provider value={value}>{children}</FabContext.Provider>;
}

/** Shows this page's + button above the phone tab bar while the page is open. Pass null for none. */
export function useFab(opts: FabOptions | null) {
  const ctx = useContext(FabContext);
  const set = ctx?.set;
  const id = useId();
  const latest = useRef(opts);
  latest.current = opts;
  const key = opts ? [opts.label, opts.href ?? '', opts.testId ?? ''].join('\u0000') : null;
  const icon = opts?.icon;
  useEffect(() => {
    if (!set) return;
    if (key === null) return set(id, null);
    const o = latest.current!;
    set(id, { label: o.label, icon: o.icon, href: o.href, testId: o.testId, onClick: () => latest.current?.onClick?.() });
    return () => set(id, null);
  }, [set, id, key, icon]);
}

/** Where the shell draws the registered + button: phones only, above the tab bar and any module floating bar. */
export function FabOutlet() {
  const ctx = useContext(FabContext);
  const fab = ctx?.current ?? null;
  useEffect(() => {
    if (!fab) return;
    document.documentElement.setAttribute('data-fab', '');
    return () => document.documentElement.removeAttribute('data-fab');
  }, [fab]);
  if (!fab) return null;
  return (
    <div
      className="fixed z-30 md:hidden"
      // Sheets and menus that open over the button picture the page under it, not the button's own glass.
      data-glass-skip=""
      style={{ right: 'max(16px, env(safe-area-inset-right))', bottom: 'calc(16px + var(--shell-bottom-inset) + var(--shell-fab-lift))' }}
      data-testid="fab-outlet"
    >
      <Fab {...fab} />
    </div>
  );
}
