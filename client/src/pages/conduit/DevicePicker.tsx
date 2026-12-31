import { useState } from 'react';
import { Minus, Plus } from 'lucide-react';
import type { Device } from '@shared/conduit/devices';
import type { Run } from '@shared/conduit/engine';
import { cables } from '@shared/conduit/profiles';
import { EmptyState } from '@/components/ds/empty-state';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { ChoiceField } from '@/components/ui/choice-field';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';
import { SearchField } from '@/components/ui/search-field';

type Draft = { id: string; qty: string };
type Props = {
  devices: Device[];
  lines: Run['cables'];
  onAdd: (lines: Run['cables']) => void;
  onClose: () => void;
};

const names = new Map(cables.map(c => [c.id, c.name]));
const options = cables.map(c => <option key={c.id} value={c.id}>{c.name}</option>);
const unique = (values: string[]) => [...new Set(values.filter(Boolean))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
const validQty = (qty: string) => Number.isInteger(Number(qty)) && Number(qty) > 0 && Number(qty) <= 10000;

function defaults(device: Device): Draft[] {
  // Suggestions are per device. Editors always show the total for this run.
  const suggestions = device.suggestions.length ? device.suggestions : [{ id: '', qty: 1 }];
  return suggestions.map(c => ({ id: names.has(c.id) ? c.id : '', qty: String(c.qty * device.qty) }));
}

export function DevicePicker({ devices, lines, onAdd, onClose }: Props) {
  const [search, setSearch] = useState('');
  const [floor, setFloor] = useState('');
  const [room, setRoom] = useState('');
  const [selected, setSelected] = useState(new Set<string>());
  const [edits, setEdits] = useState(new Map<string, Draft[]>());
  const existing = new Set(lines.map(line => line.deviceId));
  const floors = unique(devices.map(d => d.floor));
  const onFloor = devices.filter(d => !floor || d.floor === floor);
  const rooms = unique(onFloor.map(d => d.room));
  const term = search.trim().toLowerCase();
  const visible = onFloor.filter(d => (!room || d.room === room) && [d.name, d.room, d.floor].some(s => s.toLowerCase().includes(term)));
  const available = visible.filter(d => !existing.has(d.id));
  const checked = available.filter(d => selected.has(d.id)).length;
  const drafts = (d: Device) => edits.get(d.id) ?? defaults(d);
  const chosen = devices.filter(d => selected.has(d.id) && !existing.has(d.id));
  const missing = chosen.find(d => drafts(d).some(c => !c.id || !validQty(c.qty)));
  const additions = chosen.flatMap(d => drafts(d).map(c => ({
    id: c.id, qty: Number(c.qty), deviceId: d.id, deviceName: d.name.slice(0, 255),
  })));
  const tooMany = additions.length + lines.length > 200;
  const total = additions.reduce((sum, c) => sum + c.qty, 0);

  function choose(items: Device[], value: boolean) {
    const next = new Set(selected);
    for (const d of items) {
      if (value) next.add(d.id);
      else next.delete(d.id);
    }
    setSelected(next);
  }

  function filterBy(device?: Device) {
    setSearch(device?.name ?? '');
    setFloor(device?.floor ?? '');
    setRoom(device?.room ?? '');
  }

  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent closeFirst inset="compact" className="flex flex-col gap-3" data-testid="conduit-devices">
        <DialogHeader>
          <DialogTitle>Project devices</DialogTitle>
          <DialogDescription>Set total cable counts for this run.</DialogDescription>
        </DialogHeader>
        {devices.length ? (
          <LayoutStack space="related" className="min-h-0 overflow-y-auto overscroll-contain">
            <SearchField data-testid="device-search" label="Search devices or rooms" value={search} onChange={e => setSearch(e.target.value)} />
            {(floors.length > 0 || rooms.length > 0) && (
              <LayoutRow wrap={false}>
                {floors.length > 0 && (
                  <ChoiceField data-testid="device-floor" density="compact" aria-label="Floor" value={floor} className="flex-1"
                    onChange={e => { setFloor(e.target.value); setRoom(''); }}>
                    <option value="">All floors</option>
                    {floors.map(f => <option key={f} value={f}>{f}</option>)}
                  </ChoiceField>
                )}
                {rooms.length > 0 && (
                  <ChoiceField data-testid="device-room" density="compact" aria-label="Room" value={room} className="flex-1"
                    onChange={e => setRoom(e.target.value)}>
                    <option value="">All rooms</option>
                    {rooms.map(r => <option key={r} value={r}>{r}</option>)}
                  </ChoiceField>
                )}
              </LayoutRow>
            )}
            {visible.length ? (
              <LayoutRow className="justify-between">
                <label className="flex items-center gap-2 text-control font-medium">
                  <Checkbox data-testid="device-select-all" disabled={!available.length}
                    checked={checked === 0 ? false : checked === available.length ? true : 'indeterminate'}
                    onCheckedChange={value => choose(available, value)} />
                  Select all ({available.length})
                </label>
                {(floor || room || search) && <Button type="button" variant="link" size="inline" onClick={() => filterBy()}>Clear filters</Button>}
              </LayoutRow>
            ) : <EmptyState title="No matching devices" icon={null} density="compact" onClearFilter={() => filterBy()} />}
            {visible.length > 0 && <div className="divide-y divide-line">
              {visible.map(d => {
                const added = existing.has(d.id);
                const editing = !added && selected.has(d.id);
                const rows = drafts(d);
                const save = (next: Draft[]) => setEdits(new Map(edits).set(d.id, next));
                const summary = rows.map(c => c.id ? `${c.qty} × ${names.get(c.id)}` : 'Choose cable').join(', ');
                const floorLabel = d.room.toLowerCase().startsWith(d.floor.toLowerCase()) ? '' : d.floor;
                return (
                  <LayoutStack key={d.id} data-testid="device-row" data-device-id={d.id} space="related" className="py-2">
                    <LayoutRow wrap={false}>
                      <label className="flex min-w-0 flex-1 items-center gap-2">
                        <Checkbox data-testid="device-check" aria-label={[d.name, d.room, floorLabel].filter(Boolean).join(', ')}
                          disabled={added} checked={added || editing} onCheckedChange={value => choose([d], value)} />
                        <span className="min-w-0">
                          <span className="block text-row font-semibold">{d.qty > 1 && `${d.qty} × `}{d.name}</span>
                          <span className="block text-small text-ink-muted">
                            {[floorLabel, d.room, added ? 'Already on this run' : editing ? d.reason : summary].filter(Boolean).join(' · ')}
                          </span>
                        </span>
                      </label>
                      {editing && (
                        <Button type="button" variant="secondary" size="sm" iconOnly="always" aria-label={`Add another cable for ${d.name}`}
                          onClick={() => save([...rows, { id: '', qty: '1' }])}><Plus /></Button>
                      )}
                    </LayoutRow>
                    {editing && rows.map((c, index) => {
                      const update = (patch: Partial<Draft>) => save(rows.map((item, i) => index === i ? { ...item, ...patch } : item));
                      return (
                        <LayoutRow key={index} wrap={false}>
                          <ChoiceField data-testid="device-cable" className="flex-1" density="compact" value={c.id}
                            aria-label={`Cable ${index + 1} for ${d.name}`} required onChange={e => update({ id: e.target.value })}>
                            <option value="" disabled>Choose cable</option>
                            {options}
                          </ChoiceField>
                          <Input data-testid="device-qty" type="number" density="compact" className={`tabular-nums ${c.qty.length >= 4 ? 'w-24' : 'w-20'}`}
                            aria-label={`Total count for cable ${index + 1} on ${d.name}`} inputMode="numeric" min={1} max={10000} step={1}
                            value={c.qty} required aria-invalid={!validQty(c.qty)} onChange={e => update({ qty: e.target.value })} />
                          {rows.length > 1 && (
                            <Button type="button" variant="ghost" size="sm" iconOnly="always" aria-label={`Remove cable ${index + 1} for ${d.name}`}
                              onClick={() => save(rows.filter((_, i) => index !== i))}><Minus /></Button>
                          )}
                        </LayoutRow>
                      );
                    })}
                  </LayoutStack>
                );
              })}
            </div>}
          </LayoutStack>
        ) : <EmptyState title="No project devices" density="compact" description="Add cables manually to this run." />}
        {tooMany ? (
          <p role="alert" className="text-small text-danger">Choose fewer cables. A run can have up to 200 cable rows.</p>
        ) : missing ? (
          <LayoutRow className="text-small">
            <span role="status">{drafts(missing).some(c => !c.id) ? 'Choose a cable.' : 'Enter a whole count of 1–10,000.'}</span>
            <Button type="button" size="inline" variant="link" onClick={() => filterBy(missing)}>Show device</Button>
          </LayoutRow>
        ) : null}
        <DialogFooter layout="compact">
          <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
          <Button type="button" data-testid="device-apply" disabled={!additions.length || !!missing || tooMany}
            onClick={() => { onAdd(additions); onClose(); }}>
            {additions.length && !missing ? `Add ${total} ${total === 1 ? 'cable' : 'cables'}` : 'Add cables'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
