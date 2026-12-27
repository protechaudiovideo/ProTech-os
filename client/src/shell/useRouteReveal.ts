import { useLayoutEffect, useRef } from 'react';
import { iosMotion } from '@/components/ds/motion';
import { backTarget } from './back-routes';

// Use browser direction when available without changing router-owned history.state.
function entryIndex() {
  return (window as Window & { navigation?: { currentEntry?: { index: number } | null } })
    .navigation?.currentEntry?.index;
}

/** The shell owns the incoming page, including deep links inside a module.
 * Wouter provides the pathname alone, so filters, anchors and refetches stay still. */
export function useRouteReveal(path: string) {
  const main = useRef<HTMLElement>(null);
  const previous = useRef({ path, index: entryIndex() });
  const traversal = useRef<PopStateEvent | null>(null);
  useLayoutEffect(() => {
    // Read before Wouter's bubble listener. A real Safari swipe may have
    // already animated the page. Never play a second reveal in that case.
    const onPop = (event: PopStateEvent) => {
      if (window.location.pathname !== previous.current.path) traversal.current = event;
    };
    window.addEventListener('popstate', onPop, true);
    return () => window.removeEventListener('popstate', onPop, true);
  }, []);

  useLayoutEffect(() => {
    const from = previous.current;
    const index = entryIndex();
    previous.current = { path, index };
    const pop = traversal.current;
    traversal.current = null;

    const content = main.current;
    if (!content?.animate || from.path === path || pop?.hasUAVisualTransition) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    if (reduced.matches) return;
    const back = pop && index != null && from.index != null
      ? index < from.index
      : !!pop || backTarget(from.path) === path;

    // Reveal exactly once after lazy imports, with no transform on ancestors
    // of fixed toolbars, no outgoing clone and no changes to focus or layout.
    let animation: Animation | undefined;
    const clear = () => content.removeAttribute('data-route-revealing');
    const reveal = () => {
      if (content.querySelector('[data-app-opening]')) return;
      observer.disconnect();
      if (reduced.matches) return;
      content.setAttribute('data-route-revealing', '');
      animation = content.animate([{ opacity: back ? .35 : .25 }, { opacity: 1 }], {
        id: 'pt-route',
        duration: back ? iosMotion.route.exit : iosMotion.route.enter,
        easing: iosMotion.easeOut,
      });
      animation.onfinish = clear;
    };
    const observer = new MutationObserver(reveal);
    const cancel = () => {
      observer.disconnect();
      if (animation) {
        animation.onfinish = null;
        animation.cancel();
        clear();
      }
    };
    observer.observe(content, { childList: true, subtree: true });
    reduced.addEventListener('change', cancel);
    reveal();
    return () => {
      reduced.removeEventListener('change', cancel);
      cancel();
    };
  }, [path]);
  return main;
}
