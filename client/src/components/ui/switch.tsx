import * as React from 'react';
import * as SwitchPrimitives from '@radix-ui/react-switch';
import { cn } from '@/lib/utils';
import { drawTrack, scaleOptics } from '@/components/liquid-glass/controls/glass/draw';
import { PRESS, pressedLens, saturate, sliderOptics, stepSpring, type Spring } from '@/components/liquid-glass/controls/glass/physics';
import { useGlassControlCanvas, useGlassHost } from '@/components/ui/glass';

// Liquid Glass (D-46): the kit's switch (controls/Switch.tsx), drawn on our Radix switch. Radix keeps the behaviour
// (role="switch", keyboard, checked/onCheckedChange, the form value, data-state, test ids); the kit's renderer draws
// the track and a knob that swells into clear glass as it crosses it, in iOS proportions. Until the glass has drawn,
// and for good without WebGL2, the switch keeps its CSS look. Inside a table row, a ListRow or `data-glass-off` it
// stays CSS. The knob follows the value; a press swells it.

// The kit's design units: a 137 × 60 track with an 81 × 51 knob, and room around it for the glass's shadow.
const TRACK = { w: 137, h: 60 };
const KNOB = { w: 81, h: 51 };
const PAD = (TRACK.h - KNOB.h) / 2;
const MARGIN = { x: 60, top: 50, bottom: 130 };
const HEIGHT = 22;
const UNIT = HEIGHT / TRACK.h;
const TRAVEL = TRACK.w - KNOB.w - PAD * 2;
const LENS_SCALE = 1.55;
const KNOB_BOUNCE = 0.3;

const cssColor = (el: Element | null, token: string, fallback: string) => {
  const v = el ? getComputedStyle(el).getPropertyValue(token).trim() : '';
  return v ? `hsl(${v})` : fallback;
};

const Switch = React.forwardRef<
  React.ElementRef<typeof SwitchPrimitives.Root>,
  React.ComponentPropsWithoutRef<typeof SwitchPrimitives.Root>
>(({ className, onPointerDown, onPointerUp, onPointerLeave, onPointerCancel, ...props }, ref) => {
  const { on: glass, ref: setRef, node } = useGlassHost<HTMLButtonElement>(true, ref);
  // The value as Radix shows it (controlled or not): read from data-state on every frame.
  const sim = React.useRef({ pos: { x: 0, v: 0 } as Spring, press: { x: 0, v: 0 } as Spring, pressed: false, init: false });
  const isOn = () => node?.getAttribute('data-state') === 'checked';
  const { canvasRef, ready, invalidate } = useGlassControlCanvas(
    {
      width: (TRACK.w + MARGIN.x * 2) * UNIT,
      height: (TRACK.h + MARGIN.top + MARGIN.bottom) * UNIT,
      unit: UNIT,
      cursorLight: true,
      step(dt, reduced) {
        const s = sim.current;
        const target = isOn() ? 1 : 0;
        if (!s.init || reduced) {
          s.init = true;
          s.pos = { x: target, v: 0 };
          s.press = { x: s.pressed ? 1 : 0, v: 0 };
          return false;
        }
        const travelling = Math.abs(s.pos.x - target) > 0.08;
        const a = stepSpring(s.pos, target, 15, 1 - KNOB_BOUNCE, dt);
        const b = stepSpring(s.press, s.pressed || travelling ? 1 : 0, PRESS.omega, PRESS.zeta, dt);
        return a || b;
      },
      draw(bg, _fg, tokens) {
        const s = sim.current;
        const el = node;
        drawTrack(bg, {
          x: MARGIN.x * UNIT,
          y: (MARGIN.top + TRACK.h / 2) * UNIT,
          length: TRACK.w * UNIT,
          height: HEIGHT,
          fillEnd: (MARGIN.x + TRACK.w) * UNIT,
          track: cssColor(el, '--control-border', tokens.track),
          accent: cssColor(el, '--brand', tokens.accent),
          fillOpacity: saturate(s.pos.x),
        });
        const k = (KNOB.h * LENS_SCALE) / 120;
        const o = { ...scaleOptics(sliderOptics, k), refraction: 26, cornerRadius: 999 };
        const lens = pressedLens(s.press.x, KNOB, { w: KNOB.w * LENS_SCALE, h: KNOB.h * LENS_SCALE }, 1, o);
        return {
          ...lens,
          x: MARGIN.x + PAD + KNOB.w / 2 + s.pos.x * TRAVEL,
          y: MARGIN.top + TRACK.h / 2,
          stretchX: 1,
          stretchY: 1,
          shiftX: 0,
          // The resting knob stays a white pill in both themes.
          frostCenter: '#ffffff',
          frostEdge: '#e9ebef',
        };
      },
    },
    glass,
  );
  // A new value (a click, a key, the parent) moves the knob: Radix writes it to data-state.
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
    <SwitchPrimitives.Root
      className={cn(
        'peer relative inline-flex h-[22px] w-[50px] shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:bg-primary data-[state=unchecked]:bg-input',
        // Once the glass draws, it is the switch: the CSS track and knob step aside.
        ready && 'border-0 bg-transparent! shadow-none',
        className,
      )}
      data-glass-control={ready ? '' : undefined}
      onPointerDown={(e) => { press(true); onPointerDown?.(e); }}
      onPointerUp={(e) => { press(false); onPointerUp?.(e); }}
      onPointerLeave={(e) => { press(false); onPointerLeave?.(e); }}
      onPointerCancel={(e) => { press(false); onPointerCancel?.(e); }}
      {...props}
      ref={setRef}
    >
      {glass && (
        <canvas
          ref={canvasRef}
          aria-hidden="true"
          className="pointer-events-none absolute"
          style={{ left: -MARGIN.x * UNIT, top: -MARGIN.top * UNIT, width: (TRACK.w + MARGIN.x * 2) * UNIT, height: (TRACK.h + MARGIN.top + MARGIN.bottom) * UNIT }}
        />
      )}
      <SwitchPrimitives.Thumb
        className={cn(
          'pointer-events-none block h-[18px] w-[28px] rounded-full bg-background shadow-lg ring-0 transition-transform data-[state=checked]:translate-x-[18px] data-[state=unchecked]:translate-x-0',
          ready && 'invisible',
        )}
      />
    </SwitchPrimitives.Root>
  );
});
Switch.displayName = SwitchPrimitives.Root.displayName;

export { Switch };
