import { describe, expect, it } from 'vitest';
import {
  arrangeMediaBox, assessMediaBox, coverClearance, emptyMediaBox, itemBounds, itemEnvelope, mediaBoxDocSchema, portPoint,
  rotatedFace, usableBox, type MediaBoxDoc, type MediaBoxItem,
} from '../../shared/media-box';

function item(id: string, patch: Partial<MediaBoxItem> = {}): MediaBoxItem {
  return { id, name: id, kind: 'device', rotation: 0, width: 3, height: 2, depth: 1,
    x: 1, y: 1, z: 0, mounting: 'plate', fastening: 'screws', source: 'field', clearance: { front: 0.25 }, ...patch };
}

// Artificial measurements exercise the same geometry as the builder, without claiming a product fit.
function fixture(): MediaBoxDoc {
  const doc = emptyMediaBox({ id: 'box', name: 'Assembly', source: 'field', usableWidth: 12, usableHeight: 8, usableDepth: 3, coverDepth: 0.25 });
  doc.items = [
    item('Player', { ports: [{ id: 'hdmi-out', label: 'Out', signal: 'hdmi', face: 'right', direction: 'out', required: true }] }),
    item('Receiver', { x: 8, ports: [{ id: 'hdmi-in', label: 'In', signal: 'hdmi', face: 'left', direction: 'in' }] }),
  ];
  doc.connections = [{ id: 'c', from: { itemId: 'Player', portId: 'hdmi-out' }, to: { itemId: 'Receiver', portId: 'hdmi-in' },
    label: 'HDMI 1', signal: 'hdmi', plugDepth: 0.75, bendRadius: 0.25, tested: true }];
  return doc;
}

describe('Media box design records', () => {
  it('preserves measurements, lock, assignment, hardware, route, wiring test and installer notes', () => {
    const doc = fixture();
    doc.items[0] = { ...doc.items[0]!, locked: true, sourceKey: 'job-line', projectItemId: 'job-line', unit: 2, catalogId: 'manual',
      btu: 22, watts: 6, outlets: 1, weightLb: 3 };
    doc.connections[0]!.points = [{ x: 6, y: 2, z: 0.5 }];
    doc.connections[0]!.notes = 'Tested at display';
    expect(mediaBoxDocSchema.parse(doc)).toEqual(doc);
    expect(assessMediaBox(doc)).toEqual({ status: 'fits', issues: [] });
  });

  it('rejects duplicate identifiers, invalid dimensions, nonfinite coordinates, mismatched assignments and orphan endpoints', () => {
    const doc = fixture(), [first] = doc.items;
    for (const patch of [
      { id: doc.items[1]!.id }, { width: 0 }, { z: Infinity }, { height: -3 }, { sourceKey: 'a', projectItemId: 'b' },
      { rotation: 45 }, { ports: [] }, { ports: [...first!.ports!, ...first!.ports!] }, { unknown: true },
    ]) {
      expect(mediaBoxDocSchema.safeParse({ ...doc, items: [{ ...first, ...patch }, doc.items[1]] }).success).toBe(false);
    }
    expect(mediaBoxDocSchema.safeParse({ ...doc, connections: [...doc.connections, ...doc.connections] }).success).toBe(false);
    expect(mediaBoxDocSchema.safeParse({ ...doc, connections: [{ ...doc.connections[0], plugDepth: -1 }] }).success).toBe(false);
  });
});

describe('Shared physical fit and wiring checks', () => {
  it('handles body, depth, side clearances, lid intrusion and rotated port offsets in the same coordinates', () => {
    const doc = fixture(), source = doc.items[0]!, port = source.ports![0]!;
    expect(usableBox(doc.box)).toEqual({ width: 12, height: 8, depth: 2.75 });
    expect(itemEnvelope(doc, source)).toMatchObject({ width: 4, height: 2, depth: 1.25 });
    expect(portPoint(source, port)).toEqual({ x: 4, y: 2, z: 0.5 });
    source.rotation = 90;
    expect(rotatedFace(source, 'right')).toBe('bottom');
    expect(itemBounds(source)).toMatchObject({ width: 2, height: 3 });
    expect(itemEnvelope(doc, source)).toMatchObject({ width: 2, height: 4 });
    expect(portPoint(source, port)).toEqual({ x: 2, y: 4, z: 0.5 });
    port.face = 'front';
    port.plugDepth = 1.75;
    const result = assessMediaBox(doc);
    expect(result.status).toBe('conflict');
    expect(result.issues[0]).toMatchObject({ itemId: source.id, message: expect.stringMatching(/cover by 0.25 in/) });
  });

  it('never certifies placeholder, outer-only or missing cable measurements', () => {
    const doc = fixture();
    expect(assessMediaBox(emptyMediaBox()).status).toBe('unknown');
    for (const key of ['usableWidth', 'usableHeight', 'usableDepth'] as const) {
      expect(assessMediaBox({ ...doc, box: { ...doc.box, width: 12, height: 8, depth: 3, [key]: undefined } }).status).toBe('unknown');
    }
    const unknown = fixture();
    delete unknown.items[0]!.depth;
    expect(assessMediaBox(unknown).status).toBe('unknown');
    delete doc.connections[0]!.bendRadius;
    expect(assessMediaBox(doc).status).toBe('unknown');
    doc.connections[0]!.bendRadius = 0;
    expect(assessMediaBox(doc).status).toBe('fits');
    delete doc.connections[0]!.plugDepth;
    expect(assessMediaBox(doc).status).toBe('unknown');
    doc.connections = [];
    expect(assessMediaBox(doc).status).toBe('unknown');
  });

  it('reports a genuine conflict even if unrelated measurements are missing and distinguishes a plug collision from body overlap', () => {
    const doc = fixture();
    doc.items[1]!.x = 5;
    doc.items.push(item('Unmeasured', { width: undefined }));
    const result = assessMediaBox(doc);
    expect(result.status).toBe('conflict');
    expect(result.issues[0]!.message).toContain('Connector');
    doc.items[1]!.x = 3.5;
    expect(assessMediaBox(doc).issues[0]!.message).toContain('Overlaps Player');
    doc.items[1]!.z = 1.25;
    expect(assessMediaBox(doc).status).toBe('unknown');
  });

  it('checks explicit waypoints through components, off the panel and on a clear route', () => {
    const doc = fixture(), wire = doc.connections[0]!;
    doc.items.push(item('Mount', { x: 5.5, width: 1, kind: 'bracket' }));
    wire.points = [{ x: 6, y: 2, z: 0.5 }];
    expect(assessMediaBox(doc).issues[0]).toMatchObject({ itemId: 'Mount', connectionId: 'c', message: expect.stringContaining('passes through') });
    wire.points = [{ x: 6, y: -1, z: 0.5 }];
    expect(assessMediaBox(doc).issues[0]!.message).toContain('outside');
    wire.points = [{ x: 5, y: 2, z: 0.5 }, { x: 5, y: 5, z: 0.5 }, { x: 7, y: 5, z: 0.5 }, { x: 7, y: 2, z: 0.5 }];
    expect(assessMediaBox(doc).status).toBe('fits');
  });

  it('reserves plug lengths and allows space for two bends sharing a cable run', () => {
    const doc = fixture();
    const wire = doc.connections[0]!;
    wire.points = [{ x: 5, y: 2, z: 0.5 }, { x: 5, y: 2.2, z: 0.5 }, { x: 7, y: 2.2, z: 0.5 }, { x: 7, y: 2, z: 0.5 }];
    expect(assessMediaBox(doc).issues[0]!.message).toContain('Run 2 needs 0.3 in more');
    wire.bendRadius = 0.1;
    expect(assessMediaBox(doc).status).toBe('fits');
    wire.plugDepth = 1;
    expect(assessMediaBox(doc).issues[0]!.message).toContain('Run 1 needs 0.1 in more');
  });

  it('rejects incompatible direction, signal, voltage and reused physical ports', () => {
    const doc = fixture();
    Object.assign(doc.items[0]!.ports![0]!, { direction: 'in', signal: 'power', voltage: 12 });
    doc.connections[0]!.voltage = 24;
    doc.connections.push({ ...doc.connections[0]!, id: 'second' });
    const messages = assessMediaBox(doc).issues.map(i => i.message).join(' ');
    for (const term of ['output', 'signals', 'Voltage mismatch', 'already in use']) expect(messages).toContain(term);
  });

  it('arranges around locked items, includes plug clearance, retains identifiers and never mutates the source', () => {
    const doc = fixture();
    doc.items[0]!.locked = true;
    doc.items[1]!.x = 1;
    const before = structuredClone(doc);
    const placed = arrangeMediaBox(doc);
    expect(doc).toEqual(before);
    expect(placed.items[0]).toEqual(doc.items[0]);
    expect(placed.connections).toEqual(doc.connections);
    expect(placed.items.map(i => i.id)).toEqual(doc.items.map(i => i.id));
    expect(assessMediaBox(placed).status).toBe('fits');
    expect(arrangeMediaBox(placed)).toEqual(placed);
  });

  it('can rotate to fit and retains an oversized device for correction', () => {
    const doc = fixture();
    doc.connections = [];
    doc.items = [item('Long', { width: 3, height: 9 })];
    expect(arrangeMediaBox(doc).items[0]!.rotation).toBe(90);
    doc.items[0]!.height = 14;
    expect(arrangeMediaBox(doc).items).toEqual(doc.items);
    expect(assessMediaBox(arrangeMediaBox(doc)).status).toBe('conflict');
  });
});


it('reserves cover intrusion, front plugs, cable bends and service space and refuses missing values', () => {
  const doc = fixture();
  expect(coverClearance(doc)).toBe(1.5);
  doc.items[0]!.ports![0]!.face = 'front';
  expect(coverClearance(doc)).toBe(0.75);
  doc.connections[0]!.points = [{ x: 6, y: 2, z: 2.85 }];
  expect(coverClearance(doc)).toBe(-0.1);
  delete doc.connections[0]!.bendRadius;
  expect(coverClearance(doc)).toBeNull();
  delete doc.box.coverDepth;
  expect(coverClearance(doc)).toBeNull();
});

it('requires routing when an unplanned straight run crosses a third part', () => {
  const doc = fixture();
  doc.items.push(item('Support', { x: 5.5, width: 1 }));
  expect(assessMediaBox(doc).issues).toContainEqual(expect.objectContaining({ status: 'unknown', itemId: 'Support' }));
});
