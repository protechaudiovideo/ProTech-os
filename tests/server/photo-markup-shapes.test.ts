import { createCanvas } from '@napi-rs/canvas';
import { expect, it } from 'vitest';
import { drawShapes, fitLabel, hitTest, moveShape, transformShape } from '@/pages/photos/markupShapes';
import { iconBounds } from '@/pages/photos/MarkupIcons';
import { markupShapeSchema, type MarkupShape } from '@shared/photos';

const ctx = () => createCanvas(800, 500).getContext('2d') as unknown as CanvasRenderingContext2D;
const red = { c: '#ef4444', w: 0.01 };

it('selects the frontmost visible stroke, including dots and arrowheads, through empty interiors', () => {
  const canvas = ctx();
  const box = { ...red, x1: 0.2, x2: 0.8, y1: 0.2, y2: 0.8 };
  const marks: MarkupShape[] = [
    { ...red, t: 'pen', pts: [0.5, 0.5] },
    { ...box, t: 'rect' },
    { ...box, t: 'circle' },
    { ...box, t: 'arrow', w: 0.04, y1: 0.9, y2: 0.9 },
  ];
  const hit = (x: number, y: number) => hitTest(canvas, marks, 800, 500, x, y, 2);
  expect(hit(400, 250)).toBe(0);
  expect(hit(160, 100)).toBe(1);
  expect(hit(400, 100)).toBe(2);
  expect(hit(550, 480)).toBe(3);
  expect(hit(300, 250)).toBe(-1);
});

it('highlights with translucency and leaves subsequent pen strokes opaque', () => {
  const canvas = ctx();
  const highlight = { ...red, w: 0.05, t: 'highlighter' as const, pts: [0.1, 0.5, 0.9, 0.5] };
  const moved = moveShape(highlight, 0, 0.25);
  expect(moved).toMatchObject({ pts: [0.1, 0.75, 0.9, 0.75] });
  drawShapes(canvas, [highlight, { ...red, t: 'pen', pts: [0.5, 0.1, 0.5, 0.9] }], 800, 500);
  const alpha = (x: number) => canvas.getImageData(x, 250, 1, 1).data[3];
  expect(alpha(200)).toBeGreaterThan(0);
  expect(alpha(200)).toBeLessThan(200);
  expect(alpha(400)).toBe(255);
  expect(hitTest(canvas, [moved], 800, 500, 400, 375, 1)).toBe(0);
});

it('keeps multiline text centered through scale and rotation and selects it along its new axis', () => {
  const canvas = ctx();
  const label = { ...red, t: 'text' as const, x: 0.25, y: 0.3, text: 'W\nW\nW' };
  const hit = (shape: MarkupShape, y: number) => hitTest(canvas, [shape], 800, 500, 210, y, 0);
  drawShapes(canvas, [label], 800, 500);
  for (const y of [150, 198, 246]) {
    expect(canvas.getImageData(198, y, 60, 40).data.some(channel => channel > 0)).toBe(true);
  }
  expect(hit(label, 155)).toBe(0);
  expect(hit(label, 275)).toBe(0);
  const rotated = transformShape(canvas, label, 800, 500, 1, 90);
  expect(hit(rotated, 155)).toBe(-1);
  expect(hit(rotated, 218)).toBe(0);
  const bigger = transformShape(canvas, rotated, 800, 500, 2, -90);
  expect(bigger).toMatchObject({ w: 0.02, angle: 0, y: expect.closeTo(0.164) });
  const restored = transformShape(canvas, bigger, 800, 500, 0.5, 0);
  expect(restored).toMatchObject({ ...label, angle: 0, x: expect.closeTo(label.x), y: expect.closeTo(label.y) });
  const fitted = fitLabel(canvas, { ...label, x: 0.99, y: 0.99 }, 800, 500);
  if (fitted.t !== 'text') throw new Error('Expected text');
  expect(fitted.x).toBeLessThan(0.98);
  expect(fitted.y).toBeLessThan(0.73);
});

it('selects an icon through its caption and resizes the symbol around the same anchor', () => {
  const canvas = ctx();
  const stamp = { ...red, t: 'icon' as const, key: 'ceiling_speaker', w: 0.1, x: 0.5, y: 0.5 };
  const bounds = iconBounds(canvas, stamp, 800, 500);
  expect(hitTest(canvas, [stamp], 800, 500, 400, bounds.y + bounds.height - 2, 0)).toBe(0);
  expect(transformShape(canvas, stamp, 800, 500, 2, 0)).toEqual({ ...stamp, w: 0.2 });
});

it('rotates a Floorplan label with its symbol and adjusts the caption independently', () => {
  const canvas = ctx();
  const icon = { ...red, t: 'icon' as const, key: 'ceiling_speaker', x: 0.5, y: 0.5, w: 0.1, labelScale: 2 };
  const small = iconBounds(canvas, { ...icon, labelScale: 0.5 }, 800, 500);
  const large = iconBounds(canvas, icon, 800, 500);
  expect(large.height).toBeGreaterThan(small.height);
  expect(large.width).toBeGreaterThan(small.width);
  const mark = transformShape(canvas, icon, 800, 500, 1, 450);
  expect(mark).toEqual({ ...icon, angle: 90 });
  const edge = large.y + large.height - 250 - 2;
  expect(hitTest(canvas, [mark], 800, 500, 400 - edge, 250, 0)).toBe(0);
  expect(hitTest(canvas, [mark], 800, 500, 400 + edge, 250, 0)).toBe(-1);
  expect(markupShapeSchema.parse(mark)).toEqual(mark);
  expect(markupShapeSchema.safeParse({ ...mark, labelScale: 2.1 }).success).toBe(false);
  expect(markupShapeSchema.safeParse({ ...mark, angle: 181 }).success).toBe(false);
});

it.each(['line', 'arrow', 'pen', 'highlighter', 'rect', 'circle'] as const)(
  'scales and rotates %s about its center, preserving hit targets and saved geometry',
  t => {
    const canvas = ctx();
    const line = t === 'rect' || t === 'circle' ? 0.1 : 0;
    const shape: MarkupShape = t === 'pen' || t === 'highlighter'
      ? { ...red, t, pts: [0.25, 0.5, 0.75, 0.5] }
      : { ...red, t, x1: 0.25, y1: 0.5 - line, x2: 0.75, y2: 0.5 + line };
    const mark = transformShape(canvas, shape, 800, 500, 0.5, -90);
    expect(mark).toMatchObject({ t, w: 0.005, angle: -90 });
    expect(markupShapeSchema.parse(mark)).toEqual(mark);
    drawShapes(canvas, [mark], 800, 500);
    const alpha = (x: number, y: number) => canvas.getImageData(x, y, 1, 1).data[3];
    expect(alpha(400, 150)).toBeGreaterThan(0);
    expect(alpha(300, 250)).toBe(0);
    expect(hitTest(canvas, [mark], 800, 500, 400, 150, 0)).toBe(0);
    expect(hitTest(canvas, [mark], 800, 500, 300, 250, 0)).toBe(-1);
  },
);

it('preserves proportions when scaling strokes to the saved coordinate limits', () => {
  const line = { ...red, t: 'line' as const, x1: 0.5, y1: 0.75, x2: 1.5, y2: 1.25 };
  const scaled = transformShape(ctx(), line, 800, 500, 10, -405);
  expect(markupShapeSchema.parse(scaled)).toEqual({ ...line, x1: 0, y1: 0.5, x2: 2, y2: 1.5, angle: -45, w: 0.02 });
});
