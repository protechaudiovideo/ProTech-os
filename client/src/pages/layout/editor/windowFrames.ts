// In a vector plan the jambs, unlike a reduced bitmap, give exact endpoints
// in page points. Resolve only closed frames with an internal glazing line.
export type WindowFrame = { horizontal: boolean; from: number; to: number; axis: number; depth: number };
export type Segment = [number, number, number, number];

export function windowFrames(segments: Segment[]): WindowFrame[] {
  const frames: WindowFrame[] = [];
  const key = (n: number) => Math.round(n * 100);
  for (const horizontal of [true, false]) {
    const rails = new Map<string, Set<number>>();
    const posts = new Set<string>();
    for (const [x, y, u, v] of segments) {
      const [a, b, c, d] = horizontal ? [x, y, u, v] : [y, x, v, u];
      if (key(a) === key(c)) {
        posts.add([key(a), key(Math.min(b, d)), key(Math.max(b, d))].join('/'));
      } else if (key(b) === key(d)) {
        const span = key(Math.min(a, c)) + '/' + key(Math.max(a, c));
        if (!rails.has(span)) rails.set(span, new Set());
        rails.get(span)!.add(key(b));
      }
    }
    const lights: WindowFrame[] = [];
    for (const [span, offsets] of rails) {
      if (offsets.size < 3) continue;
      const [from, to] = span.split('/').map(Number);
      const ordered = [...offsets].sort((a, b) => a - b);
      for (let i = 2; i < ordered.length; i++) {
        const lo = ordered[i - 2], hi = ordered[i];
        if ((to - from) < 2 * (hi - lo)) continue;
        lights.push({ horizontal, from: from / 100, to: to / 100, axis: (lo + hi) / 200, depth: (hi - lo) / 100 });
      }
    }
    // Touching lights may have a shared mullion. Measure from the two
    // outer posts only, never bridging a solid part of the wall.
    const merged: WindowFrame[] = [];
    lights.sort((a, b) => a.axis - b.axis || a.depth - b.depth || a.from - b.from);
    for (const light of lights) {
      const prev = merged.at(-1);
      if (prev && prev.axis === light.axis && prev.depth === light.depth && prev.to === light.from) prev.to = light.to;
      else merged.push(light);
    }
    for (const frame of merged) {
      const lo = key(frame.axis - frame.depth / 2), hi = key(frame.axis + frame.depth / 2);
      if (posts.has([key(frame.from), lo, hi].join('/')) && posts.has([key(frame.to), lo, hi].join('/'))) frames.push(frame);
    }
  }
  return frames;
}
