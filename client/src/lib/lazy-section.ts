// An app's section pages, loaded on demand like React.lazy, that can be fetched ahead of time: once an app is open
// its other sections load in the background (usePreloadSections), and a section whose code is already here renders
// straight away instead of through a Suspense fallback. So moving between an app's sections does not blank the
// page, and the phone bar never sees the app's tabs go away (shell/app-bar.tsx).
import { createElement, lazy, useEffect, useState, type ComponentType } from 'react';

export type LazySection<P> = ComponentType<P> & { preload: () => Promise<unknown> };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function lazySection<P extends object = any>(factory: () => Promise<{ default: ComponentType<P> }>): LazySection<P> {
  let loaded: ComponentType<P> | null = null;
  let loading: Promise<{ default: ComponentType<P> }> | null = null;
  const load = () => {
    loading ??= factory().then((m) => { loaded = m.default; return m; }, (e) => { loading = null; throw e; });
    return loading;
  };
  const Lazy = lazy(load);
  function Section(props: P) {
    // Chosen once per mount, so a section never remounts when its code arrives.
    const [Component] = useState<ComponentType<P>>(() => loaded ?? Lazy);
    return createElement(Component, props);
  }
  Section.preload = load;
  return Section as LazySection<P>;
}

/** Loads these sections in the background once the browser is idle (each at most once). */
export function usePreloadSections(sections: ReadonlyArray<{ preload: () => Promise<unknown> }>) {
  useEffect(() => {
    const run = () => { for (const s of sections) s.preload().catch(() => {}); };
    const w = window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number; cancelIdleCallback?: (id: number) => void };
    if (w.requestIdleCallback) {
      const id = w.requestIdleCallback(run, { timeout: 2000 });
      return () => w.cancelIdleCallback?.(id);
    }
    const t = window.setTimeout(run, 300);
    return () => window.clearTimeout(t);
    // The list is a module-level constant in each app.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}
