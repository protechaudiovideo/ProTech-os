import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link2, Unlink } from 'lucide-react';
import { atLeast } from '@shared/modules';
import type { Device } from '@shared/layout/types';
import { equipmentWarning, type EquipmentLine, type EquipmentLinks } from '@shared/layout/equipment';
import { gangLabel } from '@shared/layout/plate';
import { roomOf } from '@shared/layout/geometry';
import { useAuth } from '@/hooks/use-auth';
import { get } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';
import { Input } from '@/components/ui/input';
import { SearchField } from '@/components/ui/search-field';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ed, useEditor } from './store';
import { API } from '../api';

type Props = { device: Device; readOnly: boolean };
export default function PlanEquipment(props: Props) {
  const { user } = useAuth();
  if (!user || !atLeast(user.access.projects ?? 'none', 'view') || (props.readOnly && !props.device.equipment?.length)) return null;
  return <EquipmentPicker key={props.device.id} {...props} userId={user.id} />;
}

function EquipmentPicker({ device, readOnly, userId }: Props & { userId: string }) {
  const planId = useEditor(s => s.planId);
  const doc = useEditor(s => s.doc)!;
  const saveState = useEditor(s => s.saveState);
  const room = roomOf(device, doc.rooms)?.name.toLowerCase();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [gangId, setGang] = useState<string>();
  const [accessory, setAccessory] = useState(false);
  const [selection, select] = useState<{ id: string; unit: string; revision: string }>();
  const links = device.equipment ?? [];
  const gangs = device.plate?.gangs ?? [];
  const primaryTaken = links.some(l => l.gangId === gangId && l.role === 'primary');
  const result = useQuery({
    queryKey: ['layout-equipment', userId, planId],
    queryFn: () => get<EquipmentLine[]>(API + '/equipment/plans/' + planId),
    enabled: open || links.length > 0, staleTime: 0, gcTime: 0, retry: false,
  });
  const lines = result.isError ? [] : result.data ?? [];
  const search = query.toLowerCase().trim().split(/\s+/);
  const matches = lines.filter(l => {
    const text = [l.project, l.name, l.location, l.system, l.brand, l.model].join(' ').toLowerCase();
    return l.quantity && search.every(word => text.includes(word));
  }).sort((a, b) => Number(b.location?.toLowerCase() === room) - Number(a.location?.toLowerCase() === room));
  const used = new Map<string, Set<number>>();
  for (const l of lines) used.set(l.itemId, new Set(l.reserved.filter(n => n <= l.quantity)));
  const quantities = new Map(lines.map(line => [line.itemId, line.quantity]));
  for (const d of doc.devices) for (const link of d.equipment ?? []) {
    if (link.unit <= (quantities.get(link.itemId) ?? 0)) used.get(link.itemId)?.add(link.unit);
  }
  const chosen = lines.find(l => l.itemId === selection?.id);
  const unit = Number(selection?.unit);
  const available = chosen && chosen.revision === selection?.revision && Number.isInteger(unit) && unit > 0 &&
    unit <= chosen.quantity && !used.get(chosen.itemId)?.has(unit);
  function update(next: EquipmentLinks) {
    ed.updateDevices([device.id], d => {
      if (next.length) d.equipment = next;
      else delete d.equipment;
    });
    setOpen(false);
  }
  const failure = <Button size="inline" variant="ghost" tone="brand" onClick={() => void result.refetch()}>Retry equipment lookup</Button>;
  return <LayoutStack space="tight" data-testid="plan-equipment">
    {saveState === 'error' && links.length > 0 && <Button size="inline" variant="ghost" tone="brand" onClick={() => void result.refetch()}>Check equipment again</Button>}
    {links.length > 0 && (result.isError ? failure : result.isPending ? <p className="text-small">Checking equipment…</p> :
      links.map((link, i) => {
        const line = lines.find(l => l.itemId === link.itemId);
        const warning = equipmentWarning(line, link);
        const slot = gangs.findIndex(g => g.id === link.gangId);
        const name = [slot >= 0 ? 'Gang ' + (slot + 1) : '', link.role === 'accessory' ? 'Accessory' : '',
          line?.location, line?.brand, line?.model || line?.name, 'Unit ' + link.unit].filter(Boolean).join(' · ');
        return <LayoutStack key={i} space="tight">
          <LayoutRow wrap={false} space="tight">
            {line ? <Button asChild surface="item">
              <a target="_blank" rel="noopener noreferrer" href={'/jobs/projects/' + encodeURIComponent(line.projectId) + '?planItem=' + encodeURIComponent(link.itemId)}
                title="Open in Projects"><span className="block text-small text-brand-ink [overflow-wrap:anywhere]">{name}</span></a>
            </Button> : <span className="text-small">{name}</span>}
            {!readOnly && <Button variant="ghost" size="sm" iconOnly="always" aria-label={'Unlink ' + name} onClick={() => update(links.filter((_, index) => i !== index))}><Unlink /></Button>}
          </LayoutRow>
          {warning && <p role="alert" className="text-small text-warn">{warning}</p>}
        </LayoutStack>;
      }))}
    {!readOnly && <Button variant="outline" size="sm" data-testid="link-project-equipment" disabled={links.length >= 100}
      onClick={() => { setQuery(''); setGang(undefined); setAccessory(false); select(undefined); setOpen(true); }}>
      <Link2 /> Link equipment
    </Button>}
    <Dialog open={open && !readOnly} onOpenChange={setOpen}>
      <DialogContent data-testid="equipment-picker">
        <DialogHeader>
          <DialogTitle>Link project equipment</DialogTitle>
          <DialogDescription>{device.label || 'Selected device'} · {links.length} linked</DialogDescription>
        </DialogHeader>
        <LayoutStack space="related">
          {gangs.length > 0 && <Select value={gangId ? 'gang-' + gangId : 'marker'} onValueChange={value => setGang(value === 'marker' ? undefined : value.slice(5))}>
            <SelectTrigger aria-label="Marker or gang"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="marker">Whole plate</SelectItem>
              {gangs.map((g, i) => <SelectItem key={g.id} value={'gang-' + g.id}>Gang {i + 1} · {gangLabel(g)}</SelectItem>)}
            </SelectContent>
          </Select>}
          <Select value={primaryTaken || accessory ? 'accessory' : 'primary'} onValueChange={v => setAccessory(v === 'accessory')}>
            <SelectTrigger aria-label="Equipment role"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="primary" disabled={primaryTaken}>Primary equipment</SelectItem>
              <SelectItem value="accessory">Accessory</SelectItem>
            </SelectContent>
          </Select>
          {result.isError ? failure : result.isPending ? <p>Loading equipment…</p> : !lines.length ? <p>No equipment on a materials list linked to this job.</p> :
            chosen && selection ? <>
              <p className="text-control [overflow-wrap:anywhere]">{[chosen.location, chosen.name, chosen.brand, chosen.model].filter(Boolean).join(' · ')}</p>
              <label className="text-small">Unit number (1–{chosen.quantity})
                <Input type="number" min={1} max={chosen.quantity} value={selection.unit} onChange={e => select({ ...selection, unit: e.target.value })} />
              </label>
              {!available && <p className="text-small text-warn">Choose an available unit from the current list.</p>}
              <LayoutRow className="justify-end">
                <Button variant="ghost" onClick={() => select(undefined)}>Back</Button>
                <Button disabled={!available || result.isFetching} onClick={() => update([...links, {
                  itemId: chosen.itemId, unit, revision: chosen.revision, role: primaryTaken || accessory ? 'accessory' : 'primary',
                  ...(gangId ? { gangId } : {}),
                }])}>Link unit</Button>
              </LayoutRow>
            </> : <>
              <SearchField label="Search by room, system, brand or model" value={query} onChange={e => setQuery(e.target.value)} />
              <div className="min-w-0 overflow-y-auto">
                {!matches.length && <p className="text-small">No matching units.</p>}
                {matches.map(line => {
                  const taken = used.get(line.itemId)!;
                  let first = 1;
                  while (taken.has(first)) first++;
                  return <Button key={line.itemId} surface="choice-row" disabled={first > line.quantity} onClick={() =>
                    select({ id: line.itemId, unit: String(first), revision: line.revision })}>
                    <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                      <span className="block text-control">{[line.location, line.name].filter(Boolean).join(' · ')}</span>
                      <span className="block text-small text-ink-muted">{[line.brand, line.model, line.system, line.project].filter(Boolean).join(' · ')}</span>
                    </span>
                    <span className="text-small">{Math.max(0, line.quantity - taken.size)} of {line.quantity} left</span>
                  </Button>;
                })}
              </div>
            </>}
        </LayoutStack>
      </DialogContent>
    </Dialog>
  </LayoutStack>;
}
