import { nativeSelectClass } from '@/components/ui/kit-styles';
import { useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { DEVICE_MAP } from '@shared/layout/devices';
import { Segmented } from '@/components/ds/segmented';
import { IconPreview } from '../Prims';
import { walls, type Wall } from './roomLayout';
import type { DraftDevice, DraftRoom } from './draftRooms';

const names: Record<string, string> = {
  ceiling_speaker: 'Ceiling speaker', outdoor_speaker: 'Outdoor speaker', shade: 'Shade',
  tv: 'TV', soundbar: 'Soundbar', camera: 'Camera', ap: 'Access point', rack: 'Rack', doorbell: 'Doorbell',
};

const views = [{ value: 'room', label: 'Rooms' }, { value: 'type', label: 'Device type' }] as const;
type View = typeof views[number]['value'];

type Selection = {
  excluded: ReadonlySet<string>;
  toggle: (devices: DraftDevice[], include: boolean) => void;
  changeWall: (id: string, wall: Wall) => void;
};

type Row = { device: DraftDevice; room: DraftRoom; name: string; detail: string; ordinal: number };
type Section = { id: string; name: string; summary?: string; icon?: string; rows: Row[] };

// Both views reference the same marks. Regrouping never changes the add order or the selection.
function sections(rooms: DraftRoom[], view: View) {
  const groups = new Map<string, Section>();
  for (const room of rooms) {
    const summary = view === 'room' ? room.types.map(({ type, devices }) => {
      const name = names[type] ?? DEVICE_MAP[type]!.name;
      return devices.length === 1 ? name : devices.length + ' ' + (type === 'tv' ? name : name.toLowerCase()) + 's';
    }).join(' · ') : undefined;
    for (const { type, devices } of room.types) {
      const name = names[type] ?? DEVICE_MAP[type]!.name;
      const id = view === 'room' ? room.id : type;
      let group = groups.get(id);
      if (!group) {
        group = { id, name: view === 'room' ? room.name : name + 's', summary, icon: view === 'type' ? type : undefined, rows: [] };
        groups.set(id, group);
      }
      for (const [index, device] of devices.entries()) {
        const detail = devices.length > 1 || type === 'shade' || type === 'camera' ? device.label : '';
        group.rows.push({ device, room, name, detail, ordinal: index + 1 });
      }
    }
  }
  return [...groups.values()];
}

function DeviceGroup({ section, excluded, toggle, changeWall }: Selection & { section: Section }) {
  const [open, setOpen] = useState(false);
  const { icon, name, summary, rows } = section;
  const devices = rows.map(row => row.device);
  const count = devices.filter(d => !excluded.has(d.id)).length;
  return <div role="group" aria-label={name} className="border-t border-line">
    <div className="flex items-stretch">
      <label className="flex min-h-10 w-9 shrink-0 cursor-pointer items-center justify-center">
        <input type="checkbox" aria-label={summary ? name + ' · ' + summary : name} className="size-4 cursor-pointer accent-brand"
          ref={input => { if (input) input.indeterminate = count > 0 && count < devices.length; }}
          checked={count === devices.length} onChange={e => toggle(devices, e.target.checked)} />
      </label>
      <button type="button" aria-expanded={open} aria-label={`${open ? 'Collapse' : 'Expand'} ${name}`}
        className="flex min-h-10 min-w-0 flex-1 items-center gap-1.5 py-1.5 pr-1 text-left" onClick={() => setOpen(v => !v)}>
        {icon && <IconPreview def={DEVICE_MAP[icon]!} size={18} />}
        <span className="min-w-0 flex-1 break-words">
          <span className="text-sm font-medium">{name}</span>
          {summary && <span className="block text-label leading-snug text-ink-muted">{summary}</span>}
        </span>
        <span className="text-label tabular-nums text-ink-muted">{count}/{devices.length}</span>
        <ChevronRight className={`size-4 shrink-0 text-ink-muted transition-transform motion-reduce:transition-none ${open ? 'rotate-90' : ''}`} />
      </button>
    </div>
    {open && <div className="ml-4 border-l border-line">
      {rows.map(({ device, room, name, detail, ordinal }) => {
        const type = device.mark.type;
        const title = icon ? room.name : name;
        const label = [name + (detail ? ' ' + ordinal : ''), room.name, detail].filter(Boolean).join(' · ');
        return <label key={device.id} className="flex min-h-10 cursor-pointer items-center gap-2 px-2.5 py-1 text-small">
          <input type="checkbox" aria-label={label} className="size-4 shrink-0 accent-brand"
            checked={!excluded.has(device.id)} onChange={e => toggle([device], e.target.checked)} />
          {!icon && <IconPreview def={DEVICE_MAP[type]!} size={17} />}
          <span className="min-w-0 break-words">{title}
            {detail && <span className="text-ink-muted"> · {detail}</span>}
          </span>
        </label>;
      })}
      {!icon && rows[0].room.groups.filter(g => g.wall).map(g =>
        <label key={g.id} className="ml-3 flex min-h-11 items-center justify-between gap-2 text-small">
          TV wall
          <select aria-label="TV wall" value={g.wall} disabled={devices.every(d => d.group !== g || excluded.has(d.id))}
            className={nativeSelectClass + ' text-ink'}
            onChange={e => changeWall(g.id, e.target.value as Wall)}>
            {walls.map(w => <option key={w} value={w}>{w[0].toUpperCase() + w.slice(1)}</option>)}
          </select>
        </label>)}
    </div>}
  </div>;
}

export function DraftSelection({ rooms, ...selection }: Selection & { rooms: DraftRoom[] }) {
  const [view, setView] = useState<View>('room');
  return <>
    <Segmented<View> options={views} value={view} onChange={setView} aria-label="Group suggested devices by"
      className="mb-2 w-full shrink-0 overflow-clip" />
    <div key={view} className="md:min-h-0 md:overflow-y-auto">
      {sections(rooms, view).map(section => <DeviceGroup key={section.id} section={section} {...selection} />)}
    </div>
  </>;
}
