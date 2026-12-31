import { EyeOff, ListFilter } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { DEVICE_MAP } from '@shared/layout/devices';
import { plural } from '../api';
import { IconPreview } from '../Prims';
import { ed, useEditor } from './store';

export function DeviceFilter() {
  const devices = useEditor(s => s.doc!.devices);
  const hidden = useEditor(s => s.hiddenTypes);
  if (!devices.length) return null;
  const counts = new Map<string, number>();
  for (const d of devices) counts.set(d.type, (counts.get(d.type) ?? 0) + 1);
  const types = [...counts.keys()].sort((a, b) => DEVICE_MAP[a].name.localeCompare(DEVICE_MAP[b].name));
  const active = types.some(type => hidden.includes(type));

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button type="button" surface="tool-icon" title="Filter devices" aria-label="Filter devices"
          data-testid="button-device-filter" aria-pressed={active}>
          <ListFilter className={active ? 'text-danger' : undefined} />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="center" inset="compact" aria-label="Filter devices">
        <div className="flex max-h-[calc(var(--radix-popover-content-available-height)-2rem)] flex-col">
          <div className="flex items-center justify-between gap-2 px-1">
            <h3 className="text-heading">Devices on all floors</h3>
            <Button size="sm" variant="ghost" tone="brand" disabled={!active} onClick={() => ed.setHiddenTypes([])}>Show all</Button>
          </div>
          <div className="min-h-0 overflow-y-auto overscroll-contain">
            {types.map(type => {
              const def = DEVICE_MAP[type];
              const visible = !hidden.includes(type);
              return (
                <div key={type} className="flex items-center gap-1 px-1">
                  <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 py-1.5 text-small">
                    <Checkbox checked={visible} data-testid={`filter-type-${type}`} aria-label={def.name}
                      onCheckedChange={checked => ed.setHiddenTypes(checked ? hidden.filter(t => t !== type) : [...hidden, type])} />
                    <IconPreview def={def} size={16} />
                    <span className={visible ? 'text-ink' : 'text-danger'}>{def.name} ({counts.get(type)})</span>
                  </label>
                  <Button size="sm" variant="ghost" tone="brand" aria-label={`Only show ${def.name}`}
                    data-testid={`filter-only-${type}`} onClick={() => ed.setHiddenTypes(types.filter(t => t !== type))}>Only</Button>
                </div>
              );
            })}
          </div>
          <p className="border-t border-line px-1 pt-2 text-label text-ink-muted">You can apply this filter when exporting.</p>
        </div>
      </PopoverContent>
    </Popover>
  );
}

export function FilterWarning() {
  const hidden = useEditor(s => s.hiddenTypes);
  const devices = useEditor(s => s.doc!.devices);
  if (!hidden.length) return null;
  const count = devices.filter(d => hidden.includes(d.type)).length;
  if (!count) return null;
  return (
    <div role="status" data-testid="filter-warning"
      className="flex shrink-0 items-center justify-center gap-2 border-b border-line bg-surface px-2 py-1 text-small font-medium text-danger">
      <EyeOff className="size-4" /> {plural(count, 'device')} hidden
      <Button type="button" size="sm" variant="outline" onClick={() => ed.setHiddenTypes([])}
        data-testid="button-show-all-devices">Show all</Button>
    </div>
  );
}
