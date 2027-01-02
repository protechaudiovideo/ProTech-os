// Orthographic projection keeps the two editable views to scale. A turntable
// rotates the very same inch coordinates, including wires and plug clearance.
import type { MediaBoxPoint } from '@shared/media-box';

export type BoxAngle = 'front' | 'side' | '3d';
export type XY = { x: number; y: number };
export type Volume = { width: number; height: number; depth: number };
export type Bounds = Volume & MediaBoxPoint;
export const bounded = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

export function boxProjection(mode: BoxAngle, yaw: number, pitch: number, size: Volume, extents: Bounds, aspect: number) {
  const a = mode === 'front' ? 0 : mode === 'side' ? -Math.PI / 2 : yaw;
  const b = mode === '3d' ? pitch : 0;
  const c = mode === 'side' ? 0 : Math.cos(a), s = Math.sin(a);
  const u = Math.cos(b), v = Math.sin(b);
  const axis = { x: u * s, y: -v, z: u * c };
  function point(x: number, y: number, z: number) {
    return { x: c * x - s * z, y: v * s * x + u * y + v * c * z, z: axis.x * x + axis.y * y + axis.z * z };
  }
  const { width, height, depth } = size;
  const center = mode === '3d' ? point(width / 2, height / 2, depth / 2)
    : point(extents.x + extents.width / 2, extents.y + extents.height / 2, extents.z + extents.depth / 2);
  // Keep a constant scale during rotation. Orthogonal views fit outlying parts too.
  const radius = Math.hypot(...(['width','height','depth'] as const).map((dim, i) => {
    const start = extents[(['x','y','z'] as const)[i]!];
    return Math.max(size[dim] - 2 * start, 2 * (start + extents[dim]) - size[dim]);
  }));
  const frameWidth = mode === '3d' ? radius : mode === 'side' ? extents.depth : extents.width;
  const frameHeight = mode === '3d' ? radius : extents.height;
  const margin = Math.max(0.75, Math.max(width, height, depth) * 0.095);
  const widthInches = Math.max(frameWidth + margin * 2, (frameHeight + margin * 2) * aspect);
  const heightInches = widthInches / aspect;
  function face(x: number, y: number, z: number) {
    const o = point(x, y, z);
    return 'matrix(' + [c, v * s, 0, u, o.x, o.y].join(' ') + ')';
  }
  return { point, center, widthInches, heightInches, axis, face };
}

export type BoxProjection = ReturnType<typeof boxProjection>;

export function fitExtents(volume: Volume, items: Bounds[]): Bounds {
  const x = Math.min(0, ...items.map(i => i.x));
  const y = Math.min(0, ...items.map(i => i.y));
  const z = Math.min(0, ...items.map(i => i.z));
  return {
    x, y, z,
    width: Math.max(volume.width, ...items.map(i => i.x + i.width)) - x,
    height: Math.max(volume.height, ...items.map(i => i.y + i.height)) - y,
    depth: Math.max(volume.depth, ...items.map(i => i.z + i.depth)) - z,
  };
}

/** Dragging cannot silently change the hidden axis. The fit checker reports
 * overhang, while the view keeps a handle inside the enclosure for recovery. */
export function moveInView(mode: BoxAngle, part: Bounds, size: Volume, delta: XY, increment: number) {
  if (mode === '3d') return { x: part.x, y: part.y, z: part.z };
  const next = (axis: 'x'|'y'|'z', dim: keyof Volume, by: number) => {
    if (!by) return part[axis];
    const tab = Math.min(0.4, part[dim], size[dim]);
    return bounded(Math.round((part[axis] + by) / increment) * increment, tab - part[dim], size[dim] - tab);
  };
  return {
    x: mode === 'front' ? next('x', 'width', delta.x) : part.x,
    y: next('y', 'height', delta.y),
    z: mode === 'side' ? next('z', 'depth', delta.x) : part.z,
  };
}

/** Two turns separated only on the hidden axis can occupy one projected
 * point. Offset their controls, never the route itself. */
export function bendHandles(route: XY[], pixel: number) {
  const occupied = [route[0]!,route[route.length-1]!];
  return route.slice(1,-1).map(point=>{
    let x = point.x;
    for (let n=0; n<=route.length*2; n++) {
      const step=Math.ceil(n/2)*(n%2?-1:1);
      x=point.x+step*24*pixel;
      if(occupied.every(p=>Math.hypot(x-p.x,point.y-p.y)>18*pixel)) break;
    }
    const handle={x,y:point.y};
    occupied.push(handle);
    return handle;
  });
}
