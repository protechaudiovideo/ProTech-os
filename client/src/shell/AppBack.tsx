import { createContext, useCallback, useContext, useLayoutEffect, useRef, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { ChevronLeft } from 'lucide-react';
import { useLocation, useSearch } from 'wouter';
import { appRoot, backTarget } from './back-routes';
import './app-back.css';

const Back = createContext<(() => void) | null>(null);
export const useAppBack = () => useContext(Back);
const current = () => window.location.pathname + window.location.search;

// A route can appear several times in a single trip. Prefer the browser's entry
// identity when available, without adding anything to a router's history.state.
function entry() {
  const key = (window as Window & { navigation?: { currentEntry?: { key: string } | null } })
    .navigation?.currentEntry?.key;
  return { key, route: current() };
}

// Only traverse entries observed within this shell. A bookmark, refresh or external
// link must never send the user out of ProTech OS. Leave router-owned history.state intact.
export function AppBackProvider({ children }: { children: ReactNode }) {
  const [path, navigate] = useLocation();
  useSearch(); // Subscribe to query-only changes, retaining the exact URL encoding.
  const route = current();
  const fallback = backTarget(route);
  const entries = useRef([entry()]);
  const cursor = useRef(0);
  useLayoutEffect(() => {
    const push = () => {
      entries.current.splice(cursor.current + 1, Infinity, entry());
      cursor.current++;
    };
    const replace = () => { entries.current[cursor.current] = entry(); };
    const pop = () => {
      const next = entry();
      const trail = entries.current;
      // Nested routers sometimes signal a completed push with a synthetic pop.
      if (!next.key && trail[cursor.current].route === next.route) return;
      const i = next.key ? trail.findIndex(item => item.key === next.key)
        : trail.slice(0, cursor.current).findLastIndex(item => item.route === next.route);
      if (i >= 0) cursor.current = i;
      else if (!next.key && trail[cursor.current + 1]?.route === next.route) cursor.current++;
      else {
        entries.current = [next];
        cursor.current = 0;
      }
    };
    window.addEventListener('pushState', push);
    window.addEventListener('replaceState', replace);
    window.addEventListener('popstate', pop);
    return () => {
      window.removeEventListener('pushState', push);
      window.removeEventListener('replaceState', replace);
      window.removeEventListener('popstate', pop);
    };
  }, []);

  const go = useCallback(() => {
    if (!fallback || current() !== route) return;
    // A draft can veto both the chevron and edge swipe before either travels in history.
    if (!window.dispatchEvent(new Event('protech:before-app-back', { cancelable: true }))) return;
    const trail = entries.current;
    // Follow the actual link, even when it crossed modules. Keep the drawer
    // at roots and the existing parent action on a fresh deep link.
    for (let i = cursor.current - 1; i >= 0; i--) {
      const previous = trail[i].route;
      if (previous !== route && (previous.split('?')[0] !== window.location.pathname || backTarget(previous) !== fallback)) {
        if (appRoot(previous) !== appRoot(route) &&
          !window.dispatchEvent(new Event('protech:before-cross-app-back', { cancelable: true }))) break;
        window.history.go(i - cursor.current);
        return;
      }
    }
    // Inventory knows the folder's actual parent after fetching its metadata.
    const folder = path.startsWith('/inventory/location/') &&
      document.querySelector<HTMLAnchorElement>('a[data-inventory-parent]');
    if (!window.dispatchEvent(new CustomEvent('protech:parent', { cancelable: true, detail: fallback }))) return;
    navigate(folder ? folder.pathname + folder.search : fallback, { replace: true });
  }, [route, path, fallback, navigate]);
  return <Back.Provider value={fallback ? go : null}>{children}</Back.Provider>;
}

export function AppBackButton({ compact = false }: { compact?: boolean }) {
  const go = useAppBack();
  const [path] = useLocation();
  const search = useSearch();
  const clients = path === '/purchasing' && new URLSearchParams(search).has('client');
  return go ? (
    <Button surface="back" type="button" data-no-edge-swipe="" data-tap="inline" aria-label={clients ? 'Go back to all clients' : 'Go back'} data-app-back={compact ? 'toolbar' : 'title'} onClick={go}>
      <ChevronLeft size={20} strokeWidth={2.5} aria-hidden />
    </Button>
  ) : null;
}
