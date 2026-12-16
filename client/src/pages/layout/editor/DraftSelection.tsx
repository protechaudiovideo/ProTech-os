import { useId, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { DEVICE_MAP } from '@shared/layout/devices';
import { IconPreview } from '../Prims';
import { walls, type Wall } from './roomLayout';
import type { DraftDevice, DraftRoom } from './draftRooms';

const names: Record<string, string> = {
  ceiling_speaker: 'Ceiling speaker', outdoor_speaker: 'Outdoor speaker', shade: 'Shade',
  tv: 'TV', soundbar: 'Soundbar', camera: 'Camera', ap: 'Access point', rack: 'Rack', doorbell: 'Doorbell',
};

type Selection = {
  excluded: ReadonlySet<string>;
  toggle: (devices: DraftDevice[], include: boolean) => void;
};

function Branch({ name, summary, devices, excluded, toggle, icon, children }: Selection & {
  name: string; summary?: string; devices: DraftDevice[]; icon?: string; children?: React.ReactNode;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const count = devices.filter(d => !excluded.has(d.id)).length;
  const label = summary ? name + ' · ' + summary : name;
  const content = <>
    {icon && <IconPreview def={DEVICE_MAP[icon]!} size={18} />}
    <span className="min-w-0 flex-1 break-words">
      <span className={icon ? 'text-small' : 'text-sm font-medium'}>{name}</span>
      {summary && <span className="block text-label leading-snug text-ink-muted">{summary}</span>}
    </span>
    {children && <>
      <span className="text-label tabular-nums text-ink-muted">{count}/{devices.length}</span>
      <ChevronRight className={`size-4 shrink-0 text-ink-muted transition-transform motion-reduce:transition-none ${open ? 'rotate-90' : ''}`} />
    </>}
  </>;
  const row = 'flex min-h-10 min-w-0 flex-1 cursor-pointer items-center gap-1.5 py-1.5 pr-1 text-left';
  return <>
    <div className="flex items-stretch">
      <label className="flex min-h-10 w-9 shrink-0 cursor-pointer items-center justify-center">
        <input id={id} type="checkbox" aria-label={label} className="size-4 cursor-pointer accent-brand"
          ref={input => { if (input) input.indeterminate = count > 0 && count < devices.length; }}
          checked={count === devices.length} onChange={e => toggle(devices, e.target.checked)} />
      </label>
      {children
        ? <button type="button" aria-expanded={open} aria-label={`${open ? 'Collapse' : 'Expand'} ${name}`}
            className={row} onClick={() => setOpen(v => !v)}>{content}</button>
        : <label htmlFor={id} className={row}>{content}</label>}
    </div>
    {open && <div className="ml-4 border-l border-line">{children}</div>}
  </>;
}

export function DraftSelection({ rooms, excluded, toggle, changeWall }: Selection & {
  rooms: DraftRoom[]; changeWall: (id: string, wall: Wall) => void;
}) {
  return rooms.map(room => {
    const devices = room.types.flatMap(t => t.devices);
    const summary = room.types.map(t => {
      const name = names[t.type] ?? DEVICE_MAP[t.type]!.name;
      return t.devices.length > 1 ? t.devices.length + ' ' + name.toLowerCase() + 's' : name;
    }).join(' · ');
    return <div role="group" aria-label={room.name} key={room.id} className="border-t border-line">
      <Branch name={room.name} devices={devices} summary={summary} excluded={excluded} toggle={toggle}>
        {room.types.map(({ type, devices: items }) => {
          const name = names[type] ?? DEVICE_MAP[type]!.name;
          return <Branch key={type} name={items.length > 1 ? name + 's' : name} icon={type}
            devices={items} excluded={excluded} toggle={toggle}>
            {items.length > 1 && items.map((d, i) => (
              <label key={d.id} className="flex min-h-10 cursor-pointer items-center gap-2 px-2.5 text-small">
                <input type="checkbox" aria-label={`${name} ${i + 1} · ${d.label}`} className="size-4 shrink-0 accent-brand"
                  checked={!excluded.has(d.id)} onChange={e => toggle([d], e.target.checked)} />
                {d.label}
              </label>
            ))}
          </Branch>;
        })}
        {room.groups.filter(g => g.wall).map(g =>
          <label key={g.id} className="ml-3 flex min-h-11 items-center justify-between gap-2 text-small">
            TV wall
            <select aria-label="TV wall" value={g.wall} disabled={devices.every(d => d.group !== g || excluded.has(d.id))}
              className="h-9 min-w-0 rounded-lg border border-line bg-surface px-2 text-base text-ink md:text-sm"
              onChange={e => changeWall(g.id, e.target.value as Wall)}>
              {walls.map(w => <option key={w} value={w}>{w[0].toUpperCase() + w.slice(1)}</option>)}
            </select>
          </label>)}
      </Branch>
    </div>;
  });
}
