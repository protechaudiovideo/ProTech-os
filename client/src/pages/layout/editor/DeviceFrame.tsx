import { RotateCw } from 'lucide-react';
import { deviceDimensions } from '@shared/layout/geometry';
import type { Device } from '@shared/layout/types';

const handles = {
  nw: [-1, -1], ne: [1, -1], se: [1, 1], sw: [-1, 1],
  n: [0, -1], e: [1, 0], s: [0, 1], w: [-1, 0],
} as const;
export type ResizeHandle = keyof typeof handles;

// Always measure displacement from pointer-down along the artwork's own axes.
// That preserves the opposite edge or corner even when the symbol is rotated.
export function resizeDevice(device: Device, unit: number, handle: ResizeHandle, dx: number, dy: number, locked: boolean) {
  const [sx, sy] = handles[handle];
  const [w, h] = deviceDimensions(device, unit);
  const angle = device.rot * Math.PI / 180;
  const cos = Math.cos(angle), sin = Math.sin(angle);
  const dw = sx * (dx * cos + dy * sin), dh = sy * (dy * cos - dx * sin);
  const initialX = device.stretchX ?? 1, initialY = device.stretchY ?? 1;
  let x = initialX * (1 + dw / w), y = initialY * (1 + dh / h);
  if (locked) {
    // Project onto the original diagonal. A side grip rescales around its
    // opposite midpoint, keeping the perpendicular dimension centered.
    const ratio = 1 + (dw * w + dh * h) / (sx * sx * w * w + sy * sy * h * h);
    const factor = Math.min(10 / Math.max(initialX, initialY), Math.max(0.1 / Math.min(initialX, initialY), ratio));
    x = initialX * factor;
    y = initialY * factor;
  }
  const clamp = (n: number) => Math.min(10, Math.max(0.1, n));
  const stretchX = clamp(x), stretchY = clamp(y);
  const shiftX = sx * w * (stretchX / initialX - 1) / 2;
  const shiftY = sy * h * (stretchY / initialY - 1) / 2;
  return { x: device.x + shiftX * cos - shiftY * sin, y: device.y + shiftX * sin + shiftY * cos, stretchX, stretchY };
}

type Props = { device: Device; unit: number; zoom: number; editable: boolean; coarse: boolean };

export function DeviceFrame({ device, unit, zoom, editable, coarse }: Props) {
  const [w, h] = deviceDimensions(device, unit);
  // Keep the outline on the ink. Move grips just outside tiny symbols so the
  // center still moves the device and neighboring grips remain distinct.
  const x = w * zoom / 2, y = h * zoom / 2;
  const gap = coarse ? 10 : 5;
  const grip = coarse ? 3.5 : 3;
  const rotateY = -y - (coarse ? 40 : 30);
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
        {Object.entries(handles).map(([handle, [sx, sy]]) => {
          const angle = device.rot + Math.atan2(sy, sx) * 180 / Math.PI;
          const cursor = ['ew', 'nwse', 'ns', 'nesw'][(Math.round(angle / 45) % 4 + 4) % 4];
          const target = coarse ? 13 : 8;
          const rx = Math.min(target, (x + gap) / 2), ry = Math.min(target, (y + gap) / 2);
          return (
            <g key={handle} data-handle="resize" data-corner={handle} data-testid={`handle-resize-${handle}`}
              transform={`translate(${sx * (x + gap)} ${sy * (y + gap)})`} pointerEvents="all" style={{ cursor: `${cursor}-resize` }}>
              <title>{!sx ? 'Stretch height' : !sy ? 'Stretch width' : 'Resize device'} · Hold Enter to keep proportions</title>
              <rect x={sx < 0 ? -target : -rx} y={sy < 0 ? -target : -ry}
                width={sx ? target + rx : 2 * rx} height={sy ? target + ry : 2 * ry} fill="transparent" />
              <rect x={-grip} y={-grip} width={2 * grip} height={2 * grip} rx={1.5} fill="white" stroke={blue} strokeWidth={1.5} />
            </g>
          );
        })}
      </>}
    </g>
  );
}
