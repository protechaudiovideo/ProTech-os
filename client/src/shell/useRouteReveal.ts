import { createContext, useContext, useLayoutEffect, useReducer, useRef } from 'react';
import { iosMotion } from '@/components/ds/motion';
import { backTarget } from './back-routes';

// Local page sections use the same animation owner as URL navigation. A
// mounted tab, changing record count or a re-render is not a navigation.
export const SectionChange = createContext<() => void>(() => {});
export function useRouteSection(section: string) {
  const change = useContext(SectionChange);
  const previous = useRef(section);
  useLayoutEffect(() => {
    if (section !== previous.current) change();
    previous.current = section;
  }, [section, change]);
}

// Match the detail routes in back-routes plus editor and admin sections.
// Keep selection order stable. Search, sort, filters and hash links stay put.
const detailKeys: Record<string, string[]> = {
  '/purchasing': ['client'],
  '/photos': ['customerId', 'jobId', 'tag'],
  '/pipeline': ['inquiries', 'inquiry'],
  '/payments': ['payment'],
  '/inventory/staging': ['projectId', 'itemId'],
  '/inventory/reservations': ['projectId'],
  '/jobs/settings': ['section'],
  '/jobs/field-reports': ['projectId', 'customerId', 'jobId', 'report', 'edit'],
};
function pageKey(path: string, search: string) {
  const keys = path.startsWith('/admin/') ? ['section']
    : path.startsWith('/proposals/quotes/') ? ['tab'] : detailKeys[path];
  if (!keys || !search) return path;
  const params = new URLSearchParams(search);
  const selected = new URLSearchParams();
  for (const key of keys) if (params.has(key)) selected.set(key, params.get(key)!);
  return selected.size ? path + '?' + selected : path;
}

function entryIndex() {
  return (window as Window & { navigation?: { currentEntry?: { index: number } | null } })
    .navigation?.currentEntry?.index;
}

export function useRouteReveal(path: string, search: string) {
  const main = useRef<HTMLElement>(null);
  const [section, changeSection] = useReducer((n: number) => n + 1, 0);
  const key = pageKey(path, search);
  const previous = useRef({ key, section, index: entryIndex() });
  const traversal = useRef<PopStateEvent | null>(null);
  useLayoutEffect(() => {
    const onPop = (event: PopStateEvent) => {
      const target = pageKey(window.location.pathname, window.location.search);
      traversal.current = target === previous.current.key ? null : event;
    };
    window.addEventListener('popstate', onPop, true);
    return () => window.removeEventListener('popstate', onPop, true);
  }, []);

  useLayoutEffect(() => {
    const from = previous.current;
    const index = entryIndex();
    previous.current = { key, section, index };
    const pop = traversal.current;
    traversal.current = null;
    const content = main.current;
    if (!content?.animate || (from.key === key && from.section === section) || pop?.hasUAVisualTransition) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    if (reduced.matches) return;
    const back = pop && index != null && from.index != null
      ? index < from.index
      : !!pop || backTarget(from.key) === key;
    const duration = back ? iosMotion.route.exit : iosMotion.route.enter;
    const options = { duration, easing: iosMotion.routeEase };
    let body: Animation | undefined;
    let title: Animation | undefined;
    let frame = 0;

    // Never move main or the toolbar. Their fixed controls and open menus
    // must stay anchored. Move just the heading in the travel direction.
    const reveal = () => {
      frame = 0;
      const inner = content.querySelector<HTMLElement>('[data-route-path]');
      if (inner && inner.dataset.routePath?.replace(/\/$/, '') !== path.replace(/\/$/, '')) return;
      if (content.querySelector('[data-app-opening]')) return;
      const heading = content.parentElement?.querySelector<HTMLElement>('.pilot-slot .pilot-row h1');
      if (heading?.textContent && !title && from.key !== key) {
        const offset = 'calc(' + (back ? -2 : 2) + ' * ' + iosMotion.routeOffset + ')';
        title = heading.animate([
          { opacity: .2, transform: 'translateX(' + offset + ')' },
          { opacity: 1, transform: 'none' },
        ], { ...options, id: 'pt-route-heading' });
      }
      if (content.querySelector('[data-route-pending]')) return;
      observer.disconnect();
      clearTimeout(expiry);
      content.setAttribute('data-route-revealing', '');
      body = content.animate([{ opacity: .12 }, { opacity: 1 }], { ...options, id: 'pt-route' });
      body.onfinish = () => content.removeAttribute('data-route-revealing');
    };
    // Let child routers commit and page queries subscribe before the first
    // paint. Watch only while waiting. Never flash a stale page after a stall.
    const schedule = () => { if (!frame) frame = requestAnimationFrame(reveal); };
    const observer = new MutationObserver(schedule);
    const cancel = () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      clearTimeout(expiry);
      title?.cancel();
      body?.cancel();
      content.removeAttribute('data-route-revealing');
    };
    const expiry = window.setTimeout(cancel, 4000);
    observer.observe(content, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-route-path'] });
    reduced.addEventListener('change', cancel);
    schedule();
    return () => {
      reduced.removeEventListener('change', cancel);
      cancel();
    };
  }, [path, key, section]);
  return { main, changeSection };
}
