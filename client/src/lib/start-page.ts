import { useLayoutEffect, useRef } from 'react';
import { MODULES } from '@shared/modules';
import { buildNav } from '@/shell/nav-model';
import type { Me } from './types';

// Derive the same choices as the app directory without delaying startup on a
// second request. Photos and My Day also require Clients in SignedInRoutes.
export function startPages(user: Me) {
  const modules = MODULES.map(m => ({ ...m, level: user.access[m.key] ?? 'none' }))
    .filter(m => m.level !== 'none');
  const crm = (user.access.crm ?? 'none') !== 'none';
  return buildNav(user, modules).flatMap(g => g.items)
    .filter(item => crm || (item.key !== 'photos' && item.key !== 'my-day'));
}

const slot = (user: Me) => 'protech-start-page:' + user.id;

// Storage holds a menu key, never a URL. Recheck current permissions even for a
// choice that used to be valid before a change of role.
export function startPage(user: Me) {
  try {
    const key = localStorage.getItem(slot(user));
    if (key) return startPages(user).find(item => item.key === key);
  } catch { /* Restricted storage must not prevent signing in. */ }
}

export function saveStartPage(user: Me, key: string) {
  if (key === 'today') localStorage.removeItem(slot(user));
  else localStorage.setItem(slot(user), key);
}

function freshLaunch() {
  if (window.location.search || window.location.hash) return false;
  const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
  if (navigation && navigation.type !== 'navigate') return false;
  // A full-document Back home link inside an app is an explicit request for Today.
  if (!document.referrer) return true;
  const from = new URL(document.referrer);
  return from.origin !== window.location.origin || ['/', '/login', '/setup'].includes(from.pathname);
}

// Honor the preference once, only when opening the bare app. The router handles
// session return links first. In-app navigation to Today always stays on Today.
export function useStartPage(user: Me | null, location: string) {
  const opening = useRef(location === '/');
  useLayoutEffect(() => {
    if (user || location !== '/') opening.current = false;
  }, [location, user]);
  if (!opening.current || location !== '/' || !user || user.kind === 'device' || !freshLaunch()) return;
  const href = startPage(user)?.href;
  return href === '/' ? undefined : href;
}
