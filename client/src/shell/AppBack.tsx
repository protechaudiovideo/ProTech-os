import { createContext, useCallback, useContext, useLayoutEffect, useRef, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { ChevronLeft } from 'lucide-react';
import { useLocation, useSearch } from 'wouter';
import { appRoot, backTarget } from './back-routes';
import './app-back.css';

const Back = createContext<(() => void) | null>(null);
export const useAppBack = () => useContext(Back);
const current = () => window.location.pathname + window.location.search;

// Only traverse entries observed within this shell. A bookmark, refresh or external
// link must never send the user out of ProTech OS. Leave router-owned history.state intact.
export function AppBackProvider({ children }: { children: ReactNode }) {
  const [path, navigate] = useLocation();
  useSearch(); // Subscribe to query-only changes, retaining the exact URL encoding.
  const route = current();
  const fallback = backTarget(route);
  const entries = useRef([current()]);
  useLayoutEffect(() => {
    const push = () => { entries.current.push(current()); };
    const replace = () => { entries.current[entries.current.length - 1] = current(); };
    const pop = () => {
      const i = entries.current.slice(0, -1).lastIndexOf(current());
      entries.current = i < 0 ? [current()] : entries.current.slice(0, i + 1);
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
    const trail = entries.current;
    for (let i = trail.length - 2; i >= 0; i--) {
      const previous = trail[i];
      if (appRoot(previous) !== appRoot(route)) break;
      if (previous !== route && (previous.split('?')[0] !== window.location.pathname || backTarget(previous) !== fallback)) {
        window.history.go(i + 1 - trail.length);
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
