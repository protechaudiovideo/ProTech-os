import { createCanvas } from '@napi-rs/canvas';
import { expect, it } from 'vitest';
import { drawShapes, fitLabel, hitTest, moveShape, transformShape } from '@/pages/photos/markupShapes';
import { iconBounds } from '@/pages/photos/MarkupIcons';
import type { MarkupShape } from '@shared/photos';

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
