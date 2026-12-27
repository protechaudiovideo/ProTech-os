import { useLayoutEffect, useRef } from 'react';
import { iosMotion } from '@/components/ds/motion';

/** The CSS alternative to GlassLens for equally sized options on devices without WebGL. */
export function SlidingHighlight({ index, count }: { index: number; count: number }) {
  if (index < 0 || !count) return null;
  return (
    <span
      aria-hidden
      className="sliding-highlight pointer-events-none absolute inset-y-0 left-0 rounded-full bg-brand-soft"
      style={{ width: `${100 / count}%`, transform: `translateX(${100 * index}%)` }}
    />
  );
}

/**
 * Variable-width or wrapped tab strips can't use a percentage offset. Keep their
 * background markers mounted so a second tap can start at the on-screen position
 * of the moving marker. Measure only at a selection change. Labels and hit boxes
 * remain stationary.
 */
export function useSelectionTravel(node: HTMLElement | null, value: string | undefined) {
  const previous = useRef<HTMLElement | null>(null);
  const running = useRef<Animation | null>(null);
  useLayoutEffect(() => {
    const from = previous.current;
    const to = node?.querySelector<HTMLElement>('[data-glass-highlight]') ?? null;
    previous.current = to;
    if (!node || !to || !from || from === to || !node.contains(from) || !to.animate) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    if (reduced.matches) return;
    const a = from.getBoundingClientRect();
    running.current?.cancel();
    const b = to.getBoundingClientRect();
    if (!a.width || !a.height || !b.width || !b.height) return;
    const x = a.left - b.left + (a.width - b.width) / 2;
    const y = a.top - b.top + (a.height - b.height) / 2;
    // Hold the final frame through a paint. Releasing it immediately can flash
    // an earlier frame in WebKit. A permanent fill leaves an identity transform
    // and an active stacking context after the animation has finished.
    const motion = to.animate([
      { transform: `translate(${x}px, ${y}px) scale(${a.width / b.width}, ${a.height / b.height})` },
      { transform: 'none' },
    ], { duration: iosMotion.selection.enter, easing: iosMotion.easeOut, fill: 'forwards' });
    running.current = motion;
    // An OS preference change can arrive in the middle of a slide. Removing
    // the transform reveals the already-selected option immediately.
    const stop = () => {
      motion.cancel();
      if (running.current === motion) running.current = null;
    };
    const cleanup = () => reduced.removeEventListener('change', stop);
    reduced.addEventListener('change', stop, { once: true });
    motion.oncancel = cleanup;
    motion.onfinish = () => {
      cleanup();
      requestAnimationFrame(() => {
        if (running.current !== motion) return;
        stop();
      });
    };
  }, [node, value]);
  useLayoutEffect(() => () => {
    running.current?.cancel();
    running.current = null;
  }, [node]);
}
