// Limit the glass renderer to navigation and search hosts.
// Preserve solid content and system preferences for contrast and transparency.
import * as React from 'react';
import { GlassLayer } from '@/components/liquid-glass/glass-layer';


export { GlassLayer };

/** Where glass is never drawn: table rows, ListRows (ListGroup marks its list), and anything marked `data-glass-off`. */
export const NO_GLASS_SELECTOR = 'tr, [role="row"], [data-glass-off]';

const GlassAllowedContext = React.createContext(true);

/** Everything inside is drawn without glass (a list, a table, a dense toolbar). */
export function NoGlass({ children }: { children: React.ReactNode }) {
  return <GlassAllowedContext.Provider value={false}>{children}</GlassAllowedContext.Provider>;
}

const glassKey = 'protech-glass';
const glassChanged = 'protech-glass-change';
function subscribeGlass(onChange: () => void) {
  window.addEventListener(glassChanged, onChange);
  window.addEventListener('storage', onChange);
  return () => {
    window.removeEventListener(glassChanged, onChange);
    window.removeEventListener('storage', onChange);
  };
}

function readGlassPreference() {
  try { return localStorage.getItem(glassKey); }
  catch { return null; }
}

export function useSolidSurfaces() {
  return React.useSyncExternalStore(subscribeGlass, readGlassPreference) === 'off';
}

export function setSolidSurfaces(solid: boolean) {
  if (solid) localStorage.setItem(glassKey, 'off');
  else localStorage.removeItem(glassKey); // Resume automatic hardware and accessibility checks.
  window.dispatchEvent(new Event(glassChanged));
}

export function GlassPreference({ solid, children }: { solid: boolean; children: React.ReactNode }) {
  return <GlassAllowedContext.Provider value={!solid}>{children}</GlassAllowedContext.Provider>;
}

let capable: boolean | undefined;
/**
 * Whether this device draws glass: WebGL2 on a real GPU. A software renderer (SwiftShader, llvmpipe: a browser with
 * its GPU off, a virtual machine, a test runner) stalls the page for seconds on the glass's first frame, so there the
 * controls keep their CSS look, as they do without WebGL2. `localStorage['protech-glass']` = 'off' turns glass off on
 * a device, 'on' forces it (for checks of the kit's own fallback and of speed).
 */
export function glassCapable(): boolean {
  const pref = readGlassPreference();
  if (pref === 'off' || pref === 'on') return pref === 'on';
  if (capable !== undefined) return capable;
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) return (capable = false);
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = String(info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
    capable = !/swiftshader|llvmpipe|softpipe|software|basic render/i.test(renderer);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  } catch {
    capable = false;
  }
  return capable;
}

const SOLID_MEDIA = '(prefers-reduced-transparency: reduce), (forced-colors: active), (prefers-contrast: more), print';

// Test the host itself. A button in a navigation bar is still an ordinary button,
// and the results next to a search input are still an ordinary menu.
function isGlassSurface(node: Element): boolean {
  return node.matches('[data-tab-bar-pill], [role="tablist"], [data-design-search], [data-proposal-review]');
}

/**
 * Makes the element it is attached to (`ref`) a candidate for glass. `on` is true once the element is in the page,
 * glass was asked for (`wanted`), it is not inside <NoGlass>, a table row, a ListRow or `data-glass-off`, the
 * person has not asked for less transparency, and the device draws glass (glassCapable). It is false on the first render (the plain CSS look) and decided
 * before the first paint, also for content that mounts later than its component (a menu that opens). `forwarded`
 * is the component's own forwarded ref, which gets the element too.
 */
export function useGlassHost<T extends Element>(wanted: boolean, forwarded?: React.Ref<T>) {
  const context = React.useContext(GlassAllowedContext);
  const [node, setNode] = React.useState<T | null>(null);
  const latest = React.useRef(forwarded);
  latest.current = forwarded;
  const ref = React.useCallback((el: T | null) => {
    // Only a new element is news. A detach (null) is not stored: a parent that composes refs anew on every render
    // (Radix Slot, asChild) detaches and re-attaches the same element on each commit, and storing the null would
    // re-render the control every time. An element that is gone for good goes with its component.
    if (el) setNode(el);
    const r = latest.current;
    if (typeof r === 'function') r(el);
    else if (r) (r as React.MutableRefObject<T | null>).current = el;
  }, []);
  const [allowed, setAllowed] = React.useState(false);
  React.useLayoutEffect(() => {
    if (!node || !wanted || !context || !isGlassSurface(node) || node.closest(NO_GLASS_SELECTOR)) {
      setAllowed(false);
      return;
    }
    const solid = window.matchMedia(SOLID_MEDIA);
    const update = () => setAllowed(!solid.matches && glassCapable());
    update();
    solid.addEventListener('change', update);
    return () => solid.removeEventListener('change', update);
  }, [node, wanted, context]);
  const covered = useUnderModal(allowed ? node : null);
  return { on: allowed && !!node, ref, node, covered };
}

/**
 * Glass under an open dialog or sheet (Radix marks everything outside it `data-aria-hidden`) stops drawing
 * and keeps its CSS look until the modal closes: it is dimmed and inert anyway, and glass buttons that overlap on the
 * screen melt into one body (the kit's cohesion) even when one lies under the modal and one on it.
 */
const coverListeners = new Set<() => void>();
let coverObserver: MutationObserver | null = null;
function subscribeCover(listener: () => void) {
  coverListeners.add(listener);
  if (!coverObserver && typeof MutationObserver !== 'undefined') {
    coverObserver = new MutationObserver(() => {
      for (const l of coverListeners) l();
    });
    coverObserver.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['data-aria-hidden'] });
  }
  return () => {
    coverListeners.delete(listener);
  };
}
/** True while `node` lies under an open modal. Only glass that is on (`node` given) listens. */
export function useUnderModal(node: Element | null): boolean {
  const [covered, setCovered] = React.useState(false);
  React.useEffect(() => {
    if (!node) return setCovered(false);
    // Under a dialog, alert or sheet only: a menu or a select list also hides the rest from screen readers, but
    // leaves the page in view, undimmed, so its glass stays.
    const check = () =>
      setCovered(!!node.closest('[data-aria-hidden]') && !!document.querySelector(':is([role="dialog"], [role="alertdialog"])[data-state="open"]'));
    check();
    return subscribeCover(check);
  }, [node]);
  return covered;
}
