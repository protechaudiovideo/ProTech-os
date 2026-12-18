import type { MarkupShape } from '@shared/photos';
import { drawMarkupIcon, iconBounds } from './MarkupIcons';

type TextShape = Extract<MarkupShape, { t: 'text' }>;
type Stroke = Exclude<MarkupShape, { t: 'text' | 'icon' }>;
type Box = { x: number; y: number; width: number; height: number };

const radians = (degrees: number) => degrees * Math.PI / 180;
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

// Keep the original top-left text coordinates. All lines pivot together around
// the block center, using the same measurements for touch targets and export.
function textBox(ctx: CanvasRenderingContext2D, s: TextShape, w: number, h: number) {
  const size = s.w * 5 * Math.max(w, h);
  const lines = s.text.split(/\r?\n/);
  const advance = size * 1.2;
  const font = `600 ${size}px -apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif`;
  ctx.save();
  ctx.font = font;
  const width = Math.max(...lines.map(line => ctx.measureText(line).width));
  ctx.restore();
  return { x: s.x * w, y: s.y * h, width, height: size + (lines.length - 1) * advance, size, advance, lines, font };
}

function pivot(ctx: CanvasRenderingContext2D, box: Box, angle = 0) {
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  ctx.translate(x, y);
  ctx.rotate(radians(angle));
  ctx.translate(-x, -y);
}

// Trace each stroke once for both rendering and hit testing. A tap must leave
// a selectable dot, even on canvases that skip a zero-length subpath.
function trace(ctx: CanvasRenderingContext2D, s: Stroke, w: number, h: number) {
  ctx.beginPath();
  if ('pts' in s) {
    ctx.moveTo(s.pts[0] * w, s.pts[1] * h);
    ctx.lineTo(s.pts[0] * w + 0.01, s.pts[1] * h);
    for (let i = 2; i + 1 < s.pts.length; i += 2) ctx.lineTo(s.pts[i] * w, s.pts[i + 1] * h);
    return;
  }
  const x = s.x1 * w, y = s.y1 * h, dx = (s.x2 - s.x1) * w, dy = (s.y2 - s.y1) * h;
  if (s.t === 'rect') ctx.rect(x, y, dx, dy);
  else if (s.t === 'circle') ctx.ellipse(x + dx / 2, y + dy / 2, Math.abs(dx / 2), Math.abs(dy / 2), 0, 0, Math.PI * 2);
  else {
    ctx.moveTo(x, y);
    ctx.lineTo(x + dx, y + dy);
  }
}

function arrowHead(ctx: CanvasRenderingContext2D, s: Extract<Stroke, { x1: number }>, w: number, h: number) {
  const x = s.x2 * w, y = s.y2 * h;
  const head = Math.max(3.5, s.w * Math.max(w, h) * 3.5, Math.max(w, h) * 0.025);
  const a = Math.atan2(y - s.y1 * h, x - s.x1 * w);
  ctx.beginPath();
  ctx.moveTo(x, y);
  for (const side of [a - Math.PI / 7, a + Math.PI / 7]) ctx.lineTo(x - head * Math.cos(side), y - head * Math.sin(side));
  ctx.closePath();
}

export function drawShapes(ctx: CanvasRenderingContext2D, shapes: MarkupShape[], w: number, h: number) {
  for (const s of shapes) {
    ctx.save();
    ctx.lineCap = ctx.lineJoin = 'round';
    ctx.fillStyle = ctx.strokeStyle = s.c;
    if (s.t === 'icon') {
      drawMarkupIcon(ctx, s, w, h);
    } else if (s.t === 'text') {
      const box = textBox(ctx, s, w, h);
      pivot(ctx, box, s.angle);
      ctx.font = box.font;
      ctx.textBaseline = 'top';
      ctx.textAlign = 'left';
      ctx.lineWidth = box.size / 7;
      ctx.strokeStyle = s.c === '#111111' ? '#ffffff' : '#000000';
      box.lines.forEach((line, i) => {
        ctx.strokeText(line, box.x, box.y + i * box.advance);
        ctx.fillText(line, box.x, box.y + i * box.advance);
      });
    } else {
      if (s.t === 'highlighter') ctx.globalAlpha = 0.4;
      ctx.lineWidth = Math.max(1, s.w * Math.max(w, h));
      trace(ctx, s, w, h);
      ctx.stroke();
      if (s.t === 'arrow') {
        arrowHead(ctx, s, w, h);
        ctx.fill();
      }
    }
    ctx.restore();
  }
}

/** Return the topmost mark at a canvas pixel, leaving hollow shapes open. */
export function hitTest(ctx: CanvasRenderingContext2D, shapes: MarkupShape[], w: number, h: number, x: number, y: number, tolerance: number) {
  ctx.save();
  ctx.lineCap = ctx.lineJoin = 'round';
  let i = shapes.length - 1;
  for (; i >= 0; i--) {
    const s = shapes[i];
    if (s.t === 'text' || s.t === 'icon') {
      const box = s.t === 'text' ? textBox(ctx, s, w, h) : iconBounds(ctx, s, w, h);
      const a = radians(s.t === 'text' ? s.angle ?? 0 : 0);
      const dx = x - box.x - box.width / 2, dy = y - box.y - box.height / 2;
      if (Math.abs(dx * Math.cos(a) + dy * Math.sin(a)) <= box.width / 2 + tolerance
        && Math.abs(dy * Math.cos(a) - dx * Math.sin(a)) <= box.height / 2 + tolerance) break;
    } else {
      ctx.lineWidth = Math.max(1, s.w * Math.max(w, h)) + 2 * tolerance;
      trace(ctx, s, w, h);
      if (ctx.isPointInStroke(x, y)) break;
      if (s.t === 'arrow') {
        arrowHead(ctx, s, w, h);
        ctx.lineWidth = Math.max(1, 2 * tolerance);
        if (ctx.isPointInPath(x, y) || ctx.isPointInStroke(x, y)) break;
      }
    }
  }
  ctx.restore();
  return i;
}

/** Selection is a preview-only overlay. Keep dash lengths constant at any zoom. */
export function drawSelection(ctx: CanvasRenderingContext2D, s: MarkupShape, w: number, h: number, scale: number) {
  ctx.save();
  if (s.t === 'text' || s.t === 'icon') {
    const box = s.t === 'text' ? textBox(ctx, s, w, h) : iconBounds(ctx, s, w, h);
    if (s.t === 'text') pivot(ctx, box, s.angle);
    const pad = 4 * scale;
    ctx.beginPath();
    ctx.rect(box.x - pad, box.y - pad, box.width + 2 * pad, box.height + 2 * pad);
  } else if ('pts' in s && s.pts.length === 2) {
    ctx.beginPath();
    ctx.arc(s.pts[0] * w, s.pts[1] * h, s.w * Math.max(w, h) / 2 + 4 * scale, 0, Math.PI * 2);
  } else {
    trace(ctx, s, w, h);
  }
  ctx.lineJoin = 'round';
  ctx.strokeStyle = 'rgba(0,0,0,0.7)';
  ctx.lineWidth = 2.5 * scale;
  ctx.stroke();
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = 1.5 * scale;
  ctx.setLineDash([5 * scale, 3 * scale]);
  ctx.stroke();
  ctx.restore();
}

export function moveShape(s: MarkupShape, dx: number, dy: number): MarkupShape {
  const x = (v: number) => clamp(v + dx, -1, 2);
  const y = (v: number) => clamp(v + dy, -1, 2);
  if ('pts' in s) return { ...s, pts: s.pts.map((v, i) => i % 2 ? y(v) : x(v)) };
  if (s.t === 'text' || s.t === 'icon') return { ...s, x: x(s.x), y: y(s.y) };
  return { ...s, x1: x(s.x1), y1: y(s.y1), x2: x(s.x2), y2: y(s.y2) };
}

/** Relative scale and rotation about the current center. */
export function transformShape(ctx: CanvasRenderingContext2D, s: MarkupShape, w: number, h: number, factor: number, degrees: number): MarkupShape {
  // After a wider crop or fitting a long label, a mark can already be
  // smaller than the usual minimum. Rotating it must not enlarge it.
  if (s.t === 'icon') return { ...s, w: clamp(s.w * factor, Math.min(s.w, 0.035), 0.5) };
  if (s.t !== 'text') return s;
  const angle = (((s.angle ?? 0) + degrees) % 360 + 540) % 360 - 180;
  const next = { ...s, angle, w: clamp(s.w * factor, Math.min(s.w, 0.002), 0.1) };
  if (s.w === next.w) return next;
  const before = textBox(ctx, s, w, h), after = textBox(ctx, next, w, h);
  return moveShape(next, (before.width - after.width) / (2 * w), (before.height - after.height) / (2 * h));
}

/** Keep a newly inserted label visible even when placed near an edge. */
export function fitLabel(ctx: CanvasRenderingContext2D, s: MarkupShape, w: number, h: number): MarkupShape {
  if (s.t !== 'text' && s.t !== 'icon') return s;
  const box = s.t === 'text' ? textBox(ctx, s, w, h) : iconBounds(ctx, s, w, h);
  const pad = Math.min(w, h) * 0.015;
  const factor = Math.min(1, (w - 2 * pad) / box.width, (h - 2 * pad) / box.height);
  const next = { ...s, w: s.w * factor };
  const fitted = next.t === 'text' ? textBox(ctx, next, w, h) : iconBounds(ctx, next, w, h);
  const x = clamp(fitted.x, pad, w - pad - fitted.width);
  const y = clamp(fitted.y, pad, h - pad - fitted.height);
  return moveShape(next, (x - fitted.x) / w, (y - fitted.y) / h);
}
