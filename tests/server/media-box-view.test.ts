import { describe, expect, it } from 'vitest';
import { bendHandles, boxProjection, fitExtents, moveInView } from '../../client/src/pages/rackbuilder/media-box-projection';
import { itemBounds, itemEnvelope, type MediaBoxDoc } from '../../shared/media-box';

const size = { width: 14, height: 20, depth: 3.5 };
const part = { x: 2, y: 3, z: .25, width: 6, height: 4, depth: 1.5 };
const extents = fitExtents(size, [part]);

describe('Media box canvas', () => {
  it('uses inches in every projection and puts the lid on the right in section', () => {
    const front = boxProjection('front', 1, .2, size, extents, 1);
    const side = boxProjection('side', 1, .2, size, extents, 1);
    expect(front.point(2, 3, .25)).toEqual({ x: 2, y: 3, z: .25 });
    expect(side.point(2, 3, .25)).toEqual({ x: .25, y: 3, z: -2 });
    expect(side.point(12, 3, 3.5).x).toBe(3.5);
  });

  it('keeps equipment and any connector overhang in the frame at every viewing angle', () => {
    const doc: MediaBoxDoc = {
      schema: 1, box: { id: 'case', name: 'Enclosure', ...size }, connections: [],
      items: [{ ...part, id: 'a', name: 'Mini amp', kind: 'device', rotation: 90, clearance: { front: 3, bottom: 4 } }],
    };
    const item = doc.items[0]!;
    const b = fitExtents(size, [itemEnvelope(doc, item)]);
    expect(itemBounds(item).width).toBe(4);
    expect(b.x).toBe(-2);
    expect(b.depth).toBe(4.75);
    for (const aspect of [.7, 1.5]) for (const mode of ['front', 'side', '3d'] as const) {
      const first = boxProjection(mode, 0, 0, size, b, aspect);
      for (const yaw of [0, .4, 1.2, 2, 3.5, 5]) {
        const cam = boxProjection(mode, yaw, .5, size, b, aspect);
        expect(cam.widthInches).toBe(first.widthInches);
        expect(cam.widthInches / cam.heightInches).toBeCloseTo(aspect);
        for (const x of [b.x, b.x + b.width]) for (const y of [0, 20]) for (const z of [0, b.depth]) {
          const { x: sx, y: sy } = cam.point(x, y, z);
          expect(Math.abs(sx - cam.center.x)).toBeLessThan(cam.widthInches / 2);
          expect(Math.abs(sy - cam.center.y)).toBeLessThan(cam.heightInches / 2);
        }
      }
    }
  });

  it('keeps both bend controls reachable in section without modifying coincident waypoints', () => {
    const route = [0,1,1,2].map(y=>({x:0,y}));
    const handles=bendHandles(route,.05);
    expect(handles[0]!.x).not.toBe(handles[1]!.x);
    expect(route.map(p=>p.x)).toEqual([0,0,0,0]);
  });

  it('snaps only moved axes and never moves equipment during an orbit', () => {
    const shift = { x: .175, y: .025 };
    expect(moveInView('front', part, size, shift, 1/16)).toEqual({ x: 2.1875, y: 3, z: .25 });
    expect(moveInView('side', part, size, shift, 1/16)).toEqual({ x: 2, y: 3, z: .4375 });
    expect(moveInView('3d', part, size, shift, 1/16)).toEqual({ x: 2, y: 3, z: .25 });
    expect(moveInView('front', { ...part, y: 1.062 }, size, { x: .5, y: 0 }, .5).y).toBe(1.062);
  });
});
