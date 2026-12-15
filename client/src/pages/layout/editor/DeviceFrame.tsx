import { RotateCw } from 'lucide-react';
import { DEVICE_MAP, shapeSize } from '@shared/layout/devices';
import type { Device, Pt } from '@shared/layout/types';

const corners = {
  nw: [-1, -1], ne: [1, -1], se: [1, 1], sw: [-1, 1],
} as const;

function dimensions(device: Device, unit: number): Pt {
  const def = DEVICE_MAP[device.type]!;
  const [w, h] = shapeSize(def.shape, def.code);
  return [unit * w, unit * h];
}

// Full diagonal from the fixed corner to the dragged corner, in PDF coordinates.
export function resizeDiagonal(device: Device, unit: number, corner: string): Pt {
  const [sx, sy] = corners[corner as keyof typeof corners];
  const [w, h] = dimensions(device, unit);
  const angle = device.rot * Math.PI / 180;
  const cos = Math.cos(angle), sin = Math.sin(angle);
  return [sx * w * cos - sy * h * sin, sx * w * sin + sy * h * cos];
}

// Project the pointer displacement onto the original diagonal. Measuring from
// pointer-down keeps the grip's screen padding and an off-center tap out of the math.
export function resizeFromCorner(device: Device, [vx, vy]: Pt, dx: number, dy: number) {
  const ratio = 1 + (dx * vx + dy * vy) / (vx * vx + vy * vy);
  const size = Math.min(6, Math.max(0.2, +(device.size * ratio).toFixed(3)));
  const shift = (size / device.size - 1) / 2;
  return { x: device.x + vx * shift, y: device.y + vy * shift, size };
}

type Props = { device: Device; unit: number; zoom: number; editable: boolean; coarse: boolean };

export function DeviceFrame({ device, unit, zoom, editable, coarse }: Props) {
  const [w, h] = dimensions(device, unit);
  // Work in screen pixels inside the rotating frame, even when the PDF is zoomed out.
  const pad = editable ? (coarse ? 15 : 8) : 3;
  const x = w * zoom / 2 + pad, y = h * zoom / 2 + pad;
  const grip = coarse ? 5 : 4;
  const rotateY = -y - (coarse ? 32 : 25);
  const blue = '#1479ed';
  return (
    <g transform={`translate(${device.x} ${device.y}) rotate(${device.rot}) scale(${1 / zoom})`} pointerEvents="none">
      <rect data-testid="selection-box" x={-x} y={-y} width={2 * x} height={2 * y} fill="none" stroke={blue} strokeWidth={1.5} />
      {editable && <>
        <line x1={0} y1={-y} x2={0} y2={rotateY} stroke={blue} strokeWidth={1.5} />
        <g data-handle="rotate" data-testid="handle-rotate" transform={`translate(0 ${rotateY}) rotate(${-device.rot})`}
          className="cursor-grab" pointerEvents="all">
          <title>Rotate device · Hold Shift for free rotation</title>
          <circle r={coarse ? 18 : 13} fill="transparent" />
          <circle r={coarse ? 11 : 10} fill={blue} stroke="white" strokeWidth={1.5} />
          <RotateCw x={-6.5} y={-6.5} size={13} color="white" strokeWidth={2.3} />
        </g>
        {Object.entries(corners).map(([corner, [sx, sy]]) => {
          const angle = device.rot + (sx === sy ? 45 : 135);
          const cursor = ['ew', 'nwse', 'ns', 'nesw'][Math.round(angle / 45) % 4];
          return (
            <g key={corner} data-handle="resize" data-corner={corner} data-testid={`handle-resize-${corner}`}
              transform={`translate(${sx * x} ${sy * y})`} pointerEvents="all" style={{ cursor: `${cursor}-resize` }}>
              <title>Resize device</title>
              <circle r={coarse ? 15 : 9} fill="transparent" />
              <rect x={-grip} y={-grip} width={2 * grip} height={2 * grip} rx={1.5} fill="white" stroke={blue} strokeWidth={1.6} />
            </g>
          );
        })}
      </>}
    </g>
  );
}
