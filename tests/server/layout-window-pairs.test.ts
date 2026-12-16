import { expect, it } from 'vitest';
import type { Floor } from '@shared/layout/types';
import { openingSuggestions } from '@/pages/layout/editor/openings';
import type { Area } from '@/pages/layout/editor/roomLayout';

type Glazing = 'rails' | 'blended' | 'dark';

// Synthetic unmarked sheet. The top wall has two 20-wide windows separated
// by 83 of solid wall. The left wall has one independent vertical opening.
// Vary the raster resolution without changing any dimensions in PDF points.
function bedroom(w: number, glazing: Glazing) {
  const h = Math.round(w * 699 / 1048);
  const unit = 30;
  const pt = 2592 / 1048;
  const floor: Floor = { id: 'upper', name: 'Second floor', fileId: 'pdf', pageIndex: 1, rotation: 0,
    widthPt: 1048 * pt, heightPt: 699 * pt, ptsPerFt: 18, legend: { visible: false, x: 0, y: 0, scale: 1 } };
  const room: Area = { id: 'primary', name: 'Primary Bedroom', left: 310 * pt, right: 462 * pt,
    top: 193 * pt, bottom: 328 * pt };
  const grayscale = new Uint8Array(w * h).fill(255);
  const wall = [100, 55, 55, 55, 100];
  const jamb = [170, 170, 170, 170, 170];
  const rails = [105, 0, 100, 0, 105];
  const panes = {
    rails,
    blended: [66, 60, 65, 60, 66],
    // The openings are darker than the wall between them. A reversed
    // interpretation would place one enormous shade between the two jambs.
    dark: [138, 65, 82, 65, 138],
  };
  function draw(top: boolean, from: number, to: number, profile: number[]) {
    const scale = top ? w / 1048 : h / 699;
    const face = Math.round(top ? room.top * h / floor.heightPt : room.left * w / floor.widthPt);
    for (let u = Math.round(from * scale); u < Math.round(to * scale); u++) {
      for (let v = 0; v < profile.length; v++) {
        const i = top ? (face - v) * w + u : u * w + face - v;
        grayscale[i] = 255 - profile[v];
      }
    }
  }
  draw(true, 310, 462, wall);
  draw(false, 193, 254, wall);
  for (const [top, start] of [[true, 324], [true, 427], [false, 213]] as const) {
    draw(top, start, start + 20, panes[glazing]);
    draw(top, start - 1, start, jamb);
    draw(top, start + 20, start + 21, jamb);
  }
  const mask = { w, h, grayscale, ink: grayscale.map(v => Number(v < 220)) };
  return openingSuggestions(mask, floor, [room], 'second', unit).flatMap(g => g.marks).map(m => ({
    type: m.type, rot: m.rot, x: m.x / pt, y: m.y / pt, span: 2.5 * unit * m.size / pt,
  }));
}

for (const width of [1048, 1300]) {
  for (const style of ['rails', 'blended', 'dark'] as const) {
    it(`fits one shade to each of two top bedroom windows and one left window at ${width}px with ${style}`, () => {
      const marks = bedroom(width, style);
      expect(marks).toHaveLength(3);
      expect(marks.every(m => m.type === 'shade' && m.span > 15 && m.span < 24)).toBe(true);
      const top = marks.filter(m => m.rot === 0).sort((a, b) => a.x - b.x);
      expect(top).toHaveLength(2);
      expect(Math.abs(top[0].x - 334)).toBeLessThan(2);
      expect(Math.abs(top[1].x - 437)).toBeLessThan(2);
      expect(top.every(m => Math.abs(m.y - 193) < 6)).toBe(true);
      const side = marks.filter(m => m.rot === 90);
      expect(side).toHaveLength(1);
      expect(Math.abs(side[0].x - 310)).toBeLessThan(6);
      expect(Math.abs(side[0].y - 223)).toBeLessThan(2);
    });
  }
}
