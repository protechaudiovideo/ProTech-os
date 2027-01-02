import { useState } from 'react';
import { Cable, CheckCircle2, ChevronLeft, Plus, Trash2 } from 'lucide-react';
import { portPoint, type MediaBoxConnection, type MediaBoxDoc, type MediaBoxPoint, type MediaBoxPort } from '@shared/media-box';
import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { ChoiceField } from '@/components/ui/choice-field';
import { fieldLabelClass } from '@/components/ui/kit-styles';
import { groupedRows } from '@/components/ui/collection-styles';
import { SearchField } from '@/components/ui/search-field';
import { newId } from './api';
import { NotesField, NumberField, MediaText } from './MediaFields';
import { portName, titleCase } from './mediaBoxData';

type End = MediaBoxConnection['from'];
const same = (a?: End, b?: End) => !!a && !!b && a.itemId === b.itemId && a.portId === b.portId;
export function wireAt(doc: MediaBoxDoc, end: End) {
  return doc.connections.find(c => same(c.from, end) || same(c.to, end));
}
function choices(doc: MediaBoxDoc) {
  return doc.items.flatMap((item, i) => (item.ports ?? []).flatMap(port => {
    const end = { itemId: item.id, portId: port.id };
    if (wireAt(doc, end)) return [];
    return [{ end, port, name: (i + 1) + '. ' + item.name + ' · ' + port.label + ' · ' + titleCase(port.signal) }];
  }));
}
type Option = ReturnType<typeof choices>[number];

function PortChoice({ label, value, options, onSelect }: { label: string; value?: End; options: Option[]; onSelect: (value?: End) => void }) {
  return <label className={fieldLabelClass}>{label}
    <ChoiceField value={options.findIndex(o => same(o.end, value))} onChange={e => onSelect(options[Number(e.target.value)]?.end)}>
      <option value={-1}>Select a port</option>
      {options.map((opt,i) => <option value={i} key={i}>{opt.name}</option>)}
    </ChoiceField>
  </label>;
}

type WiringProps = {
  doc: MediaBoxDoc; change: (doc: MediaBoxDoc) => void; readOnly: boolean; selectedId: string | null;
  selectWire: (id: string | null) => void; select: (id: string | null) => void; endpoint?: End;
};

export function MediaWiring({ doc, change, readOnly, selectedId, selectWire, select, endpoint }: WiringProps) {
  const [from, setFrom] = useState<End>();
  const [to, setTo] = useState<End>();
  const [search, setSearch] = useState('');
  const free = choices(doc);
  const target = free.find(opt => same(opt.end, endpoint));
  const start = target?.port.direction === 'in' ? undefined : target;
  const fixedInput = target?.port.direction === 'in' ? target : undefined;
  const outputs = free.filter(o => o.port.direction !== 'in' && (!fixedInput ||
    (o.port.signal === fixedInput.port.signal && o.end.itemId !== fixedInput.end.itemId)));
  const source = outputs.find(opt => same(opt.end, from)) ?? start;
  const inputs = free.filter(o => o.port.direction !== 'out' && source && o.port.signal === source.port.signal && o.end.itemId !== source.end.itemId);
  const sink = inputs.find(o => same(o.end, to ?? fixedInput?.end));
  const wire = doc.connections.find(c => c.id === selectedId);
  const ports = (itemId: string): MediaBoxPort[] => doc.items.find(i => i.id === itemId)?.ports ?? [];
  function point(end: End) {
    const item = doc.items.find(i => i.id === end.itemId)!;
    return portPoint(item, ports(item.id).find(p => p.id === end.portId)!);
  }
  if (wire) {
    const edit = (patch: Partial<MediaBoxConnection>) => change({
      ...doc, connections: doc.connections.map(c => c.id === wire.id ? { ...wire, ...patch, ...(('plugDepth' in patch || 'bendRadius' in patch || 'voltage' in patch) && { tested: false }) } : c),
    });
    const points = wire.points ?? [];
    const finish = point(wire.to);
    const last = points.at(-1) ?? point(wire.from);
    const addPoint = () => {
      const mid = (key: keyof MediaBoxPoint) => Math.round((last[key] + finish[key]) * 50) / 100;
      edit({ points: [...points, { x: mid('x'), y: mid('y'), z: mid('z') }], tested: false });
    };
    return <LayoutStack>
      <LayoutRow><Button variant="ghost" inset="flush" size="sm" tone="brand" onClick={() => selectWire(null)}><ChevronLeft /> Wiring</Button>
        <span className="text-control font-semibold">{titleCase(wire.signal)}</span>
      </LayoutRow>
      <div className={groupedRows}>
        {([wire.from, wire.to]).map((end, i) => <Button key={i} surface="detail-row" onClick={() => select(end.itemId)}>
          <span className="text-small text-ink-muted">{i ? 'To' : 'From'}</span>
          <span className="min-w-0 flex-1 text-control">{portName(doc, end)}</span>
        </Button>)}
      </div>
      <fieldset disabled={readOnly} className="min-w-0">
        <LayoutStack space="related">
          <MediaText label="Cable label" value={wire.label} onChange={label => edit({ label })} />
          <div className="grid grid-cols-2 gap-2">
            <NumberField label="Plug depth (in)" value={wire.plugDepth} onChange={plugDepth => edit({ plugDepth })} />
            <NumberField label="Bend radius (in)" value={wire.bendRadius} onChange={bendRadius => edit({ bendRadius })} />
            <NumberField label="Voltage (V)" value={wire.voltage} onChange={voltage => edit({ voltage })} />
            <label className="flex items-center gap-2 text-small"><Checkbox checked={!!wire.tested} onCheckedChange={tested => edit({ tested })} /> Tested</label>
          </div>
          <p className="text-label text-ink-muted">Specific dimensions on the ports take priority over cable defaults.</p>
          <LayoutRow>
            <strong className="min-w-0 flex-1 text-control">Cable path</strong>
            {!readOnly && <Button size="sm" variant="outline" disabled={points.length >= 64} onClick={addPoint}><Plus /> Bend</Button>}
          </LayoutRow>
          {!points.length && <p className="text-small text-ink-muted">Direct connection. Add bends to route around equipment.</p>}
          {points.map((p, index) =>
            <LayoutRow key={index} wrap={false} className="items-end">
              {(['x','y','z'] as const).map(k => <NumberField key={k} label={k.toUpperCase() + ' (in)'} value={p[k]}
                onChange={v => edit({ tested: false, points: points.map((a, i) => index === i ? { ...a, [k]: v ?? 0 } : a) })} />)}
              {!readOnly && <Button size="sm" iconOnly="always" variant="ghost" tone="quiet-delete" aria-label="Remove bend"
                onClick={() => edit({ tested: false, points: points.filter((_, i) => index !== i) })}><Trash2 /></Button>}
            </LayoutRow>)}
          <NotesField max={2000} label="Test and installation notes" value={wire.notes} onChange={notes => edit({ notes })} />
        </LayoutStack>
      </fieldset>
      {!readOnly && <Button variant="ghost" size="sm" tone="quiet-delete" onClick={() => {
        change({ ...doc, connections: doc.connections.filter(c => c.id !== wire.id) });
        selectWire(null);
      }}>Disconnect</Button>}
    </LayoutStack>;
  }
  const rows = doc.connections.filter(c => [c.label, c.signal, c.notes, portName(doc, c.from), portName(doc, c.to)]
    .join(' ').toLowerCase().includes(search.trim().toLowerCase()));
  return <LayoutStack>
    {!readOnly && <>
      <PortChoice label="From" value={source?.end} options={outputs} onSelect={v => { setFrom(v); setTo(undefined); }} />
      <PortChoice label="To" value={sink?.end} options={inputs} onSelect={setTo} />
      {(!outputs.length || (source && !inputs.length)) && <p className="text-small text-ink-muted">
        Add matching ports on two items in Equipment. Choose an output and an input with the same signal.
      </p>}
      <Button size="sm" disabled={!source || !sink || doc.connections.length >= 300} onClick={() => {
        if (!source || !sink) return;
        const cable = { id: newId(), signal: source.port.signal, from: source.end, to: sink.end };
        change({ ...doc, connections: [...doc.connections, cable] });
        selectWire(cable.id);
        setFrom(undefined);
        setTo(undefined);
      }}><Cable /> Connect</Button>
    </>}
    {!!doc.connections.length && <SearchField label="Find connections" value={search} onChange={e => setSearch(e.target.value)} />}
    {rows.length ? <div className={groupedRows}>{rows.map(c =>
      <Button key={c.id} surface="detail-row" onClick={() => selectWire(c.id)}>
        <span className="min-w-0 flex-1">
          <strong className="block text-control">{c.label || titleCase(c.signal)}</strong>
          <span className="block text-label text-ink-muted">{portName(doc, c.from)} → {portName(doc, c.to)}</span>
        </span>
        {c.tested && <CheckCircle2 aria-label="Tested" className="size-4 text-ok" />}
      </Button>)}</div> : <p className="text-small text-ink-muted">{search ? 'No matching cables.' : 'No cables yet.'}</p>}
  </LayoutStack>;
}
