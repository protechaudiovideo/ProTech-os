import { Component } from 'react';
import { iosMotion } from '@/components/ds/motion';
import { BAR_HOLD_MS, type AppBarStore } from './app-bar';

// Inventory's marker is inside its fixed frame. Manuals uses display:contents
// outside edit mode, so animate the button only when its wrapper has no box.
const bars = '[data-shell-bar], [data-floating-bar]:not(.contents), [data-phone-tools], [data-floating-bar].contents [data-floating-action]';
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** The panel already tracks the finger and calculates its own settling curve.
 * Keep style writes local to a few controls, with no layout reads on touchmove. */
export function drawerFade() {
  const nodes = document.querySelectorAll<HTMLElement>(bars + ', [data-testid="fab-outlet"]');
  return {
    draw(amount: number) {
      for (const node of nodes) {
        node.style.setProperty('--drawer-bar-opacity', String(1 - amount));
        node.toggleAttribute('data-bar-hidden', amount === 1);
      }
    },
    settle(duration: number, easing: string) {
      for (const node of nodes) {
        node.style.setProperty('--drawer-bar-timing', duration ? `${duration}ms ${easing}` : '0s');
      }
    },
    clear() {
      for (const node of nodes) {
        node.style.removeProperty('--drawer-bar-opacity');
        node.style.removeProperty('--drawer-bar-timing');
        node.removeAttribute('data-bar-hidden');
      }
    },
  };
}

/** An inert visual copy. No live links, form submissions, focus stops or glass renderers. */
export function stillCopy(el: HTMLElement) {
  const copy = el.cloneNode(true) as HTMLElement;
  copy.querySelectorAll('canvas, [data-glass-lens], style').forEach(c => c.remove());
  for (const node of [copy, ...copy.querySelectorAll<HTMLElement>('*')]) {
    for (const attr of ['data-testid', 'id', 'role', 'aria-selected', 'aria-current', 'aria-label', 'aria-haspopup',
      'aria-expanded', 'aria-controls', 'href', 'name', 'autofocus', 'tabindex', 'data-glass-host',
      'data-app-bar', 'data-app-bar-slot', 'data-bar-row', 'data-shell-bar', 'data-floating-bar',
      'data-phone-tools', 'data-floating-action', 'data-tab-bar-pill']) node.removeAttribute(attr);
  }
  copy.style.removeProperty('display'); // Suspense may have already hidden the slot.
  copy.setAttribute('aria-hidden', 'true');
  copy.setAttribute('inert', '');
  return copy;
}

type Props = { location: string; app: string; store: AppBarStore };
type Departure = { copy: HTMLElement; distance: number }[];

/** React's before-mutation lifecycle sees the outgoing buttons even if navigation
 * removes their entire portal. Never delay routing or move a page's scroll layer. */
export class BarSwitch extends Component<Props, {}, Departure | null> {
  private cancel?: () => void;

  getSnapshotBeforeUpdate(prev: Props): Departure | null {
    if (prev.location === this.props.location || prev.app === this.props.app || reduced() || !Element.prototype.animate) return null;
    // The drawer has already faded the old bar. Do not replay it behind the closing panel.
    if (document.querySelector('[data-covers-bar]')) return [];
    const outgoing: Departure = [];
    for (const node of document.querySelectorAll<HTMLElement>(bars)) {
      const rect = node.getBoundingClientRect();
      if (!rect.height || rect.top >= innerHeight || getComputedStyle(node).visibility !== 'visible') continue;
      const copy = stillCopy(node);
      copy.setAttribute('data-bar-ghost', '');
      copy.setAttribute('data-glass-skip', '');
      Object.assign(copy.style, {
        position: 'fixed', inset: 'auto', margin: '0', left: rect.left + 'px', top: rect.top + 'px',
        width: rect.width + 'px', height: rect.height + 'px', transform: 'none', translate: 'none', zIndex: '31',
      });
      outgoing.push({ copy, distance: innerHeight - rect.top + 12 });
    }
    return outgoing;
  }

  componentDidUpdate(_prev: Props, _state: {}, outgoing: Departure | null) {
    if (!outgoing) return;
    this.cancel?.();
    const root = document.documentElement;
    const { store } = this.props;
    const animations: Animation[] = [];
    const exit = outgoing.length ? iosMotion.menu.exit : 0;
    const preference = matchMedia('(prefers-reduced-motion: reduce)');
    root.setAttribute('data-bar-switch', '');
    for (const { copy, distance } of outgoing) {
      document.body.appendChild(copy);
      animations.push(copy.animate([{ transform: 'translateY(0)' }, { transform: `translateY(${distance}px)` }],
        { duration: exit, easing: iosMotion.easeIn, fill: 'forwards' }));
    }

    let timer: number;
    let frame: number;
    const removeCopies = () => outgoing.forEach(({ copy }) => copy.remove());
    const finish = () => {
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      observer.disconnect();
      preference.removeEventListener('change', finish);
      animations.forEach(a => a.cancel());
      removeCopies();
      root.removeAttribute('data-bar-switch');
      this.cancel = undefined;
    };
    const enter = () => {
      // A lazy route may still be holding the last app's places.
      if (store.holding() || document.querySelector('[data-shell-main] [data-app-opening]')) return;
      const controls = [...document.querySelectorAll<HTMLElement>(bars)].filter(el => el.offsetHeight);
      if (!controls.length) return;
      observer.disconnect();
      root.removeAttribute('data-bar-switch');
      for (const el of controls) {
        const distance = Math.max(0, innerHeight - el.getBoundingClientRect().top) + 12;
        // Add to the toolbar's existing horizontal centering transform.
        const animation = el.animate([{ transform: `translateY(${distance}px)` }, { transform: 'translateY(0)' }],
          { duration: iosMotion.results.enter, easing: iosMotion.easeOut, composite: 'add' });
        animation.onfinish = () => el.querySelector('[data-tab-bar-pill]')?.dispatchEvent(new Event('glass-measure'));
        animations.push(animation);
      }
      clearTimeout(timer);
      timer = window.setTimeout(finish, iosMotion.results.enter + 60);
    };
    const observer = new MutationObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(enter);
    });
    this.cancel = finish;
    preference.addEventListener('change', finish);
    const afterExit = () => {
      clearTimeout(timer);
      if (animations[0]) animations[0].onfinish = null;
      removeCopies();
      // Apps with no bottom controls must not leave the shell waiting indefinitely.
      timer = window.setTimeout(finish, BAR_HOLD_MS + 100);
      observer.observe(document.body, { childList: true, subtree: true });
      enter();
    };
    if (exit) {
      // Busy lazy routes can delay the compositor's first frame.
      animations[0].onfinish = afterExit;
      timer = window.setTimeout(afterExit, exit + 150);
    } else {
      timer = window.setTimeout(afterExit, document.querySelector('[data-apps-panel-scrim]') ? 80 : 0);
    }
  }

  componentWillUnmount() { this.cancel?.(); }
  render() { return null; }
}
