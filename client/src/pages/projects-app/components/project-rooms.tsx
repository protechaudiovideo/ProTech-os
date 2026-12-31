import { Layers3 } from 'lucide-react';
import { RoomIcon } from './room-icon';
import { Segmented } from '@/components/ds/segmented';
import { useIsPhone } from '@/components/ds/use-phone';
import { Button } from '@/components/ui/button';
import { peerLabel } from '@/components/ui/peer-row';
import type { Item } from '@shared/schema/projects';

export const roomName = (item: Item) => item.location || 'General';

export function projectRooms(items: Item[]) {
  const counts = new Map<string, number>();
  for (const item of items) {
    const room = roomName(item);
    counts.set(room, (counts.get(room) ?? 0) + 1);
  }
  return Array.from(counts, ([name, count]) => ({ name, count }))
    .sort((a,b) => a.name === 'General' ? 1 : b.name === 'General' ? -1 : a.name.localeCompare(b.name));
}

export function ProjectRooms({ rooms, selected, onChange }: {
  rooms: ReturnType<typeof projectRooms>;
  selected: string | null;
  onChange: (room: string | null) => void;
}) {
  const phone = useIsPhone();
  // Keep the reset distinct even when the project has a room named "All".
  const choices = [
    { name: null, label: 'All rooms', count: rooms.reduce((n, r) => n + r.count, 0) },
    ...rooms.map(room => ({ ...room, label: room.name.split(/[>›]/).at(-1)?.trim() || room.name })),
  ];
  if (rooms.length < 2) return null;
  if (phone) return (
    <Segmented aria-label="Rooms" testId="project-rooms" allPlacement="inline" size="compact"
      options={choices.map(({ name, label }) => ({
        value: name === null ? 'all' : 'room:' + name,
        // Joined choices already have insets. Separate room buttons need space before text wraps.
        ariaLabel: name ?? label,
        label: (
          <span title={name ?? label} className={choices.length < 4 ? 'min-w-0' : 'min-w-0 px-2 py-1 max-[360px]:px-1.5'}>
            <span className={`${peerLabel} line-clamp-2`}>{label}</span>
          </span>
        ),
      }))}
      value={selected === null ? 'all' : 'room:' + selected}
      onChange={key => onChange(key === 'all' ? null : key.slice(5))} />
  );
  return (
    <nav aria-label="Rooms" data-testid="project-rooms" className="sticky top-[calc(var(--shell-header-height)+3rem)] flex max-h-[calc(100dvh-var(--shell-header-height)-4rem)] w-40 shrink-0 flex-col gap-1 overflow-y-auto self-start">
      <div className="flex items-center justify-between px-2 text-small font-semibold">Rooms <span className="text-label text-ink-muted">{rooms.length}</span></div>
      {choices.map(({ name, label, count }) => {
        return <Button key={name ?? ''} type="button" variant={name === selected ? "secondary" : "ghost"} inset="compact" size="sm" aria-pressed={name === selected}
          className="w-full shrink-0 justify-start gap-2"
          title={name ?? label} aria-label={name ? `${name} ${count}` : undefined} onClick={() => onChange(name)}>
          {name == null ? <Layers3 aria-hidden="true" className="size-icon shrink-0" /> : <RoomIcon room={name} className="size-icon shrink-0" />}
          <span className={`${peerLabel} min-w-0 py-1 pr-1 text-start leading-4`}><span className="line-clamp-2">{label}</span></span>
          <span className="ml-auto shrink-0 text-label tabular-nums">{count}</span>
        </Button>;
      })}
    </nav>
  );
}
