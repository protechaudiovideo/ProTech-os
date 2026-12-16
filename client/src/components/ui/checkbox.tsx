import * as React from 'react';
import * as CheckboxPrimitive from '@radix-ui/react-checkbox';
import { cn } from '@/lib/utils';
import { Check } from 'lucide-react';
import { roundRect, scaleOptics } from '@/components/liquid-glass/controls/glass/draw';
import { PRESS, pressedLens, saturate, sliderOptics, stepSpring, type Spring } from '@/components/liquid-glass/controls/glass/physics';
import { useGlassControlCanvas, useGlassHost } from '@/components/ui/glass';

// Liquid Glass (D-46): the kit's checkbox (controls/Checkbox.tsx, a cap of clear glass over a recessed box whose
// check draws itself in beneath it), drawn on our Radix checkbox. Radix keeps the behaviour (role="checkbox",
// keyboard, checked / "indeterminate" / onCheckedChange, the form value, data-state, test ids). The box keeps a
// 3:1 edge in the input-border colour under the glass, so it reads outdoors. Until the glass has drawn, for good
// without WebGL2, and inside a table row, a ListRow or `data-glass-off` (row selection in long lists), the checkbox
// keeps its CSS look.

const BOX = 100;
const MARGIN = { x: 40, top: 40, bottom: 120 };
/** The cap overhangs the box and bends it at rest too, so the glass always reads as glass. */
const CAP = 1.2;
const REST_BEND = 0.55;
const SWELL = 1.18;
const RADIUS = 30;

const cssColor = (el: Element | null, token: string, fallback: string) => {
  const v = el ? getComputedStyle(el).getPropertyValue(token).trim() : '';
  return v ? `hsl(${v})` : fallback;
};

function drawMark(ctx: CanvasRenderingContext2D, state: string, progress: number, cx: number, cy: number, b: number, color: string) {
  if (progress <= 0.02) return;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = b * 0.13;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  if (state === 'indeterminate') {
    ctx.globalAlpha = progress;
    ctx.beginPath();
    ctx.moveTo(cx - b * 0.25, cy);
    ctx.lineTo(cx + b * 0.25, cy);
    ctx.stroke();
    ctx.restore();
    return;
  }
  // The check stroke draws itself in as the fill arrives (the kit's own mark).
  const pts = [[-0.27, 0.02], [-0.08, 0.2], [0.29, -0.2]].map(([px, py]) => [cx + px * b, cy + py * b]);
  const l1 = Math.hypot(pts[1][0] - pts[0][0], pts[1][1] - pts[0][1]);
  const l2 = Math.hypot(pts[2][0] - pts[1][0], pts[2][1] - pts[1][1]);
  ctx.setLineDash([l1 + l2, l1 + l2]);
  ctx.lineDashOffset = (l1 + l2) * (1 - progress);
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  ctx.lineTo(pts[1][0], pts[1][1]);
  ctx.lineTo(pts[2][0], pts[2][1]);
  ctx.stroke();
  ctx.restore();
}

const Checkbox = React.forwardRef<
  React.ElementRef<typeof CheckboxPrimitive.Root>,
  React.ComponentPropsWithoutRef<typeof CheckboxPrimitive.Root>
>(({ className, onPointerDown, onPointerUp, onPointerLeave, onPointerCancel, ...props }, ref) => {
  const { on: glass, ref: setRef, node } = useGlassHost<HTMLButtonElement>(true, ref);
  // The box's size in px, as its classes make it (size-4 by default, size-5 or size-3.5 at some call sites).
  const [box, setBox] = React.useState(16);
  React.useLayoutEffect(() => {
    if (glass && node) setBox(node.offsetWidth || 16);
  }, [glass, node]);
  const unit = box / BOX;
  const sim = React.useRef({ fill: { x: 0, v: 0 } as Spring, press: { x: 0, v: 0 } as Spring, pressed: false, init: false });
  const stateOf = () => node?.getAttribute('data-state') ?? 'unchecked';
  const size = { width: (BOX + MARGIN.x * 2) * unit, height: (BOX + MARGIN.top + MARGIN.bottom) * unit };
  const { canvasRef, ready, invalidate } = useGlassControlCanvas(
    {
      ...size,
      unit,
      cursorLight: true,
      step(dt, reduced) {
        const s = sim.current;
        const on = stateOf() !== 'unchecked' ? 1 : 0;
        if (!s.init || reduced) {
          s.init = true;
          s.fill = { x: on, v: 0 };
          s.press = { x: s.pressed ? 1 : 0, v: 0 };
          return false;
        }
        const a = stepSpring(s.fill, on, 18, 1, dt);
        const b = stepSpring(s.press, s.pressed ? 1 : 0, PRESS.omega, PRESS.zeta, dt);
        return a || b;
      },
      draw(bg) {
        const s = sim.current;
        const el = node;
        const x = MARGIN.x * unit;
        const y = MARGIN.top * unit;
        const r = (RADIUS / BOX) * box;
        // The recessed box with a 3:1 edge, the brand fill, then the mark: all beneath the glass.
        roundRect(bg, x + 0.75, y + 0.75, box - 1.5, box - 1.5, r);
        bg.lineWidth = 1.5;
        bg.strokeStyle = cssColor(el, '--control-border', '#8b949e');
        bg.stroke();
        const p = saturate(s.fill.x);
        if (p > 0) {
          bg.save();
          bg.globalAlpha = p;
          roundRect(bg, x, y, box, box, r);
          bg.fillStyle = cssColor(el, '--brand', '#0a6fbe');
          bg.fill();
          drawMark(bg, stateOf(), p, x + box / 2, y + box / 2, box, cssColor(el, '--on-brand', '#ffffff'));
          bg.restore();
        }
        const scaled = scaleOptics(sliderOptics, (BOX * CAP * SWELL) / 120);
        const o = { ...scaled, restRefraction: scaled.refraction * REST_BEND, cornerRadius: RADIUS * CAP * SWELL };
        const lens = pressedLens(s.press.x, { w: BOX * CAP, h: BOX * CAP }, { w: BOX * CAP * SWELL, h: BOX * CAP * SWELL }, 0, o);
        lens.radius = RADIUS * (lens.hy / (BOX / 2));
        return { ...lens, x: MARGIN.x + BOX / 2, y: MARGIN.top + BOX / 2, stretchX: 1, stretchY: 1, shiftX: 0 };
      },
    },
    glass,
  );
  // A new value (a click, a key, the parent) fills or empties the box: Radix writes it to data-state.
  React.useEffect(() => {
    const el = node;
    if (!glass || !el) return;
    const mo = new MutationObserver(() => invalidate());
    mo.observe(el, { attributes: true, attributeFilter: ['data-state'] });
    return () => mo.disconnect();
  }, [glass, node, invalidate]);
  const press = (down: boolean) => {
    sim.current.pressed = down;
    invalidate();
  };
  return (
    <CheckboxPrimitive.Root
      ref={setRef}
      className={cn(
        // Design system: a 16px box with 5px corners (the glass box's own proportion), the 3:1 control-border edge
        // until it is ticked, then the brand blue.
        'relative grid place-content-center peer h-4 w-4 shrink-0 rounded-[5px] border border-input focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:border-primary data-[state=checked]:bg-primary data-[state=checked]:text-primary-foreground data-[state=indeterminate]:border-primary data-[state=indeterminate]:bg-primary data-[state=indeterminate]:text-primary-foreground',
        // Once the glass draws, it is the checkbox: the CSS box and check step aside.
        ready && 'border-0 bg-transparent! shadow-none',
        className,
      )}
      data-glass-control={ready ? '' : undefined}
      onPointerDown={(e) => { press(true); onPointerDown?.(e); }}
      onPointerUp={(e) => { press(false); onPointerUp?.(e); }}
      onPointerLeave={(e) => { press(false); onPointerLeave?.(e); }}
      onPointerCancel={(e) => { press(false); onPointerCancel?.(e); }}
      {...props}
    >
      {glass && (
        <canvas
          ref={canvasRef}
          aria-hidden="true"
          className="pointer-events-none absolute"
          style={{ left: -MARGIN.x * unit, top: -MARGIN.top * unit, ...size }}
        />
      )}
      <CheckboxPrimitive.Indicator className={cn('grid place-content-center text-current', ready && 'invisible')}>
        <Check className="size-3" strokeWidth={3} />
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  );
});
Checkbox.displayName = CheckboxPrimitive.Root.displayName;

export { Checkbox };
