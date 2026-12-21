// Liquid Glass in ProTech OS (D-46, docs/design-system/README.md "Glass"). The look comes from the vendored kit
// (components/liquid-glass, bilalgursen/liquid-glass, MIT); this file is the one place the shared components take it
// from, so the rule for where glass goes lives here:
//
// - Only navigation strips, the navigation pill and the search field may draw glass. Action buttons,
//   form controls, menus, search results, toasts, dialogs and sheets use their solid CSS presentation.
//   A device preference can enable the renderer for testing but cannot expand that list.
// - Content stays solid: list rows, cards with data, tables, inputs, long forms, page backgrounds and the
//   client-facing proposal document. Nothing inside a table row, a ListRow or an element marked `data-glass-off`
//   (or wrapped in <NoGlass>) is drawn as glass, so a long list never carries a glass layer per row.
// - Without WebGL2 (or with only a software renderer), before the first frame, and with "reduce transparency" on,
//   every control keeps its plain CSS look.
//   The kit freezes its motion under prefers-reduced-motion.
// - Every glass canvas is aria-hidden and pointer-events: none, so it never takes a tap.
import * as React from 'react';
import { GlassLayer, type GlassOptics } from '@/components/liquid-glass/glass-layer';
import type { GlassViewSpec } from '@/components/liquid-glass/controls/glass/runtime';

export { GlassLayer };

/** Where glass is never drawn: table rows, ListRows (ListGroup marks its list), and anything marked `data-glass-off`. */
export const NO_GLASS_SELECTOR = 'tr, [role="row"], [data-glass-off]';

const GlassAllowedContext = React.createContext(true);

/** Everything inside is drawn without glass (a list, a table, a dense toolbar). */
export function NoGlass({ children }: { children: React.ReactNode }) {
  return <GlassAllowedContext.Provider value={false}>{children}</GlassAllowedContext.Provider>;
}

let capable: boolean | undefined;
/**
 * Whether this device draws glass: WebGL2 on a real GPU. A software renderer (SwiftShader, llvmpipe: a browser with
 * its GPU off, a virtual machine, a test runner) stalls the page for seconds on the glass's first frame, so there the
 * controls keep their CSS look, as they do without WebGL2. `localStorage['protech-glass']` = 'off' turns glass off on
 * a device, 'on' forces it (for checks of the kit's own fallback and of speed).
 */
export function glassCapable(): boolean {
  if (capable !== undefined) return capable;
  try {
    const pref = localStorage.getItem('protech-glass');
    if (pref === 'off' || pref === 'on') return (capable = pref === 'on');
  } catch {
    // No storage: decide from the device.
  }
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

function reducedTransparency() {
  try {
    return window.matchMedia('(prefers-reduced-transparency: reduce)').matches;
  } catch {
    return false;
  }
}

// Test the host itself. A button in a navigation bar is still an ordinary button,
// and the results next to a search input are still an ordinary menu.
function isGlassSurface(node: Element): boolean {
  return node.matches('[data-tab-bar-pill], [role="tablist"]')
    || !!node.querySelector(':scope > input[type="search"]');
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
    setAllowed(!!node && wanted && context && isGlassSurface(node) && !node.closest(NO_GLASS_SELECTOR) && !reducedTransparency() && glassCapable());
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

/**
 * The frosted glass of every surface that opens over the page (menus, popovers, selects, dialogs, sheets, toasts):
 * the kit's dialog pane (a 10.25px frost, a bend that stays near the rim, a 0.3px line) with a heavier tint in our
 * own surface colour, so text on it keeps 4.5:1 over anything behind it: 86% of white on a light page, 85% of the
 * dark surface on a dark one (see the "Glass" section of docs/design-system/README.md for the worst cases).
 */
export const SURFACE_TINT = 0.86;
export const SURFACE_BLUR = 10.25;
export const SURFACE_OPTICS: GlassOptics = {
  bendMode: 'radial',
  borderColor: '#000000',
  borderAlpha: 0.08,
  borderWidth: 0.3,
  outlineAlpha: 0,
  frostMix: 0.89,
  frostEdge: 1.15,
  saturation: 1.2,
  refraction: 1,
  bendDepth: 0.7,
  bendCurve: 12,
  dispersion: 0,
  magnify: 0,
  light: 0,
  cursorLight: false,
  shadow: 0,
  dark: { tint: 0.85, borderColor: '#ffffff', borderAlpha: 0.22 },
};
/** The surface's own CSS: tint colour from the theme, and the line between the glass and an input on it. */
export const SURFACE_STYLE = { '--glass-tint': 'hsl(var(--surface))' } as React.CSSProperties;
const SURFACE_SHADOW = '0 10px 30px rgb(0 0 0 / 0.12), 0 2px 8px rgb(0 0 0 / 0.08)';

/**
 * The frosted surface layer: render it as the FIRST child of an element marked `data-glass-host` (and
 * `data-glass-surface`). The element keeps its own solid CSS look until the glass draws, and for good without WebGL2.
 */
export function GlassSurfaceLayer({ backdrop, shadow = true }: { backdrop?: string; shadow?: boolean }) {
  return (
    <>
      {/* Other glass behind the surface (a button, the + button) is left out of its picture: under a heavy frost it
          would only show as a smear of its canvas. */}
      <GlassLayer material="clear" tint={SURFACE_TINT} blur={SURFACE_BLUR} swell={false} pull={false} optics={SURFACE_OPTICS} backdrop={backdrop} except="[data-glass-host]" />
      {/* The drop shadow, under the glass: the host's own box-shadow goes once the glass draws. */}
      {shadow && <span aria-hidden data-glass-shadow="" className="pointer-events-none absolute inset-0 rounded-[inherit]" style={{ zIndex: -2, boxShadow: SURFACE_SHADOW }} />}
    </>
  );
}

/** The props that make an element a glass surface host (with GlassSurfaceLayer as its first child). */
export function surfaceHostProps(on: boolean, style?: React.CSSProperties) {
  return on
    ? { 'data-glass-host': '', 'data-glass-surface': '', style: { ...SURFACE_STYLE, ...style } }
    : { style };
}

/**
 * A surface that scrolls (a dialog with a long form) stays solid: glass is for what floats, and a canvas inside a
 * scrolling box would scroll with it. True while the element's content is taller than its box. The glass canvas and
 * its shadow are left out of the measure (they reach past the box on purpose).
 */
export function useOverflowing(el: HTMLElement | null, active: boolean): boolean {
  const [over, setOver] = React.useState(false);
  React.useLayoutEffect(() => {
    if (!active || !el) return;
    const check = () => {
      const pad = parseFloat(getComputedStyle(el).paddingBottom) || 0;
      let bottom = 0;
      for (const child of Array.from(el.children) as HTMLElement[]) {
        if (child instanceof HTMLCanvasElement || child.hasAttribute('data-glass-shadow') || child.tagName === 'STYLE') continue;
        const pos = getComputedStyle(child).position;
        if (pos === 'absolute' || pos === 'fixed') continue;
        bottom = Math.max(bottom, child.offsetTop + child.offsetHeight);
      }
      setOver(bottom + pad > el.clientHeight + 1);
    };
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    for (const child of Array.from(el.children)) ro.observe(child);
    const mo = new MutationObserver(() => {
      for (const child of Array.from(el.children)) ro.observe(child);
      check();
    });
    mo.observe(el, { childList: true });
    return () => {
      ro.disconnect();
      mo.disconnect();
    };
  }, [el, active]);
  return active && over;
}

/**
 * A pane that opens over the page (a dialog, an alert, a bottom sheet): frosted glass while its content fits, solid
 * while it scrolls (a long form). On glass its own scrolling is switched off (the content fits, and a canvas in a
 * scrolling box would scroll with it), unless the call site clips it with `overflow-hidden`. Returns whether it is
 * glass and the props to spread on it (style included: pass the pane's own style in).
 */
export function useGlassPane<T extends HTMLElement>(forwarded: React.Ref<T> | undefined, className: string | undefined, style?: React.CSSProperties) {
  const host = useGlassHost<T>(true, forwarded);
  const over = useOverflowing(host.node, host.on);
  const on = host.on && !over;
  const clips = /(^|\s)overflow-hidden(\s|$)/.test(className ?? '');
  return { on, ref: host.ref, props: surfaceHostProps(on, on && !clips ? { ...style, overflow: 'visible' } : style) };
}

/**
 * A canvas drawn by the kit's control renderer (the one behind its Switch and Checkbox), for our own Radix controls:
 * `ready` turns true once the glass has drawn, so the control can hide its CSS look; it stays false without WebGL2.
 */
export function useGlassControlCanvas(spec: GlassViewSpec, enabled: boolean) {
  const canvasRef = React.useRef<HTMLCanvasElement>(null);
  const specRef = React.useRef(spec);
  specRef.current = spec;
  const handle = React.useRef<{ invalidate: () => void; dispose: () => void; stats: () => { renders: number } } | null>(null);
  const [ready, setReady] = React.useState(false);
  React.useEffect(() => {
    const canvas = canvasRef.current;
    if (!enabled || !canvas) return;
    let disposed = false;
    let frame = 0;
    import('@/components/liquid-glass/controls/glass/runtime')
      .then(({ getGlassRuntime }) => getGlassRuntime())
      .then((runtime) => runtime.createView(canvas, () => specRef.current))
      .then((view) => {
        if (disposed) return view.dispose();
        handle.current = view;
        let tries = 0;
        const wait = () => {
          if (disposed) return;
          if (view.stats().renders > 0) setReady(true);
          else if (++tries < 120) frame = requestAnimationFrame(wait);
        };
        wait();
      })
      .catch(() => {
        // No WebGL2: the control keeps its CSS look.
      });
    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      handle.current?.dispose();
      handle.current = null;
      setReady(false);
    };
  }, [enabled]);
  React.useEffect(() => {
    handle.current?.invalidate();
  });
  const invalidate = React.useCallback(() => handle.current?.invalidate(), []);
  return { canvasRef, ready, invalidate };
}
