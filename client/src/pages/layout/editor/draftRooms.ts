import { DEVICE_MAP } from '@shared/layout/devices';
import type { Suggestion } from './placement';

export type DraftDevice = {
  id: string;
  label: string;
  mark: Suggestion['marks'][number];
  group: Suggestion;
};

export type DraftRoom = {
  id: string;
  name: string;
  types: { type: string; devices: DraftDevice[] }[];
  groups: Suggestion[];
};

function deviceLabel({ mark, group }: DraftDevice, index: number, devices: DraftDevice[]) {
  if (mark.type === 'shade') return group.source;
  if (mark.type === 'camera') {
    // The plan icon faces down at zero degrees.
    const facing = ['down', 'down left', 'left', 'up left', 'up', 'up right', 'right', 'down right'];
    return 'Facing ' + facing[Math.round(((mark.rot % 360) + 360) % 360 / 45) % 8];
  }
  const name = DEVICE_MAP[mark.type]?.name ?? mark.type;
  if (devices.length === 1) return name;
  if (devices.length === 2) {
    const other = devices[1 - index].mark;
    const dx = mark.x - other.x, dy = mark.y - other.y;
    if (Math.abs(dx) >= Math.abs(dy)) return dx < 0 ? 'Left' : 'Right';
    return dy < 0 ? 'Top' : 'Bottom';
  }
  if (devices.length === 4 && mark.type === 'ceiling_speaker') {
    const x = devices.reduce((sum, d) => sum + d.mark.x, 0) / 4;
    const y = devices.reduce((sum, d) => sum + d.mark.y, 0) / 4;
    return (mark.y < y ? 'Top' : 'Bottom') + (mark.x < x ? ' left' : ' right');
  }
  return name + ' ' + (index + 1);
}

// Preserve suggestion order, including multiple openings on the same wall.
// A title is not a room identity. Two offices can have the same name.
export function draftRooms(groups: Suggestion[]): DraftRoom[] {
  const rooms = new Map<string, DraftRoom>();
  for (const group of groups) {
    if (!group.marks.length) continue;
    const id = group.roomId ?? group.id;
    let room = rooms.get(id);
    if (!room) {
      room = { id, name: group.name, types: [], groups: [] };
      rooms.set(id, room);
    }
    room.groups.push(group);
    // The TV or soundbar can disappear as wall choices change. Count
    // within each group and device type so exclusions follow the device.
    const ordinals = new Map<string, number>();
    for (const mark of group.marks) {
      let bucket = room.types.find(t => t.type === mark.type);
      if (!bucket) {
        bucket = { type: mark.type, devices: [] };
        room.types.push(bucket);
      }
      const ordinal = (ordinals.get(mark.type) ?? 0) + 1;
      ordinals.set(mark.type, ordinal);
      bucket.devices.push({ id: `${group.id}/${mark.type}/${ordinal}`, label: '', mark, group });
    }
  }
  for (const room of rooms.values()) {
    for (const { devices } of room.types) {
      devices.forEach((d, i) => { d.label = deviceLabel(d, i, devices); });
    }
  }
  return [...rooms.values()];
}
