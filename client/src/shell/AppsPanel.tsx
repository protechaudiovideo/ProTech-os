// The phone's side panel (D-51): every app (the same list as the Apps page, shell/AppDirectory.tsx) with the account
// row at the bottom, as a quick switcher from anywhere. Ben: "you should be able to swipe from the right of the screen
// and open the side panel, more accessible for our thumbs."
//
//  - Opens from the RIGHT edge: a finger that starts within 24px of the right edge and moves left pulls the panel in
//    under it; let go past a third of the way (or with a quick flick) and it opens, else it slides back. The header's
//    menu button opens it too. The left edge is left alone (iOS's back swipe), and only a mostly sideways move from
//    the edge strip counts, so sideways scrollers and vertical scrolling keep working.
//  - Closes with a swipe to the right on it, a tap on the dimmed page, Escape, the close button, or by opening a page.
//  - Full screen height above everything else on a phone (the floating bar, an app's accessory, the + button), with
//    the safe areas padded; the list scrolls; the account row sits at the bottom.
//  - No slide with reduced motion (the panel still follows the finger while it is dragged).
// Desktop keeps the left sidebar (AppShell.tsx); this is only mounted below md.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'wouter';
import { LogOut, X } from 'lucide-react';
import { useAuth } from '@/hooks/use-auth';
import { cn } from '@/lib/utils';
import { AppDirectory, useSignOut } from './AppDirectory';

/** How close to the right edge a swipe has to start, in px. */
export const EDGE_SWIPE_ZONE = 24;
/** How far a finger must move before it counts as a swipe (and which way it went). */
const SLOP = 8;
/** Past this share of the panel's width, letting go keeps the panel open (or closed). */
const OPEN_AT = 0.35;
/** A flick faster than this (px/ms) decides by its direction. */
const FLICK = 0.45;
const SLIDE_MS = 280;

const panelWidth = () => Math.min(360, Math.round(window.innerWidth * 0.88));
const reducedMotion = () => typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const clamp01 = (n: number) => Math.max(0, Math.min(1, n));

interface Track { x: number; y: number; t: number; lastX: number; lastT: number; v: number; phase: 'pending' | 'drag' }

/** The finger's speed when it let go (px/ms, towards open); a finger that stopped first did not flick. */
const flick = (t: Track) => (performance.now() - t.lastT > 100 ? 0 : t.v);

/** Whether something else already covers the screen (a dialog, a sheet, the photo viewer): no edge swipe then. */
function screenCovered() {
  return !!document.querySelector('[data-covers-bar]:not([data-apps-panel-scrim])');
}

export function AppsPanel({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { user } = useAuth();
  const signOut = useSignOut();
  // How open the panel is while a finger holds it (0..1); null when no finger is on it.
  const [drag, setDrag] = useState<number | null>(null);
  // Whether the panel is drawn in (it slides between the two), and whether it is in the page at all.
  const [shown, setShown] = useState(open);
  const [mounted, setMounted] = useState(open);
  const panelRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const openRef = useRef(open);
  openRef.current = open;
  const dragging = drag !== null;

  // Open and close: mount, then slide in on the next frame; slide out, then unmount.
  useLayoutEffect(() => {
    if (open) {
      setMounted(true);
      if (dragging) { setShown(true); return; }
      if (reducedMotion()) { setShown(true); return; }
      const raf = requestAnimationFrame(() => requestAnimationFrame(() => setShown(true)));
      return () => cancelAnimationFrame(raf);
    }
    setShown(false);
    if (dragging) return;
    const t = setTimeout(() => setMounted(false), reducedMotion() ? 0 : SLIDE_MS + 40);
    return () => clearTimeout(t);
    // Only on open/close; a drag that ends calls onOpenChange.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const finish = useCallback((amount: number, velocity: number) => {
    // velocity > 0: moving towards open (leftwards).
    const keepOpen = Math.abs(velocity) > FLICK ? velocity > 0 : amount > (openRef.current ? 1 - OPEN_AT : OPEN_AT);
    setShown(keepOpen);
    setDrag(null);
    if (keepOpen) setMounted(true);
    if (keepOpen !== openRef.current) onOpenChange(keepOpen);
    else if (!keepOpen) setMounted(false);
  }, [onOpenChange]);

  // The edge swipe that opens the panel, listened for on the whole page while it is closed.
  useEffect(() => {
    if (open) return;
    let track: Track | null = null;
    const start = (e: TouchEvent) => {
      track = null;
      if (e.touches.length !== 1) return;
      const t = e.touches[0];
      if (t.clientX < window.innerWidth - EDGE_SWIPE_ZONE || screenCovered()) return;
      if ((e.target as Element | null)?.closest?.('[data-no-edge-swipe]')) return;
      const now = performance.now();
      track = { x: t.clientX, y: t.clientY, t: now, lastX: t.clientX, lastT: now, v: 0, phase: 'pending' };
    };
    const move = (e: TouchEvent) => {
      if (!track) return;
      const t = e.touches[0];
      const dx = track.x - t.clientX;
      const dy = Math.abs(t.clientY - track.y);
      if (track.phase === 'pending') {
        if (Math.max(Math.abs(dx), dy) < SLOP) {
          // Already heading left: keep the page from starting a scroll (iOS ignores a cancel once it has).
          if (dx > 0 && dx >= dy) e.preventDefault();
          return;
        }
        // Up, down or to the right: not ours (the page scrolls as usual).
        if (dx <= 0 || dy > dx) { track = null; return; }
        track.phase = 'drag';
        setMounted(true);
      }
      e.preventDefault();
      const now = performance.now();
      if (now > track.lastT) track.v = (track.lastX - t.clientX) / (now - track.lastT);
      track.lastX = t.clientX;
      track.lastT = now;
      setDrag(clamp01(dx / panelWidth()));
    };
    const end = (e: TouchEvent) => {
      if (!track) return;
      const was = track;
      track = null;
      if (was.phase !== 'drag') return;
      e.preventDefault();
      finish(clamp01((was.x - was.lastX) / panelWidth()), flick(was));
    };
    const cancel = () => {
      if (track?.phase === 'drag') finish(0, 0);
      track = null;
    };
    document.addEventListener('touchstart', start, { passive: true });
    document.addEventListener('touchmove', move, { passive: false });
    document.addEventListener('touchend', end, { passive: false });
    document.addEventListener('touchcancel', cancel);
    return () => {
      document.removeEventListener('touchstart', start);
      document.removeEventListener('touchmove', move);
      document.removeEventListener('touchend', end);
      document.removeEventListener('touchcancel', cancel);
    };
  }, [open, finish]);

  // Swiping the open panel back out to the right (on the panel or on the dimmed page).
  useEffect(() => {
    const root = rootRef.current;
    if (!open || !root) return;
    let track: Track | null = null;
    const start = (e: TouchEvent) => {
      track = null;
      if (e.touches.length !== 1) return;
      const t = e.touches[0];
      const now = performance.now();
      track = { x: t.clientX, y: t.clientY, t: now, lastX: t.clientX, lastT: now, v: 0, phase: 'pending' };
    };
    const move = (e: TouchEvent) => {
      if (!track) return;
      const t = e.touches[0];
      const dx = t.clientX - track.x;
      const dy = Math.abs(t.clientY - track.y);
      if (track.phase === 'pending') {
        if (Math.max(Math.abs(dx), dy) < SLOP) return;
        // Up and down scroll the list.
        if (dx <= 0 || dy > dx) { track = null; return; }
        track.phase = 'drag';
      }
      e.preventDefault();
      const now = performance.now();
      if (now > track.lastT) track.v = (track.lastX - t.clientX) / (now - track.lastT);
      track.lastX = t.clientX;
      track.lastT = now;
      setDrag(clamp01(1 - dx / panelWidth()));
    };
    const end = (e: TouchEvent) => {
      if (!track) return;
      const was = track;
      track = null;
      if (was.phase !== 'drag') return;
      // No tap on what the finger ended on.
      e.preventDefault();
      finish(clamp01(1 - (was.lastX - was.x) / panelWidth()), flick(was));
    };
    const cancel = () => {
      if (track?.phase === 'drag') finish(1, 0);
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
  }, [open, mounted, finish]);

  // While open: Escape closes, focus moves into the panel and comes back after, and the page behind is inert.
  useEffect(() => {
    if (!open) return;
    const before = document.activeElement as HTMLElement | null;
    const app = document.getElementById('root');
    app?.setAttribute('inert', '');
    panelRef.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); onOpenChange(false); }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      app?.removeAttribute('inert');
      if (before && document.contains(before)) before.focus({ preventScroll: true });
    };
  }, [open, onOpenChange]);

  if ((!mounted && !dragging) || !user) return null;
  const amount = drag ?? (shown ? 1 : 0);
  const still = dragging || reducedMotion();
  const ease = `${SLIDE_MS}ms cubic-bezier(.32,.72,0,1)`;
  const initials = user.name.split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase();
  return createPortal(
    <div ref={rootRef} className="md:hidden" data-apps-panel-root="">
      {/* The dimmed page: a tap closes the panel. It also hides the floating bar while the panel is open. */}
      <div
        aria-hidden
        className="fixed inset-0 z-[300] bg-black/50"
        style={{ opacity: amount, transition: still ? 'none' : `opacity ${ease}`, touchAction: 'none' }}
        onClick={() => onOpenChange(false)}
        data-covers-bar={open ? '' : undefined}
        data-apps-panel-scrim=""
        data-testid="apps-panel-scrim"
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label="Apps"
        tabIndex={-1}
        data-full-height=""
        className="fixed inset-y-0 right-0 z-[301] flex h-dvh max-h-none flex-col border-l border-line bg-canvas text-ink shadow-sheet outline-none"
        style={{
          width: 'min(360px, 88vw)',
          transform: `translateX(${(1 - amount) * 100}%)`,
          transition: still ? 'none' : `transform ${ease}`,
          // The list scrolls up and down; sideways is the swipe that closes the panel.
          touchAction: 'pan-y',
          // Focus moves to the panel itself when it opens; that needs no ring.
          outline: 'none',
          paddingTop: 'env(safe-area-inset-top)',
          paddingRight: 'env(safe-area-inset-right)',
        }}
        data-state={open ? 'open' : 'closed'}
        data-testid="apps-panel"
      >
        <div className="flex h-12 shrink-0 items-center justify-between gap-2 pl-4 pr-1.5">
          <h2 className="text-[17px] font-semibold leading-6">Apps</h2>
          <button
            type="button"
            onClick={() => onOpenChange(false)}
            aria-label="Close"
            className="flex size-11 items-center justify-center rounded-full text-ink-muted hover:bg-surface-sunk focus-visible:outline-2 focus-visible:outline-brand"
            data-testid="apps-panel-close"
          >
            <X className="size-5" aria-hidden />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-4" data-testid="apps-panel-list">
          <AppDirectory variant="panel" onPick={() => onOpenChange(false)} />
        </div>
        {/* The account row, always at the bottom within thumb reach. */}
        <div className="flex shrink-0 items-center gap-1 border-t border-line bg-surface px-2 pt-2" style={{ paddingBottom: 'max(0.5rem, env(safe-area-inset-bottom))' }}>
          <Link href="/account" onClick={() => onOpenChange(false)} className="flex min-h-12 min-w-0 flex-1 items-center gap-3 rounded-xl px-2 hover:bg-surface-sunk focus-visible:outline-2 focus-visible:outline-brand" data-testid="panel-account">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-brand text-xs font-semibold text-on-brand" aria-hidden>{initials}</span>
            <span className="grid min-w-0 flex-1 leading-tight">
              <span className="truncate text-[15px] font-semibold" data-testid="panel-user-name">{user.name}</span>
              <span className="truncate text-small text-ink-muted">{user.role}</span>
            </span>
          </Link>
          <button
            type="button"
            onClick={signOut}
            aria-label="Sign out"
            className={cn('flex size-11 shrink-0 items-center justify-center rounded-full text-ink-muted hover:bg-surface-sunk focus-visible:outline-2 focus-visible:outline-brand')}
            data-testid="panel-sign-out"
          >
            <LogOut className="size-5" aria-hidden />
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
