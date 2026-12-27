import { useEffect, useRef, useState } from 'react';

/**
 * A sideways-scrolling tab strip (phones, UI-032): fades the edge that has more tabs behind it, and keeps the
 * current tab scrolled into view. Nothing happens while every tab fits (desktop).
 */
export function useTabStrip(key?: unknown) {
  const ref = useRef<HTMLElement | null>(null);
  const [edges, setEdges] = useState({ left: false, right: false });
  // Bring the current tab into view when it changes, and again whenever the strip or its tabs change size
  // (tabs, fonts and actions that load later), until the person scrolls the strip themselves.
  const pending = useRef(true);
  const reveal = useRef(() => {});
  reveal.current = () => {
    const el = ref.current;
    if (!el || !pending.current || el.scrollWidth <= el.clientWidth + 2) return;
    if (!window.matchMedia('(max-width: 767px), (pointer: coarse)').matches) return; // desktop keeps its tabs as they are
    const choices = el.hasAttribute('data-choice-scroll');
    const current = choices
      ? el.querySelector<HTMLElement>('[aria-pressed="true"], [aria-selected="true"], [aria-current="true"], [aria-current="page"]')
      : el.querySelector<HTMLElement>('[aria-current="page"], [aria-selected="true"], [data-state="active"]');
    if (!current) return;
    const box = el.getBoundingClientRect();
    const r = current.getBoundingClientRect();
    // A full button near either edge is already readable. Only reveal a
    // clipped selection, so tapping the fourth button never shifts its row.
    if (choices) {
      const inset = parseFloat(getComputedStyle(el).scrollPaddingInlineStart) || 0;
      if (r.left < box.left + inset - 1) el.scrollLeft += r.left - box.left - inset;
      else if (r.right > box.right - inset + 1) el.scrollLeft += r.right - box.right + inset;
      return;
    }
    if (r.left < box.left + 40 || r.right > box.right - 40) el.scrollLeft += r.left - box.left - (box.width - r.width) / 2;
  };
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => {
      const left = el.scrollLeft > 2;
      const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
      setEdges((e) => (e.left === left && e.right === right ? e : { left, right }));
    };
    const resized = () => { update(); reveal.current(); };
    const mine = () => { pending.current = false; };
    update();
    el.addEventListener('scroll', update, { passive: true });
    el.addEventListener('pointerdown', mine, { passive: true });
    el.addEventListener('wheel', mine, { passive: true });
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(resized);
    ro?.observe(el);
    for (const child of Array.from(el.children)) ro?.observe(child);
    const mo = typeof MutationObserver === 'undefined' ? null : new MutationObserver(() => {
      for (const child of Array.from(el.children)) ro?.observe(child);
      resized();
    });
    mo?.observe(el, { childList: true });
    return () => {
      el.removeEventListener('scroll', update);
      el.removeEventListener('pointerdown', mine);
      el.removeEventListener('wheel', mine);
      ro?.disconnect();
      mo?.disconnect();
    };
  }, []);
  useEffect(() => {
    pending.current = true;
    reveal.current();
  }, [key]);
  return {
    ref: (node: HTMLElement | null) => { ref.current = node; },
    attrs: { 'data-fade-left': edges.left || undefined, 'data-fade-right': edges.right || undefined } as Record<string, true | undefined>,
  };
}
