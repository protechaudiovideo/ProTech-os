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
