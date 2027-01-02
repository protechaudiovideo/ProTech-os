import { SearchSurface } from '@/components/ui/design-surface';
// The editor's right panel (ported from the standalone RightPanel): what is selected (devices, a room, a cable run,
// the legend) or the plan's details, and the device palette (LAY-11 to LAY-20, LAY-31, LAY-33, LAY-35, LAY-15).
import { useMemo, useState, type ReactNode } from 'react';
import { ChevronDown, ChevronRight, Copy, RotateCcw, RotateCw, Ruler, Search, Sparkles, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useToast } from '@/hooks/use-toast';
import { patch } from '@/lib/api';
import { cn } from '@/lib/utils';
import { CATEGORIES, DEVICES, DEVICE_MAP, baseIconPt } from '@shared/layout/devices';
import { cableFeet, formatFeet, roomOf } from '@shared/layout/geometry';
import { wireLabelSchema } from '@shared/layout/doc';
import { isAccessPoint, wireLabels } from '@shared/layout/wireLabels';
import type { Device } from '@shared/layout/types';
import { IconPreview } from '../Prims';
import { API, plural } from '../api';
import { ed, getState, useEditor } from './store';
import { defaultPlate } from '@shared/layout/plate';
import { ConfirmDialog } from './dialogs';
import { PlateDesigner, QuickDevices, FavoriteDevice } from './PlateDesigner';
import PlanEquipment from './PlanEquipment';
import PlanPhotos from './PlanPhotos';
import PlanMediaBox from './PlanMediaBox';
import { sectionTitle } from './FloorsPanel';

const CABLE_COLORS = [
  ['#0ea5e9', 'Sky blue'], ['#f97316', 'Orange'], ['#22c55e', 'Green'],
  ['#a855f7', 'Purple'], ['#ef4444', 'Red'], ['#64748b', 'Slate'],
] as const;
const field = 'mb-3';
const fieldLabel = 'mb-1 block text-small text-ink-muted';

export default function InspectorPanel({ className, palette = true, onGenerate }: { onGenerate?: () => void; className?: string; palette?: boolean }) {
  return (
    <div className={cn('flex flex-col', className)} data-testid="inspector-panel">
      <Inspector />
      {palette && <Palette onGenerate={onGenerate} />}
    </div>
  );
}

function Section({ title, children, testId }: { title: ReactNode; children: ReactNode; testId?: string }) {
  return (
    <section className="border-b border-line px-3 pb-3 pt-3" data-testid={testId}>
      <h3 className={cn(sectionTitle, 'mb-2')}>{title}</h3>
      {children}
    </section>
  );
}

export function Inspector() {
  const doc = useEditor((s) => s.doc)!;
  const sel = useEditor((s) => s.sel);
  const hiddenTypes = useEditor(s => s.hiddenTypes);
  const floorId = useEditor((s) => s.floorId);
  const readOnly = useEditor((s) => s.readOnly);
  const devices = doc.devices.filter((d) => sel.devices.includes(d.id));
  const floor = doc.floors.find((f) => f.id === floorId);

  if (devices.length) return <DeviceInspector devices={devices} />;

  if (sel.room) {
    const r = doc.rooms.find((x) => x.id === sel.room);
    if (!r) return null;
    const inRoom = doc.devices.filter((d) => !hiddenTypes.includes(d.type) && roomOf(d, doc.rooms)?.id === r.id);
    return (
      <Section title="Room" testId="inspector-room">
        {readOnly ? <p className="mb-2 text-heading">{r.name}</p> : (
          <Input className="mb-2" value={r.name} aria-label="Room name" onChange={(e) => ed.mutate((p) => { const x = p.rooms.find((y) => y.id === r.id); if (x) x.name = e.target.value; })} />
        )}
        <p className="mb-2 text-small text-ink-muted">
          {r.points.length < 3 ? 'This room needs an outline before devices can be grouped.'
            : plural(inRoom.length, hiddenTypes.length ? 'visible device' : 'device') + (readOnly ? '' : ' · drag the square handles on the plan to change the outline.')}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" disabled={!inRoom.length} onClick={() => ed.setSel({ devices: inRoom.map((d) => d.id) })}>Select devices</Button>
          {!readOnly && <Button size="sm" variant="destructive" onClick={() => ed.deleteSelection()} data-testid="button-delete-room"><Trash2 /> Delete room</Button>}
        </div>
      </Section>
    );
  }

  if (sel.cable) {
    const c = doc.cables.find((x) => x.id === sel.cable);
    if (!c) return null;
    const ft = cableFeet(c.points, doc.floors.find((f) => f.id === c.floorId));
    return (
      <Section title="Cable run" testId="inspector-cable">
        <p className="mb-2 text-small text-ink-muted" data-testid="text-cable-length">
          {ft !== null ? `Length ${formatFeet(ft)} (as drawn)` : 'Set the floor’s scale to see the length.'}
        </p>
        {readOnly ? (c.label && <p className="text-body">{c.label}</p>) : (
          <>
            <div className={field}>
              <Label className={fieldLabel} htmlFor="cable-label">Label</Label>
              <Input id="cable-label" placeholder="e.g. Cat6 to rack" value={c.label || ''} data-testid="input-cable-label"
                onChange={(e) => ed.mutate((p) => { const x = p.cables.find((y) => y.id === c.id); if (x) x.label = e.target.value; })} />
            </div>
            <RadioGroup className="mb-3 flex flex-wrap gap-2" aria-label="Cable colour" value={c.color}
              onValueChange={(color) => ed.change((p) => { const x = p.cables.find((y) => y.id === c.id); if (x) x.color = color; })}>
              {CABLE_COLORS.map(([color, name]) => (
                <RadioGroupItem key={color} value={color} aria-label={name} title={name} style={{ background: color }}
                  className="size-7 border-0 text-white ring-offset-2 ring-offset-surface data-[state=checked]:ring-2 data-[state=checked]:ring-ink focus-visible:ring-ink" />
              ))}
            </RadioGroup>
            <Button size="sm" variant="destructive" onClick={() => ed.deleteSelection()} data-testid="button-delete-cable"><Trash2 /> Delete cable</Button>
          </>
        )}
      </Section>
    );
  }

  if (sel.legend && floor && !readOnly) {
    return (
      <Section title="Legend and title block" testId="inspector-legend">
        <Label className={fieldLabel}>Size</Label>
        <Input type="range" min={0.4} max={2.5} step={0.05} value={floor.legend.scale} aria-label="Legend size"
          onPointerDown={() => ed.snapshot()} onChange={(e) => ed.mutate((p) => { const f = p.floors.find((x) => x.id === floor.id); if (f) f.legend.scale = Number(e.target.value); })} />
        <p className="mt-2 text-small text-ink-muted">Drag the legend on the plan to move it. Counts update by themselves.</p>
        <Button size="sm" variant="outline" className="mt-2" onClick={() => ed.change((p) => { const f = p.floors.find((x) => x.id === floor.id); if (f) f.legend.visible = false; })} data-testid="button-hide-legend">
          Hide on this floor
        </Button>
      </Section>
    );
  }

  return <PlanSettings />;
}

function DeviceNames({ device, wires }: { device: Device; wires: Map<string, string> }) {
  const [draft, setDraft] = useState<string | null>(null);
  const wire = wires.get(device.id) ?? '';
  const code = draft ?? wire;
  const changed = code !== wire;
  const error = !changed ? null : !wireLabelSchema.safeParse(code).success
    ? 'Use a room and device code, like LR-TV.'
    : [...wires].some(([id, value]) => id !== device.id && value.replace('-S/CO', '-SMCO') === code)
      ? 'That wire code is already in use.' : null;

  return (
    <div className="mb-3 grid grid-cols-[minmax(0,3fr)_minmax(0,2fr)] gap-x-2">
      <div>
        <Label className={fieldLabel} htmlFor="device-label">Full name</Label>
        <Input id="device-label" placeholder={isAccessPoint(device.type) ? 'AP - Gym' : 'Device - Room'}
          value={device.label || ''} maxLength={80} data-testid="input-device-label"
          onChange={(e) => ed.updateDevices([device.id], d => {
            d.label = e.target.value;
            // A rename must not regenerate a code inferred from the old name.
            if (wire && (!d.wireLabel || d.wireLabel.startsWith('AP - '))) d.wireLabel = wire;
          }, false)} />
      </div>
      <div>
        <Label className={fieldLabel} htmlFor="device-wire">Wire code</Label>
        <Input id="device-wire" value={code} data-testid="input-device-wire"
          autoComplete="off" autoCapitalize="characters" spellCheck={false}
          aria-invalid={!!error} aria-describedby={error ? 'device-wire-error' : undefined}
          onChange={e => setDraft(e.target.value.trim().toUpperCase())}
          onKeyDown={e => {
            if (e.key === 'Enter') e.currentTarget.blur();
            if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setDraft(null); }
          }}
          onBlur={() => {
            if (error) return;
            if (changed) ed.updateDevices([device.id], d => { d.wireLabel = code; });
            setDraft(null);
          }} />
      </div>
      {error && <p id="device-wire-error" role="alert" className="col-span-2 mt-1 text-small text-danger">{error}</p>}
    </div>
  );
}

function DeviceInspector({ devices }: { devices: Device[] }) {
  const doc = useEditor((s) => s.doc)!;
  const readOnly = useEditor((s) => s.readOnly);
  const ids = devices.map((d) => d.id);
  const first = devices[0]!;
  const wires = useMemo(() => devices.length === 1 ? wireLabels(doc) : new Map<string, string>(), [doc, devices.length]);
  const types = [...new Set(devices.map((d) => d.type))];
  const sameType = types.length === 1;
  const def = DEVICE_MAP[first.type];
  const avgSize = devices.reduce((a, d) => a + d.size, 0) / devices.length;
  const room = devices.length === 1 ? roomOf(first, doc.rooms) : null;
  const upd = (fn: (d: Device) => void, snapshot = true) => ed.updateDevices(ids, fn, snapshot);
  const floor = doc.floors.find((f) => f.id === first.floorId);

  const [replacement, setReplacement] = useState<string>();
  const replaceType = (v: string) => upd(d => {
    if (d.type === v) return;
    if (isAccessPoint(d.type) !== isAccessPoint(v)) {
      if (d.label === d.wireLabel && d.wireLabel?.startsWith('AP - ')) delete d.label;
      delete d.wireLabel;
    }
    if (d.plate) {
      delete d.plate;
      if (d.equipment) d.equipment = d.equipment.filter(link => !link.gangId);
    }
    if (v === 'outlet') d.plate = defaultPlate();
    delete d.mediaBoxId;
    delete d.mediaBoxVersion;
    d.type = v;
  });
  const details = devices.length === 1 && <>
    {first.type === 'outlet' && <PlateDesigner key={'plate-' + first.id} device={first} readOnly={readOnly} />}
    {first.type === 'media_box' && <PlanMediaBox key={'box-' + first.id} device={first} readOnly={readOnly} />}
    <PlanEquipment device={first} readOnly={readOnly} />
    <PlanPhotos key={'photos-' + first.id} device={first} readOnly={readOnly} />
  </>;
  const head = (
    <div className="mb-2 flex items-center gap-2">
      {sameType && def && <IconPreview def={def} size={24} />}
      <div className="min-w-0">
        <h3 className="text-heading text-ink" data-testid="text-selected-device">{devices.length === 1 ? def?.name : plural(devices.length, 'device') + ' selected'}</h3>
        {devices.length === 1 && <p className="text-small text-ink-muted">{[first.label, room ? room.name : 'Not in a room', first.status === 'done' ? 'Installed' : null].filter(Boolean).join(' · ')}</p>}
      </div>
    </div>
  );

  if (readOnly) {
    return (
      <section className="border-b border-line px-3 pb-3 pt-3" data-testid="inspector-device">
        {head}
        {details}
        {devices.length === 1 && <p className="font-mono text-small">{wires.get(first.id)}</p>}
        {devices.length === 1 && first.note && <p className="text-body">{first.note}</p>}
        {first.flagged && <p className="mt-1 text-small text-warn">Auto-placed: review</p>}
      </section>
    );
  }

  return (
    <section className="border-b border-line px-3 pb-3 pt-3" data-testid="inspector-device">
      {head}
      {details}
      <div className={field}>
        <div className="mb-1 flex justify-between text-small text-ink-muted"><span>Overall scale</span><span className="tabular-nums">{devices.length === 1 && (first.stretchX || first.stretchY)
          ? [first.stretchX ?? 1, first.stretchY ?? 1].map(f => Math.round(f * avgSize * 100) + '%').join(' × ')
          : Math.round(avgSize * 100) + '%'}</span></div>
        <Input type="range" min={0.2} max={6} step={0.05} value={avgSize} aria-label="Device size" data-testid="range-device-size"
          onPointerDown={() => ed.snapshot()} onChange={(e) => { const v = Number(e.target.value); upd((d) => { d.size = v; }, false); }} />
        <div className="mt-1 grid grid-cols-4 gap-1">
          {[0.75, 1, 1.5, 2].map((v) => (
            <Button key={v} size="sm" variant="outline" inset="flush" onClick={() => upd((d) => { d.size = v; })} data-testid={`button-size-${v * 100}`}>{v * 100}%</Button>
          ))}
        </div>
      </div>

      <div className={field}>
        <div className={fieldLabel}>Rotation</div>
        <div className="flex gap-1">
          <Button size="sm" variant="outline" className="flex-1" onClick={() => upd((d) => { d.rot = (d.rot + 270) % 360; })} aria-label="Rotate left 90°" data-testid="button-rotate-left"><RotateCcw /> 90°</Button>
          <Button size="sm" variant="outline" className="flex-1" onClick={() => upd((d) => { d.rot = (d.rot + 90) % 360; })} aria-label="Rotate right 90°" data-testid="button-rotate-right"><RotateCw /> 90°</Button>
          <Input density="compact" className="w-16 px-2" type="number" inputMode="numeric" aria-label="Rotation in degrees" value={devices.length === 1 ? Math.round(first.rot) : ''} placeholder="°"
            onChange={(e) => { const v = Number(e.target.value); if (e.target.value !== '' && !Number.isNaN(v)) upd((d) => { d.rot = ((v % 360) + 360) % 360; }); }} />
        </div>
      </div>

      {devices.length === 1 && (
        <>
          <DeviceNames key={first.id} device={first} wires={wires} />
          <div className={field}>
            <Label className={fieldLabel} htmlFor="device-note">Note</Label>
            <Textarea id="device-note" rows={2} placeholder="Shown when hovering or tapping" value={first.note || ''} onChange={(e) => upd((d) => { d.note = e.target.value; }, false)} data-testid="input-device-note" />
          </div>
        </>
      )}

      <div className={field}>
        <Label className={fieldLabel}>Device type</Label>
        <ConfirmDialog open={!!replacement} title="Change device type?"
          description="Changing the icon will remove its wall plate, gang assignments or media box link. You can undo this change."
          confirm="Change type" onConfirm={() => { if (replacement) replaceType(replacement); setReplacement(undefined); }}
          onCancel={() => setReplacement(undefined)} />
        <Select value={sameType ? first.type : undefined} onValueChange={v => {
          if (devices.some(d => d.type !== v && (d.plate || d.mediaBoxId))) setReplacement(v);
          else replaceType(v);
        }}>
          <SelectTrigger aria-label="Device type" data-testid="select-device-type"><SelectValue placeholder="Mixed" /></SelectTrigger>
          <SelectContent>
            {DEVICES.map((d) => <SelectItem key={d.type} value={d.type}>{d.name}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>

      <div className="mb-3 flex min-h-8 items-center gap-2">
        <Switch id="device-installed" checked={devices.every((d) => d.status === 'done')} onCheckedChange={(on) => upd((d) => { d.status = on ? 'done' : 'planned'; })} data-testid="switch-installed" />
        <Label htmlFor="device-installed" className="text-body">Installed</Label>
        {devices.some((d) => d.flagged) && (
          <Button size="sm" variant="secondary" className="ml-auto" onClick={() => upd((d) => { d.flagged = false; })}>Approve</Button>
        )}
      </div>

      <div className="grid grid-cols-2 gap-1.5">
        {sameType && (
          <Button size="sm" variant="secondary" className="col-span-2 whitespace-normal" data-testid="button-select-type"
            onClick={() => ed.setSel({ devices: doc.devices.filter((d) => d.floorId === first.floorId && d.type === first.type).map((d) => d.id) })}>
            Select every {def?.name} on this floor
          </Button>
        )}
        <Button size="sm" variant="outline" onClick={() => ed.duplicateSelection(floor ? baseIconPt(floor.widthPt, doc.iconScale) * 0.7 : 12)} data-testid="button-duplicate"><Copy /> Duplicate</Button>
        <Button size="sm" variant="destructive" onClick={() => ed.deleteSelection()} data-testid="button-delete-device"><Trash2 /> Delete</Button>
      </div>
      <p className="mt-3 hidden text-label text-ink-muted [@media(pointer:fine)]:block">
        Drag the background to pan · Drag edges to stretch · Hold Enter to keep proportions · Drag the rotation handle to turn · Hold Shift for free rotation · Shift-click or Shift-drag to select several · R rotate · [ ] size · arrows nudge · Ctrl+D duplicate · Delete
      </p>
    </section>
  );
}

function PlanSettings() {
  const doc = useEditor((s) => s.doc)!;
  const planId = useEditor((s) => s.planId);
  const planName = useEditor((s) => s.planName);
  const floorId = useEditor((s) => s.floorId);
  const readOnly = useEditor((s) => s.readOnly);
  const { toast } = useToast();
  const [name, setName] = useState(planName);
  const floor = doc.floors.find((f) => f.id === floorId);

  const rename = async () => {
    const v = name.trim();
    if (!v || v === planName) return setName(planName);
    const { session } = getState();
    try {
      await patch(`${API}/plans/${planId}`, { name: v });
      if (getState().session === session) ed.setPlanName(v);
    } catch (e) {
      if (getState().session !== session) return;
      setName(planName);
      toast({ title: 'Could not rename the plan', description: (e as Error).message, variant: 'destructive' });
    }
  };
  const text = (k: 'address' | 'designer', label: string, testId: string) => (
    <div className={field}>
      <Label className={fieldLabel} htmlFor={`plan-${k}`}>{label}</Label>
      {readOnly ? <p className="text-body">{doc[k] || '—'}</p> : (
        <Input id={`plan-${k}`} value={doc[k]} onChange={(e) => ed.mutate((p) => { p[k] = e.target.value; })} data-testid={testId} />
      )}
    </div>
  );

  return (
    <Section title="Plan" testId="inspector-plan">
      <div className={field}>
        <Label className={fieldLabel} htmlFor="plan-name">Plan name</Label>
        {readOnly ? <p className="text-body">{planName}</p> : (
          <Input id="plan-name" value={name} onChange={(e) => setName(e.target.value)} onBlur={() => void rename()} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} data-testid="input-plan-name" />
        )}
      </div>
      {text('address', 'Address (title block)', 'input-plan-address')}
      {text('designer', 'Created by', 'input-plan-designer')}
      {!readOnly && (
        <div className={field}>
          <div className="mb-1 flex justify-between text-small text-ink-muted"><span>Icon size, whole plan</span><span className="tabular-nums">{Math.round(doc.iconScale * 100)}%</span></div>
          <Input type="range" min={0.3} max={3} step={0.05} value={doc.iconScale} aria-label="Icon size for the whole plan" data-testid="range-icon-scale"
            onPointerDown={() => ed.snapshot()} onChange={(e) => ed.mutate((p) => { p.iconScale = Number(e.target.value); })} />
        </div>
      )}
      {floor && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-small text-ink-muted" data-testid="text-floor-scale">
          <span>Scale: {floor.ptsPerFt ? `set (1 ft = ${floor.ptsPerFt.toFixed(1)} pt)` : 'not set'}</span>
          {!readOnly && (
            <Button size="inline" variant="ghost" inset="compact" tone="brand" onClick={() => ed.setTool({ kind: 'calibrate' })} data-testid="button-set-scale-tool">
              <Ruler /> {floor.ptsPerFt ? 'Set again' : 'Set scale'}
            </Button>
          )}
          {!readOnly && !floor.legend.visible && (
            <Button size="inline" variant="ghost" inset="compact" tone="brand" data-testid="button-show-legend"
              onClick={() => ed.change((p) => { const f = p.floors.find((x) => x.id === floor.id); if (f) f.legend.visible = true; })}>Show legend</Button>
          )}
        </div>
      )}
    </Section>
  );
}

export function Palette({ onPicked, onGenerate }: { onGenerate?: () => void; onPicked?: () => void }) {
  const tool = useEditor((s) => s.tool);
  const floorId = useEditor((s) => s.floorId);
  const readOnly = useEditor((s) => s.readOnly);
  const [q, setQ] = useState('');
  // Each search starts expanded without changing the unfiltered palette.
  const [closed, setClosed] = useState<Record<string, boolean>>({});
  const [searchClosed, setSearchClosed] = useState<Record<string, boolean>>({});
  const list = useMemo(() => DEVICES.filter((d) => !q || d.name.toLowerCase().includes(q.toLowerCase()) || d.code.toLowerCase() === q.toLowerCase()
    || (d.type === 'outlet' && 'gfi gfci receptacle lutron switch dimmer plate decora legacy electrical'.includes(q.toLowerCase()))
    || (d.type === 'media_box' && 'media box wallbox enclosure versabox'.includes(q.toLowerCase()))), [q]);
  if (readOnly) return null;
  return (
    <section className={cn('min-w-0 pb-4', onPicked ? 'touch-pan-y px-1' : 'px-3 pt-3')} data-testid="device-palette">
      {!onPicked && <h3 className={cn(sectionTitle, 'mb-2')}>Add devices</h3>}
      {floorId && onGenerate && <Button variant="secondary" className="mb-2 w-full" data-testid="button-auto-generate" onClick={onGenerate}>
        <Sparkles className="size-4" /> Auto-generate
      </Button>}
      <SearchSurface variant="inline" className="relative mb-2">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-ink-muted" />
        <Input leadingIconInset className={cn(onPicked && 'h-11')} placeholder="Search devices" value={q} onChange={(e) => { setQ(e.target.value); setSearchClosed({}); }} aria-label="Search devices" data-testid="input-device-search" />
      </SearchSurface>
      {!q && <QuickDevices onPicked={onPicked} />}
      {!onPicked && <p className="mb-2 text-small text-ink-muted">Click or drag to place a device on a blank spot. Click an existing device to switch to Select.</p>}
      {!floorId && <p className="mb-2 text-small text-warn">Add a plan PDF first.</p>}
      {CATEGORIES.map((cat) => {
        const items = list.filter((d) => d.category === cat);
        if (!items.length) return null;
        const isClosed = q ? searchClosed[cat] : closed[cat];
        const setCategoryClosed = q ? setSearchClosed : setClosed;
        return (
          <div key={cat} className="mb-1">
            <Button surface="row" type="button" className="min-h-control-compact gap-1 text-small font-semibold text-ink-muted"
              aria-expanded={!isClosed} onClick={() => setCategoryClosed((prev) => ({ ...prev, [cat]: !prev[cat] }))}>
              {isClosed ? <ChevronRight className="size-3.5" /> : <ChevronDown className="size-3.5" />} {cat}
            </Button>
            {!isClosed && (
              <div className="grid grid-cols-1 gap-0.5">
                {items.map((d) => {
                  const active = tool.kind === 'place' && tool.type === d.type && !tool.plate;
                  return (
                    <div key={d.type} className="flex min-w-0 items-center">
                    <Button surface="cell" type="button" draggable={!!floorId && !onPicked} disabled={!floorId} data-testid={`palette-${d.type}`} aria-pressed={active}
                      onDragStart={e => { if (d.type === 'outlet' && tool.kind === 'place' && tool.plate) ed.setTool({ kind: 'place', type: d.type }); e.dataTransfer.setData('text/x-device-type', d.type); }}
                      onClick={() => { ed.setTool(active ? { kind: 'select' } : { kind: 'place', type: d.type }); if (!active) onPicked?.(); }}
                      className={cn('flex min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2 py-1 text-left text-[14px] disabled:opacity-40',
                        onPicked ? 'min-h-11!' : 'min-h-9',
                        active ? 'bg-brand-soft font-semibold text-brand-ink' : 'hover:bg-surface-sunk/70')}>
                      <IconPreview def={d} size={22} />
                      <span className="min-w-0 flex-1">{d.name}</span>
                    </Button>
                    <FavoriteDevice type={d.type} />
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
    </section>
  );
}
