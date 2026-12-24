// The phone and tablet side panel (D-51): every app (the same list as the Apps page, shell/AppDirectory.tsx) with account
// controls and search at the bottom, as a quick switcher from anywhere. Ben first asked for it from the right edge ("more accessible
// for our thumbs"), then, once the grid button left the apps' bars: "make the sliding tray moved over to the left side
// instead of the right" (D-51). It is the way from inside an app to the other apps, with the header's menu button.
//
//  - Inside an app the left-edge swipe follows the same Back action as the blue chevron. The header menu
//    still opens the panel on every page.
//  - On front pages the panel opens from the LEFT edge: a finger that starts within 24px of the left edge and moves right pulls the panel in
//    under it; let go past a third of the way (or with a quick flick) and it opens, else it slides back. The header's
//    menu button (top left, the panel's side) opens it too. Only a mostly sideways move from the edge strip counts, so
//    sideways scrollers and vertical scrolling keep working. The Home Screen app has no system back swipe there; in a
//    Safari tab, Safari's own back swipe may take the edge first (the menu button always works).
//  - Closes with a swipe to the left on it, a tap on the dimmed page, Escape, the accessible close action, or by opening a page.
//  - Full screen height above everything else on a phone (the floating bar, an app's accessory, the + button), with
//    the safe areas padded; the list scrolls; account controls and search stay pinned.
//  - No slide with reduced motion (the panel still follows the finger while it is dragged).
// Desktop keeps the left sidebar (AppShell.tsx).
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'wouter';
import { LogOut } from 'lucide-react';
import { BrandLogo } from '@/components/brand-logo';
import { iosMotion } from '@/components/ds/motion';
import { useAuth } from '@/hooks/use-auth';
import { useAppBack } from './AppBack';
import { AppDirectory, useSignOut } from './AppDirectory';
import { drawerFade } from './BarMotion';
import { DrawerCrmSearch } from './DrawerCrmSearch';
import { SidebarSettings } from './SidebarTools';

/** How close to the left edge a swipe has to start, in px. */
export const EDGE_SWIPE_ZONE = 24;
/** How far a finger must move before it counts as a swipe (and which way it went). */
const SLOP = 8;
/** Past this share of the panel's width, letting go keeps the panel open (or closed). */
const OPEN_AT = 0.35;
/** A flick faster than this (px/ms) decides by its direction. */
const FLICK = 0.45;

const panelWidth = () => Math.min(360, Math.round(window.innerWidth * 0.88));
const reducedMotion = () => typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const clamp01 = (n: number) => Math.max(0, Math.min(1, n));

interface Track { x: number; y: number; origin: number; lastX: number; lastT: number; v: number; phase: 'pending' | 'drag' }

/** The finger's speed when it let go (px/ms, towards open); a finger that stopped first did not flick. */
const flick = (t: Track) => (performance.now() - t.lastT > 100 ? 0 : t.v);

/** Whether something else already covers the screen (a dialog, a sheet, the photo viewer): no edge swipe then. */
function screenCovered() {
  return !!document.querySelector('[data-covers-bar]:not([data-apps-panel-scrim])');
}

export function AppsPanel({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { user } = useAuth();
  const goBack = useAppBack();
  const signOut = useSignOut();
  const [dragging, setDragging] = useState(false);
  const [mounted, setMounted] = useState(open);
  const panelRef = useRef<HTMLDivElement>(null);
  const scrimRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const progress = useRef<number | null>(null);
  const releaseVelocity = useRef(0);
  const frame = useRef(0);
  const fade = useRef<ReturnType<typeof drawerFade> | null>(null);

  useLayoutEffect(() => {
    if (!mounted) return;
    fade.current = drawerFade();
    fade.current.draw(0);
    return () => { fade.current?.clear(); fade.current = null; };
  }, [mounted]);

  // While the panel is in the shell, the left edge is its swipe: other edge gestures (Inventory's swipe back) stand aside.
  useEffect(() => {
    const el = document.documentElement;
    const previous = el.style.overscrollBehaviorX;
    el.style.overscrollBehaviorX = 'contain';
    el.setAttribute('data-edge-panel', '');
    return () => {
      el.removeAttribute('data-edge-panel');
      el.style.overscrollBehaviorX = previous;
    };
  }, []);

  // Read only when taking over a moving panel or starting a settle.
  const visibleShare = useCallback(() => {
    const rect = panelRef.current?.getBoundingClientRect();
    return rect?.width ? clamp01(rect.right / rect.width) : 0;
  }, []);

  const draw = useCallback((amount: number) => {
    fade.current?.draw(amount);
    if (panelRef.current) panelRef.current.style.transform = `translateX(${(amount - 1) * 100}%)`;
    if (scrimRef.current) scrimRef.current.style.opacity = String(amount);
  }, []);

  // Keep the directory and its glass search field out of per-frame React renders.
  const dragTo = useCallback((amount: number) => {
    if (progress.current === null) {
      setMounted(true);
      setDragging(true);
    } else if (!frame.current) {
      frame.current = requestAnimationFrame(() => {
        frame.current = 0;
        if (progress.current !== null) draw(progress.current);
      });
    }
    progress.current = amount;
  }, [draw]);

  useLayoutEffect(() => {
    if (open) setMounted(true);
    setDragging(false);
  }, [open]);

  useLayoutEffect(() => {
    const panel = panelRef.current;
    const scrim = scrimRef.current;
    if (!mounted || !panel || !scrim) return;
    if (dragging) {
      fade.current?.settle(0, 'linear');
      panel.style.transition = scrim.style.transition = 'none';
      if (progress.current !== null) draw(progress.current);
      return () => {
        cancelAnimationFrame(frame.current);
        frame.current = 0;
        progress.current = null;
      };
    }

    // A cancelled edge swipe never changes open. Let it return from the
    // displayed position just like a normal close, with less time for short pulls.
    const target = open ? 1 : 0;
    const distance = Math.abs(target - visibleShare());
    const full = open ? iosMotion.panel.enter : iosMotion.panel.exit;
    // Carry momentum only towards the destination. Cap noisy last-touch samples at 3 px/ms.
    const speed = Math.max(0, Math.min(3, releaseVelocity.current * (open ? 1 : -1)));
    releaseVelocity.current = 0;
    const duration = reducedMotion() || distance < 0.001 ? 0
      : Math.round(100 + (full - 100) * distance / (1 + speed / 2));
    let ease: string = open || distance < 1 ? iosMotion.easeOut : iosMotion.easeIn;
    if (duration && speed) {
      // A cubic's initial slope is y1/x1. Match the finger's speed, then
      // decelerate to rest without letting the panel overshoot its edge.
      const slope = speed * duration / (distance * panelWidth());
      const x = Math.min(.22, .85 / slope);
      ease = `cubic-bezier(${x}, ${x * slope}, .3, 1)`;
    }
    fade.current?.settle(duration, ease);
    panel.style.transition = `transform ${duration}ms ${ease}`;
    scrim.style.transition = `opacity ${duration}ms ${ease}`;
    draw(target);
    if (open) return;
    if (!duration) { setMounted(false); return; }
    const done = (event: TransitionEvent) => {
      if (event.target === panel && event.propertyName === 'transform') setMounted(false);
    };
    panel.addEventListener('transitionend', done);
    // Fallback if the browser suppresses the end event. A new pull cancels both.
    const timer = window.setTimeout(() => setMounted(false), duration + 50);
    return () => {
      panel.removeEventListener('transitionend', done);
      clearTimeout(timer);
    };
  }, [mounted, open, dragging, draw, visibleShare]);

  const finish = useCallback((velocity: number, cancelled = false) => {
    const amount = progress.current;
    if (amount === null) return;
    releaseVelocity.current = cancelled ? 0 : velocity;
    progress.current = null;
    setDragging(false);
    if (cancelled) return;
    // velocity > 0: moving towards open (rightwards).
    const keepOpen = Math.abs(velocity) > FLICK ? velocity > 0 : amount > (open ? 1 - OPEN_AT : OPEN_AT);
    if (keepOpen !== open) onOpenChange(keepOpen);
  }, [open, onOpenChange]);

  // One recognizer for both destinations so a back gesture never pulls in the drawer.
  useEffect(() => {
    if (open) return;
    let track: Track | null = null;
    const start = (e: TouchEvent) => {
      if (track?.phase === 'drag') finish(0, true);
      track = null;
      if (e.defaultPrevented || e.touches.length !== 1) return;
      const t = e.touches[0];
      if (t.clientX > EDGE_SWIPE_ZONE || screenCovered()) return;
      if ((e.target as Element | null)?.closest?.('[data-no-edge-swipe]')) return;
      const now = performance.now();
      track = { x: t.clientX, y: t.clientY, origin: 0, lastX: t.clientX, lastT: now, v: 0, phase: 'pending' };
    };
    const move = (e: TouchEvent) => {
      if (!track) return;
      // WebKit can claim an edge gesture for native history. Never navigate a second time.
      if (!e.cancelable || e.touches.length !== 1) { cancel(); return; }
      const t = e.touches[0];
      const dx = t.clientX - track.x;
      const dy = Math.abs(t.clientY - track.y);
      if (track.phase === 'pending') {
        if (Math.max(Math.abs(dx), dy) < SLOP) {
          // Already heading right: keep the page from starting a scroll (iOS ignores a cancel once it has).
          if (dx > 0 && dx >= dy) e.preventDefault();
          return;
        }
        // Up, down or to the left: not ours (the page scrolls as usual).
        if (dx <= 0 || dy > dx) { track = null; return; }
        track.phase = 'drag';
        if (!goBack) track.origin = visibleShare();
      }
      e.preventDefault();
      const now = performance.now();
      if (now > track.lastT) track.v = (t.clientX - track.lastX) / (now - track.lastT);
      track.lastX = t.clientX;
      track.lastT = now;
      if (!goBack) dragTo(clamp01(track.origin + dx / panelWidth()));
    };
    const end = (e: TouchEvent) => {
      if (!track) return;
      const was = track;
      track = null;
      if (was.phase !== 'drag') return;
      if (!e.cancelable || screenCovered()) { finish(0, true); return; }
      e.preventDefault();
      if (!goBack) { finish(flick(was)); return; }
      // Avoid navigating on a tap wobble, vertical scroll or a pull that reversed before release.
      const point = e.changedTouches?.[0];
      const dx = (point?.clientX ?? was.lastX) - was.x;
      const dy = Math.abs((point?.clientY ?? was.y) - was.y);
      const velocity = flick(was);
      if (dx >= 2 * dy && velocity >= -FLICK && (dx >= 80 || (dx >= 40 && velocity > FLICK))) goBack();
    };
    const cancel = () => {
      if (track?.phase === 'drag') finish(0, true);
      track = null;
    };
    document.addEventListener('touchstart', start, { passive: true });
    document.addEventListener('touchmove', move, { passive: false });
    document.addEventListener('touchend', end, { passive: false });
    document.addEventListener('touchcancel', cancel);
    window.addEventListener('popstate', cancel);
    return () => {
      document.removeEventListener('touchstart', start);
      document.removeEventListener('touchmove', move);
      document.removeEventListener('touchend', end);
      document.removeEventListener('touchcancel', cancel);
      window.removeEventListener('popstate', cancel);
    };
  }, [open, finish, dragTo, visibleShare, goBack]);

  // Swiping the open panel back out to the left (on the panel or on the dimmed page).
  useEffect(() => {
    const root = rootRef.current;
    if (!open || !root) return;
    let track: Track | null = null;
    const start = (e: TouchEvent) => {
      if (track?.phase === 'drag') finish(0, true);
      track = null;
      if (e.touches.length !== 1 || (e.target as Element | null)?.closest?.('input')) return;
      const t = e.touches[0];
      const now = performance.now();
      track = { x: t.clientX, y: t.clientY, origin: 0, lastX: t.clientX, lastT: now, v: 0, phase: 'pending' };
    };
    const move = (e: TouchEvent) => {
      if (!track) return;
      const t = e.touches[0];
      const dx = track.x - t.clientX;
      const dy = Math.abs(t.clientY - track.y);
      if (track.phase === 'pending') {
        if (Math.max(Math.abs(dx), dy) < SLOP) return;
        // Up and down scroll the list.
        if (dx <= 0 || dy > dx) { track = null; return; }
        track.phase = 'drag';
        track.origin = visibleShare();
      }
      e.preventDefault();
      const now = performance.now();
      if (now > track.lastT) track.v = (t.clientX - track.lastX) / (now - track.lastT);
      track.lastX = t.clientX;
      track.lastT = now;
      dragTo(clamp01(track.origin - dx / panelWidth()));
    };
    const end = (e: TouchEvent) => {
      if (!track) return;
      const was = track;
      track = null;
      if (was.phase !== 'drag') return;
      // No tap on what the finger ended on.
      e.preventDefault();
      finish(flick(was));
    };
    const cancel = () => {
      if (track?.phase === 'drag') finish(0, true);
      track = null;
    };
    root.addEventListener('touchstart', start, { passive: true });
    root.addEventListener('touchmove', move, { passive: false });
    root.addEventListener('touchend', end, { passive: false });
    root.addEventListener('touchcancel', cancel);
    return () => {
      root.removeEventListener('touchstart', start);
      root.removeEventListener('touchmove', move);
      root.removeEventListener('touchend', end);
      root.removeEventListener('touchcancel', cancel);
    };
  }, [open, mounted, finish, dragTo, visibleShare]);

  // While open: Escape closes, focus moves into the panel and comes back after, and the page behind is inert.
  useEffect(() => {
    if (!open) return;
    const before = document.activeElement as HTMLElement | null;
    const app = document.getElementById('root');
    app?.setAttribute('inert', '');
    panelRef.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('dialog[data-crm-search][open]')) { e.preventDefault(); onOpenChange(false); }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      app?.removeAttribute('inert');
      if (before && document.contains(before)) before.focus({ preventScroll: true });
    };
  }, [open, onOpenChange]);

  if ((!open && !mounted && !dragging) || !user) return null;
  const initials = user.name.trim().split(/\s+/).slice(0, 2).map(part => part[0]).join('').toUpperCase();
  const canSearch = (user.access.crm ?? 'none') !== 'none';
  // iOS can show the page behind its translucent keyboard toolbar. Keep both
  // backgrounds full height and lift only the controls above the keyboard.
  const keyboardInset = 'var(--drawer-keyboard-inset, 0px)';
  return createPortal(
    <div ref={rootRef} className="md:relative md:z-[10000]" data-apps-panel-root="" inert={!open}>
      {/* The dimmed page: a tap closes the panel. It also hides the floating bar while the panel is open or a finger
          is pulling it in (the bar would otherwise sit over the panel's lower half mid-swipe). */}
      <div
        ref={scrimRef}
        aria-hidden
        className="fixed inset-0 z-[300] bg-black/50"
        style={{ opacity: 0, touchAction: 'none' }}
        onClick={() => onOpenChange(false)}
        data-covers-bar=""
        data-apps-panel-scrim=""
        data-testid="apps-panel-scrim"
      >
        <div className="absolute inset-x-0 bottom-0 bg-surface" style={{ height: keyboardInset }} />
      </div>
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label="Apps"
        tabIndex={-1}
        data-full-height=""
        className="fixed left-0 top-0 z-[301] flex h-dvh max-h-none flex-col border-r border-line bg-canvas text-ink shadow-sheet outline-none"
        style={{
          width: 'min(360px, 88vw)',
          transform: 'translateX(-100%)',
          // The list scrolls up and down; sideways is the swipe that closes the panel.
          touchAction: 'pan-y',
          // Focus moves to the panel itself when it opens; that needs no ring.
          outline: 'none',
          paddingTop: 'var(--drawer-keyboard-top, 0px)',
          paddingLeft: 'env(safe-area-inset-left)',
        }}
        data-state={open ? 'open' : 'closed'}
        data-testid="apps-panel"
      >
        <button type="button" onClick={() => onOpenChange(false)} className="sr-only focus-visible:not-sr-only focus-visible:p-3">
          Close menu
        </button>
        <Link
          href="/"
          onClick={() => onOpenChange(false)}
          aria-label="ProTech home"
          className="top-row top-row-divider flex justify-start px-3"
        >
          <BrandLogo className="h-9" />
        </Link>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-4" data-testid="apps-panel-list">
          <AppDirectory variant="panel" onPick={() => onOpenChange(false)} />
        </div>
        <div
          data-sidebar-search-area
          className="relative flex shrink-0 items-center gap-1 border-t border-line bg-surface pl-3 pr-2 pt-2"
          style={{ paddingBottom: `max(var(--drawer-bottom-safe, env(safe-area-inset-bottom, 0px)), 0.5rem + ${keyboardInset})` }}
        >
          <div className="flex min-w-0 flex-1 items-center gap-3 pl-1">
            <span aria-hidden className="flex size-9 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-semibold text-primary-foreground">{initials}</span>
            <span className="truncate text-sm font-semibold text-ink" title={user.name}>{user.name}</span>
          </div>
          {canSearch && <DrawerCrmSearch onPick={() => onOpenChange(false)} />}
          <SidebarSettings />
          <button
            type="button"
            onClick={signOut}
            aria-label="Sign out"
            className="flex size-11 shrink-0 items-center justify-center rounded-full text-ink-muted hover:bg-surface-sunk focus-visible:outline-2 focus-visible:outline-brand"
            data-testid="panel-sign-out"
          >
            <LogOut className="size-5" aria-hidden />
          </button>
          <div className="drawer-credit md:hidden pointer-events-none absolute inset-x-0 bottom-0 text-center text-ink-muted">
            <small>© 2026 ProTech Audio &amp; Video</small>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
