import { useLayoutEffect } from 'react';

// A link is a locator, never a grant. Save only these IDs through the ordinary
// password, Google and MFA redirects. Never accept arbitrary return URLs.
const slot = 'connect-sign-in';
const locator = /^\/projects\/[a-f0-9-]{36}\?connect=[a-f0-9-]{36}(?:&candidate=[a-f0-9]{64})?$/i;

export const sessionPath = (jobId: string, id: string) => '/projects/' + jobId + '?connect=' + id;

export function useSessionReturn(signedOut: boolean, signedIn: boolean, crm: boolean) {
  const path = window.location.pathname + window.location.search;
  let resume: string | undefined;
  if (signedIn && crm && path === '/') {
    try {
      const [expires, target] = (sessionStorage.getItem(slot) ?? '').split('|');
      if (Number(expires) > Date.now() && locator.test(target)) resume = target;
    } catch { /* If storage is unavailable, reopen the link after signing in. */ }
  }
  useLayoutEffect(() => {
    try {
      if (signedOut && locator.test(path)) sessionStorage.setItem(slot, (Date.now() + 600_000) + '|' + path);
      if (signedIn && !resume) sessionStorage.removeItem(slot);
    } catch { /* Sign-in must still work in restricted browsers. */ }
  }, [signedOut, signedIn, path, resume]);
  return resume;
}
