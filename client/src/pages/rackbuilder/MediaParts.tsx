import { useState } from 'react';
import { Cable, ChevronRight, Copy, Lock, Pin, Plus, RotateCw, Star, Trash2 } from 'lucide-react';
import { MEDIA_BOX_FACES, MEDIA_BOX_KINDS, MEDIA_BOX_SIGNALS, type MediaBoxDoc, type MediaBoxItem, type MediaBoxPart, type MediaBoxPort } from '@shared/media-box';
import { ChoiceField } from '@/components/ui/choice-field';
import { fieldLabelClass } from '@/components/ui/kit-styles';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { SearchField } from '@/components/ui/search-field';
import { Segmented } from '@/components/ds';
import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';
import { DisclosureSummary } from '@/components/ui/disclosure';
import { Checkbox } from '@/components/ui/checkbox';
import { groupedRows } from '@/components/ui/collection-styles';
import { LoadError } from '@/components/load-error';
import { newId } from './api';
import { dimensions, newItem, titleCase, type useMediaLibrary } from './mediaBoxData';
import { EnumField, NotesField, NumberField, MediaText } from './MediaFields';

interface AddProps {
  doc: MediaBoxDoc;
  library: ReturnType<typeof useMediaLibrary>;
  onClose: () => void;
  onAdd: (items: MediaBoxItem[]) => void;
}

const favoriteKey = 'rack-media-favorites';
function readFavorites(): string[] {
  try {
    const value = JSON.parse(localStorage.getItem(favoriteKey) ?? '[]');
    return Array.isArray(value) ? value : [];
  } catch { return []; }
}

function available(part: MediaBoxPart, doc: MediaBoxDoc, reserved?: number[], exceptId?: string) {
  if (!part.projectItemId) return [1];
  const taken = new Set(doc.items.filter(i => i.id !== exceptId && (i.sourceKey ?? i.projectItemId) === part.projectItemId).map(i => i.unit ?? 1));
  reserved?.forEach(n => taken.add(n));
  return Array.from({ length: Math.min(1000, Math.floor(part.quantity ?? 1)) }, (_, i) => i + 1).filter(n => !taken.has(n));
}

export function MediaAdd({ doc, library, onClose, onAdd }: AddProps) {
  const [query, setQuery] = useState('');
  const [favorites, setFavorites] = useState(readFavorites);
  const [tab, setTab] = useState<'project' | 'catalog' | 'custom'>(library.parts.some(p => p.projectItemId) ? 'project' : 'catalog');
  const [custom, setCustom] = useState<MediaBoxPart>({ id: 'custom', name: '', kind: 'device' });
  const [bulk, setBulk] = useState<MediaBoxItem[]>();
  const project = tab === 'project';
  const shown = library.parts.filter(p => !!p.projectItemId === project
    && [p.name, p.model, p.manufacturer, p.location, p.kind].join(' ').toLowerCase().includes(query.trim().toLowerCase()))
    .sort((a, b) => +favorites.includes(b.id) - +favorites.includes(a.id) || +!!a.catalogId - +!!b.catalogId);
  function favorite(id: string) {
    const next = favorites.includes(id) ? favorites.filter(f => f !== id) : [...favorites, id];
    setFavorites(next);
    try { localStorage.setItem(favoriteKey, JSON.stringify(next)); } catch { /* Keep session choices. */ }
  }
  const choices = (p: MediaBoxPart) => available(p, doc, library.data?.equipment.find(e => e.projectItemId === p.projectItemId)?.reserved);
  const selected = project ? shown.flatMap(p => choices(p).map(unit => ({ p, unit }))) : [];
  return <Dialog open onOpenChange={o => { if (!o) onClose(); }}>
    <DialogContent className="max-w-lg">
      <DialogHeader>
        <DialogTitle>Add equipment</DialogTitle>
        <DialogDescription>Choose a project unit, a catalog part or a custom item.</DialogDescription>
      </DialogHeader>
      {bulk ? <>
        <p className="text-small">Add all {bulk.length} units listed below? Existing positions stay in place.</p>
        <div className="max-h-[45dvh] overflow-y-auto overscroll-contain">
          {bulk.map(item => <p className="text-small" key={item.id}>{[item.location, item.name, 'Unit ' + item.unit].filter(Boolean).join(' · ')}</p>)}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => setBulk(undefined)}>Back</Button>
          <Button onClick={() => onAdd(bulk)}>Add {bulk.length} items</Button>
        </DialogFooter>
      </> : <>
      <Segmented aria-label="Equipment source" options={[{ value: 'project', label: 'From job' }, { value: 'catalog', label: 'Catalog' }, { value: 'custom', label: 'Custom' }]} value={tab} onChange={setTab} />
      {tab === 'custom' ? <>
        <MediaText label="Item name" max={200} value={custom.name} onChange={name => setCustom({ ...custom, name })} placeholder="HDMI receiver" />
        <EnumField label="Type" choices={MEDIA_BOX_KINDS} value={custom.kind} onChange={kind => setCustom({ ...custom, kind })} />
        <MeasurementFields spec={custom} update={patch => setCustom({ ...custom, ...patch })} />
        <DialogFooter><Button disabled={!custom.name.trim()} onClick={() => onAdd([newItem(custom)])} data-testid="media-add-custom"><Plus /> Add item</Button></DialogFooter>
      </> : <>
        <SearchField label="Find a device, room or model" value={query} onChange={e => setQuery(e.target.value)} />
        {library.error && <LoadError label="equipment" error={library.error} retry={library.refetch} />}
        <div className="max-h-[45dvh] overflow-y-auto overscroll-contain">
          {shown.length ? <div className={groupedRows}>{shown.map(part => {
            const units = choices(part);
            const chosen = favorites.includes(part.id);
            return <LayoutRow key={part.id} space="tight" wrap={false} className="px-2">
              {!project && <Button iconOnly="always" size="sm" variant="ghost" aria-label={'Favorite ' + part.name} aria-pressed={chosen} onClick={() => favorite(part.id)}>
                <Star className={chosen ? 'fill-current text-warn' : 'text-ink-muted'} />
              </Button>}
              <Button surface="picker-row" className="min-w-0 flex-1" disabled={!units.length}
                onClick={() => onAdd([newItem(part, part.projectItemId, project ? units[0] : undefined)])} data-testid={'media-part-' + part.id}>
                <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                  <span className="block font-semibold">{part.name}</span>
                  <span className="block text-label font-normal text-ink-muted">
                    {[!part.catalogId && !project && 'Template', part.location, part.model, dimensions(part), project && (units.length ? units.length + ' left' : 'Placed')].filter(Boolean).join(' · ')}
                  </span>
                </span>
                {!!units.length && <Plus aria-hidden className="size-4 shrink-0 text-brand" />}
              </Button>
            </LayoutRow>;
          })}</div> : <p className="py-4 text-center text-small text-ink-muted">{library.isLoading ? 'Loading equipment…' : 'No matching equipment.'}</p>}
        </div>
        {project && selected.length > 1 && <DialogFooter>
          <Button variant="outline" disabled={selected.length + doc.items.length > 100}
            onClick={() => setBulk(selected.map(({ p, unit }) => newItem(p, p.projectItemId, unit)))}>
            Add {query.trim() ? 'matches' : 'all'} ({selected.length})
          </Button>
        </DialogFooter>}
      </>}
      </>}
    </DialogContent>
  </Dialog>;
}

type Size = Pick<MediaBoxItem, 'width' | 'height' | 'depth'>;
export function MeasurementFields({ spec, update }: { spec: Size; update: (patch: Size) => void }) {
  return <div className="grid grid-cols-3 gap-2">
    {(['width', 'height', 'depth'] as const).map(key =>
      <NumberField key={key} label={titleCase(key) + ' (in)'} value={spec[key]} onChange={value => update({ [key]: value })} />)}
  </div>;
}

type PortsProps = {
  doc: MediaBoxDoc; item: MediaBoxItem; update: (p: Partial<MediaBoxItem>) => void; readOnly: boolean;
  connect: (port: MediaBoxPort) => void;
};

export function MediaPorts({ doc, item, update, readOnly, connect }: PortsProps) {
  const ports = item.ports ?? [];
  const [editing, setEditing] = useState<string>();
  return <LayoutStack space="related">
    <LayoutRow>
      <h3 className="flex-1 text-control font-semibold">Ports ({ports.length})</h3>
      {!readOnly && <Button size="sm" variant="outline" disabled={ports.length >= 100} onClick={() => {
        const port: MediaBoxPort = { id: newId(), label: 'Port ' + (ports.length + 1), signal: 'hdmi', direction: 'both' };
        update({ ports: [...ports, port] });
        setEditing(port.id);
      }}><Plus /> Port</Button>}
    </LayoutRow>
    {ports.map(port => {
      const wired = doc.connections.find(c => [c.from, c.to].some(e => e.itemId === item.id && e.portId === port.id));
      const edit = (p: Partial<MediaBoxPort>) => update({ ports: ports.map(v => v.id === port.id ? { ...port, ...p } : v) });
      return <details key={port.id} open={editing === port.id} className="border-t border-line" onToggle={e => {
        if (e.currentTarget.open) setEditing(port.id);
        else setEditing(id => id === port.id ? undefined : id);
      }}>
        <DisclosureSummary>{port.label} · {titleCase(port.signal)} {port.direction} {wired && '· Connected'}</DisclosureSummary>
        <LayoutStack space="related" className="pb-2">
          <fieldset disabled={readOnly} className="grid min-w-0 grid-cols-2 gap-2">
            <MediaText label="Port name" value={port.label} max={160} onChange={label => edit({ label })} />
            <EnumField label="Signal" choices={MEDIA_BOX_SIGNALS} disabled={!!wired} value={port.signal} onChange={signal => edit({ signal })} />
            <EnumField label="Direction" choices={['in', 'out', 'both'] as const} value={port.direction ?? 'both'} onChange={direction => edit({ direction })} />
            <EnumField label="Face" choices={MEDIA_BOX_FACES} value={port.face} empty="Choose face" onChange={face => edit({ face: face || undefined })} />
            <NumberField label="Plug (in)" value={port.plugDepth} onChange={plugDepth => edit({ plugDepth })} />
            <NumberField label="Bend radius (in)" value={port.bendRadius} onChange={bendRadius => edit({ bendRadius })} />
            <NumberField label="Voltage (V)" value={port.voltage} onChange={voltage => edit({ voltage })} />
            <label className="flex items-center gap-2 text-small"><Checkbox checked={!!port.required} onCheckedChange={required => edit({ required })} /> Required</label>
            <div className="col-span-2 grid grid-cols-3 gap-2">
              {(['x','y','z'] as const).map(k => <NumberField key={k} label={k.toUpperCase() + ' (in)'} value={port[k]} onChange={v => edit({ [k]: v })} />)}
            </div>
          </fieldset>
          <p className="text-label text-ink-muted">Offsets start at the unrotated item’s upper left rear. Leave blank to center on the face.</p>
          <LayoutRow>
            {(wired || !readOnly) && <Button variant="outline" size="sm" onClick={() => connect(port)}><Cable /> {wired ? 'View cable' : 'Connect'}</Button>}
            {!readOnly && !wired && <Button variant="ghost" size="sm" tone="quiet-delete" onClick={() => update({ ports: ports.filter(v => v.id !== port.id) })}>Remove port</Button>}
          </LayoutRow>
        </LayoutStack>
      </details>;
    })}
  </LayoutStack>;
}

export function MediaItemEditor({ item, doc, readOnly, change, select, connect, library }: Omit<PortsProps, 'update'> & {
  library: AddProps['library']; change: (doc: MediaBoxDoc) => void; select: (id: string | null) => void;
}) {
  const update = (patch: Partial<MediaBoxItem>) => change({ ...doc, items: doc.items.map(i => i.id === item.id ? { ...item, ...patch } : i) });
  const links = doc.connections.filter(c => c.from.itemId !== item.id && c.to.itemId !== item.id);
  const [confirm, setConfirm] = useState(false);
  const number = doc.items.indexOf(item) + 1;
  const assigned = item.projectItemId ?? item.sourceKey;
  const projects = library.parts.filter(p => p.projectItemId);
  const line = projects.find(p => p.projectItemId === assigned);
  const units = (p: MediaBoxPart) => available(p, doc, library.data?.equipment.find(e => e.projectItemId === p.projectItemId)?.reserved, item.id);
  const active = item.unit ?? 1;
  const choices = line ? units(line) : [];
  const stale = !!line && !choices.includes(active);
  return <LayoutStack>
    <LayoutRow><Button size="sm" variant="ghost" tone="brand" inset="flush" onClick={() => select(null)}><ChevronRight className="rotate-180" /> Equipment</Button>
      <span className="text-small text-ink-muted">Item {number} · {titleCase(item.kind)}{item.unit ? ' · Unit ' + item.unit : ''}</span>
    </LayoutRow>
    {!readOnly && <LayoutRow>
      <Button size="sm" variant="outline" disabled={item.locked} onClick={() => update({ rotation: ((item.rotation + 90) % 360) as MediaBoxItem['rotation'] })}>
        <RotateCw /> {item.rotation}°
      </Button>
      <Button size="sm" variant="outline" onClick={() => update({ locked: !item.locked })}>{item.locked ? <Lock /> : <Pin />} {item.locked ? 'Unpin' : 'Pin'}</Button>
      <Button size="sm" iconOnly="always" variant="outline" aria-label="Duplicate item" disabled={doc.items.length >= 100} onClick={() => {
        const copy = { ...structuredClone(item), id: newId(), sourceKey: undefined, projectItemId: undefined, unit: undefined,
          quantity: undefined, location: undefined, locked: false, x: item.x + 0.5, y: item.y + 0.5 };
        change({ ...doc, items: [...doc.items, copy] });
        select(copy.id);
      }}><Copy /></Button>
      <Button iconOnly="always" size="sm" variant="ghost" tone="quiet-delete" aria-label="Remove item" onClick={() => setConfirm(true)}><Trash2 /></Button>
    </LayoutRow>}
    {confirm && <LayoutStack space="tight">
      <p className="text-small">Remove {item.name} and its {doc.connections.length - links.length} connections?</p>
      <LayoutRow><Button size="sm" variant="outline" onClick={() => setConfirm(false)}>Cancel</Button>
        <Button size="sm" variant="destructive" onClick={() => {
          change({ ...doc, items: doc.items.filter(i => i.id !== item.id), connections: links });
          select(null);
        }}>Remove</Button></LayoutRow>
    </LayoutStack>}
    <fieldset disabled={readOnly} className="min-w-0">
      <LayoutStack space="related">
        <MediaText label="Item name" max={200} value={item.name} onChange={name => update({ name })} />
        <MeasurementFields spec={item} update={update} />
        <div className="grid grid-cols-3 gap-2">
          {(['x', 'y', 'z'] as const).map((key, i) => <NumberField key={key} label={['Left (in)', 'Top (in)', 'Back (in)'][i]!}
            value={item[key]} low={-1000} disabled={item.locked} onChange={value => update({ [key]: value ?? 0 })} />)}
        </div>
        {(assigned || (!!projects.length && !readOnly)) && <details open={!readOnly && stale || undefined}>
          <DisclosureSummary>{assigned ? 'Job · ' + [item.location, line?.name ?? item.name, 'Unit ' + active].filter(Boolean).join(' · ') : 'Link project equipment'}</DisclosureSummary>
          <LayoutStack space="related">
            {!readOnly && stale && <p role="alert" className="text-small text-warn">This unit is unavailable. Choose another unit before locking.</p>}
            <label className={fieldLabelClass}>Project equipment
              <ChoiceField value={assigned ?? ''} onChange={event => {
                const p = projects.find(row => row.projectItemId === event.target.value);
                update({ sourceKey: p?.projectItemId, projectItemId: p?.projectItemId, unit: p ? units(p)[0] : undefined,
                  quantity: p?.quantity, location: p?.location, catalogId: p ? p.catalogId : item.catalogId, partId: p ? p.catalogId : item.partId });
              }}>
                <option value="">Unassigned</option>
                {assigned && !line && <option disabled value={assigned}>Saved assignment</option>}
                {projects.map(p => <option key={p.id} value={p.id} disabled={!units(p).length}>
                  {[p.location, p.name, p.model].filter(Boolean).join(' · ')}
                </option>)}
              </ChoiceField>
            </label>
            {line && <label className={fieldLabelClass}>Project unit
              <ChoiceField value={active} onChange={e => update({ unit: Number(e.target.value) })}>
                {stale && <option disabled value={active}>Unit {active}</option>}
                {choices.map(n => <option key={n} value={n}>Unit {n}</option>)}
              </ChoiceField>
            </label>}
            {!readOnly && <p className="text-label text-ink-muted">Linking preserves the measured item and its ports. Confirm the installed model matches.</p>}
          </LayoutStack>
        </details>}
        <details>
          <DisclosureSummary>Mount, fasteners and service space</DisclosureSummary>
          <LayoutStack space="related">
            <MediaText label="Mounting" value={item.mounting} onChange={mounting => update({ mounting })} />
            <MediaText label="Fasteners" value={item.fastening} onChange={fastening => update({ fastening })} />
            <p className="text-small text-ink-muted">Allow service and ventilation clearance around each original face, in inches.</p>
            <div className="grid grid-cols-3 gap-2">
              {MEDIA_BOX_FACES.map(face => <NumberField key={face} label={titleCase(face)} value={item.clearance?.[face]}
                onChange={value => {
                  const clearance = { ...item.clearance };
                  if (value === undefined) delete clearance[face];
                  else clearance[face] = value;
                  update({ clearance: Object.keys(clearance).length ? clearance : undefined });
                }} />)}
            </div>
          </LayoutStack>
        </details>
        <details>
          <DisclosureSummary>Model, load and notes</DisclosureSummary>
          <LayoutStack space="related">
            <div className="grid grid-cols-2 gap-2">
              <MediaText label="Brand" value={item.manufacturer} onChange={manufacturer => update({ manufacturer })} />
              <MediaText label="Model" value={item.model} onChange={model => update({ model })} />
              <NumberField label="Watts" max={1e6} value={item.watts} onChange={watts => update({ watts })} />
              <NumberField label="Heat (BTU/h)" max={1e7} value={item.btu} onChange={btu => update({ btu })} />
              <NumberField label="Weight (lb)" max={1e5} value={item.weightLb} onChange={weightLb => update({ weightLb })} />
              <NumberField label="Outlets" integer max={500} value={item.outlets} onChange={outlets => update({ outlets })} />
            </div>
            <MediaText label="Measurement source" max={2048} value={item.source} onChange={source => update({ source })} />
            <NotesField label="Installation notes" value={item.notes} onChange={notes => update({ notes })} />
          </LayoutStack>
        </details>
      </LayoutStack>
    </fieldset>
    <MediaPorts doc={doc} item={item} update={update} readOnly={readOnly} connect={connect} />
  </LayoutStack>;
}
