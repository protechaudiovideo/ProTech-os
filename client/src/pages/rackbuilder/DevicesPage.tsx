import { SearchAddButton } from '@/components/ds/search-dock';
import { LayoutRow } from '@/components/ui/layout-stack';
import { SearchField } from '@/components/ui/search-field';
import { PageTools } from '@/shell/PageTools';
// Device list (D-42): the handful of devices ProTech racks, favorites first. Adding one takes 8 fields (brand, model,
// category, rack units, depth, watts, weight; "More" for ports, PoE, outlets, half width and a picture). Managers also
// set prices and default placement rules.
import { LoadError } from '@/components/load-error';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Archive, ChevronDown, ChevronUp, ImagePlus, MoreHorizontal, Settings2, Star } from 'lucide-react';
import { EditIcon } from '@/components/ds/edit-icon';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { ChoiceField } from '@/components/ui/choice-field';
import { DisclosureSummary } from '@/components/ui/disclosure';
import { FieldStack } from '@/components/ui/field-stack';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { peerLabel, peerRow } from '@/components/ui/peer-row';
import { RadioChoiceGroup } from '@/components/ui/radio-group';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useToast } from '@/hooks/use-toast';
import { ApiError, del, get, patch, post, put } from '@/lib/api';
import { cn } from '@/lib/utils';
import { PageHeader } from '@/pages/main';
import { CAT6_COLORS, PROTECH_SETTINGS, placementSettings, type RackSettings } from '@shared/rackbuilder-rules';
import { MIN_RESERVE_PERCENT, MIN_RESERVE_U } from '@shared/rack-placement';
import { EquipmentGallery } from './EquipmentArt';
import { API, CATEGORIES, categoryLabel, categoryTone, deviceName, powerLabel, useRackAccess, type Device } from './api';
import { RackNav } from './common';

function DevicePower({ device }: { device: Device }) {
  const { power } = device;
  const label = powerLabel(device);
  return power?.url ? (
    <a className="underline decoration-dotted underline-offset-2" href={power.url} target="_blank" rel="noopener noreferrer"
      aria-label={label + '. ' + power.note + ' Open product reference.'} title={power.note}>{label}</a>
  ) : <span title={power?.note}>{label}</span>;
}

export default function DevicesPage() {
  const { canEdit, canManage } = useRackAccess();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState<Device | 'new' | null>(null);
  const [removing, setRemoving] = useState<Device | null>(null);
  const [rules, setRules] = useState(false);
  const { data: devices = [], isLoading, error, refetch } = useQuery<Device[]>({ queryKey: ['rb-devices'], queryFn: () => get<Device[]>(`${API}/devices`) });
  const term = q.trim().toLowerCase();
  const shown = devices.filter((d) => !term || `${d.manufacturer} ${d.model} ${d.category} ${d.aliases.join(' ')}`.toLowerCase().includes(term));
  const favorite = useMutation({
    mutationFn: (d: Device) => (d.favorite ? del(`${API}/devices/${d.id}/favorite`) : put(`${API}/devices/${d.id}/favorite`, {})),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['rb-devices'] }),
  });
  const archive = useMutation({
    mutationFn: (d: Device) => del(`${API}/devices/${d.id}`),
    onError: () => toast({ title: 'Could not remove this device. Try again.', variant: 'destructive' }),
    onSuccess: () => { setRemoving(null); void qc.invalidateQueries({ queryKey: ['rb-devices'] }); toast({ title: 'Removed from the list. Racks that use it keep it.' }); },
  });

  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader title="Devices" actions={canManage && <Button size="sm" variant="ghost" aria-label="Rack rules" onClick={() => setRules(true)} iconOnly="always" data-testid="button-rack-rules"><Settings2 /></Button>} />
      <RackNav />
      {error && <LoadError label="rack devices" error={error} retry={() => void refetch()} />}
      <PageTools
        search={
          <SearchField inToolbar className="flex-1" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search devices" label="Search devices" data-testid="input-device-search" />
        }
        action={canEdit && <SearchAddButton label="Add device" onClick={() => setEditing('new')} data-testid="button-add-device" />}
      />
      <Card className="overflow-hidden">
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-10"><span className="sr-only">Favorite</span></TableHead>
                <TableHead>Device</TableHead>
                <TableHead className="hidden sm:table-cell">Size</TableHead>
                <TableHead className="hidden md:table-cell">Power</TableHead>
                <TableHead className="hidden md:table-cell">Weight</TableHead>
                {canManage && <TableHead className="hidden lg:table-cell">Price</TableHead>}
                <TableHead className="w-20 max-[370px]:w-10"><span className="sr-only">Actions</span></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {shown.map((d) => (
                <TableRow key={d.id} data-testid={`row-device-${d.id}`}>
                  <TableCell>
                    <Button type="button" variant="ghost" size="sm" iconOnly="always" disabled={!canEdit} onClick={() => favorite.mutate(d)} aria-label={d.favorite ? 'Remove favorite' : 'Add favorite'} aria-pressed={d.favorite} data-testid={`button-favorite-${d.id}`}>
                      <Star className={cn('size-4', d.favorite ? 'fill-amber-400 text-amber-400' : 'text-muted-foreground')} />
                    </Button>
                  </TableCell>
                  <TableCell>
                    <LayoutRow wrap={false}>
                      <span className={cn('h-7 w-1 shrink-0 rounded-full border', categoryTone(d.category))} aria-hidden />
                      <div className="min-w-0">
                        <p className="font-medium">{deviceName(d)}</p>
                        <p className="text-xs text-muted-foreground"><span className="max-[370px]:sr-only">{categoryLabel(d.category)}<span className="sm:hidden"> · </span></span><span className="sm:hidden">{d.ru ? `${d.ru}U` : 'RU not set'}</span><span className="md:hidden"> · <DevicePower device={d} /></span></p>
                      </div>
                    </LayoutRow>
                  </TableCell>
                  <TableCell className="hidden text-sm sm:table-cell">{d.ru ? `${d.ru}U${d.width === 'half' ? ' half' : ''}` : <span className="text-amber-700 dark:text-amber-400">RU not set</span>}{d.depthIn != null ? ` · ${d.depthIn}"` : ''}</TableCell>
                  <TableCell className="hidden text-sm md:table-cell"><DevicePower device={d} /></TableCell>
                  <TableCell className="hidden text-sm md:table-cell">{d.weightLb != null ? `${d.weightLb} lb` : '—'}</TableCell>
                  {canManage && <TableCell className="hidden text-sm lg:table-cell">{d.msrp != null ? d.msrp.toLocaleString('en-US', { style: 'currency', currency: 'USD' }) : '—'}</TableCell>}
                  <TableCell>
                    {canEdit && (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button size="lg" variant="ghost" iconOnly="always" aria-label={`Actions for ${deviceName(d)}`} data-testid={`button-device-menu-${d.id}`}><MoreHorizontal /></Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem onSelect={() => setEditing(d)} data-testid={`button-edit-${d.id}`}><EditIcon /> Edit device</DropdownMenuItem>
                          {canManage && <>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem tone="destructive" onSelect={() => setRemoving(d)}><Archive /> Remove from library</DropdownMenuItem>
                          </>}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    )}
                  </TableCell>
                </TableRow>
              ))}
              {!isLoading && !error && !shown.length && (
                <TableRow><TableCell colSpan={7} className="py-10 text-center text-sm text-muted-foreground">{term ? 'No devices match.' : 'No devices yet.'}</TableCell></TableRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
      {canManage && removing && (
        <Dialog open onOpenChange={(open) => { if (!open && !archive.isPending) setRemoving(null); }}>
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle>Remove from device library?</DialogTitle>
              <DialogDescription className="[overflow-wrap:anywhere]">
                {deviceName(removing)} will no longer be available for new placements. Existing racks keep this device.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" disabled={archive.isPending} onClick={() => setRemoving(null)}>Cancel</Button>
              <Button variant="destructive" disabled={archive.isPending} onClick={() => archive.mutate(removing)}>
                {archive.isPending ? 'Removing…' : 'Remove from library'}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
      {editing && <DeviceDialog device={editing === 'new' ? null : editing} canManage={canManage} onClose={() => setEditing(null)} />}
      {canManage && <RulesDialog open={rules} onOpenChange={setRules} />}
    </div>
  );
}

type Form = Record<'manufacturer' | 'model' | 'category' | 'ru' | 'depthIn' | 'watts' | 'weightLb' | 'networkPorts' | 'poeBudgetW' | 'poeDrawW' | 'outletCount' | 'powerCapacityW' | 'msrp', string> & { half: boolean };
const toForm = (d: Device | null): Form => ({
  manufacturer: d?.manufacturer ?? '', model: d?.model ?? '', category: d?.category ?? 'source',
  ru: d?.ru != null ? String(d.ru) : '', depthIn: d?.depthIn != null ? String(d.depthIn) : '', watts: d?.watts != null ? String(d.watts) : '',
  weightLb: d?.weightLb != null ? String(d.weightLb) : '', networkPorts: d?.networkPorts != null ? String(d.networkPorts) : '',
  poeBudgetW: d?.poeBudgetW != null ? String(d.poeBudgetW) : '', poeDrawW: d?.poeDrawW != null ? String(d.poeDrawW) : '',
  powerCapacityW: d?.powerCapacityW != null ? String(d.powerCapacityW) : '',
  outletCount: d?.outletCount != null ? String(d.outletCount) : '', msrp: d?.msrp != null ? String(d.msrp) : '', half: d?.width === 'half',
});
const num = (v: string) => (v.trim() === '' ? null : Number(v));

function DeviceDialog({ device, canManage, onClose }: { device: Device | null; canManage: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [f, setF] = useState<Form>(() => toForm(device));
  const categoryTabStop = Math.max(0, CATEGORIES.findIndex(c => c.value === f.category));
  const [more, setMore] = useState(() => !!device && (device.networkPorts != null || device.poeBudgetW != null || device.powerCapacityW != null || device.outletCount != null || device.width === 'half'));
  const [image, setImage] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const submit = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (error) submit.current?.scrollIntoView({ block: 'nearest' });
  }, [error]);
  const set = (k: keyof Form) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  const save = useMutation({
    mutationFn: async () => {
      const body: Record<string, unknown> = {
        manufacturer: f.manufacturer.trim(), model: f.model.trim(), category: f.category, ru: num(f.ru), depthIn: num(f.depthIn), watts: device?.power?.derived && f.watts === String(device.watts) ? null : num(f.watts), weightLb: num(f.weightLb),
        networkPorts: num(f.networkPorts), poeBudgetW: num(f.poeBudgetW), poeDrawW: num(f.poeDrawW), outletCount: num(f.outletCount), powerCapacityW: num(f.powerCapacityW), width: f.half ? 'half' : 'full',
        ...(canManage ? { msrp: num(f.msrp) } : {}),
      };
      const saved = device ? await patch<Device>(`${API}/devices/${device.id}`, body) : await post<Device>(`${API}/devices`, body);
      if (image) {
        const res = await fetch(`${API}/devices/${saved.id}/image`, { method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': image.type }, body: image });
        if (!res.ok) throw new ApiError(res.status, ((await res.json().catch(() => ({}))) as { error?: string }).error ?? 'Picture not saved');
      }
      return saved;
    },
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['rb-devices'] }); void qc.invalidateQueries({ queryKey: ['rb-rack'] }); toast({ title: device ? 'Device saved' : 'Device added' }); onClose(); },
    onError: (e: Error) => setError(e.message),
  });
  const valid = f.manufacturer.trim() && f.model.trim() && f.category && (f.ru === '' || (Number.isInteger(Number(f.ru)) && Number(f.ru) >= 1 && Number(f.ru) <= 60));
  const field = (k: keyof Form, label: string, unit?: string, testId?: string) => (
    <FieldStack>
      <Label htmlFor={`rb-f-${k}`}>{label}{unit && <span className="font-normal text-muted-foreground"> ({unit})</span>}</Label>
      <Input id={`rb-f-${k}`} type="number" inputMode="decimal" min={0} step="any" value={f[k] as string} onChange={set(k)} data-testid={testId ?? `input-device-${k}`} />
    </FieldStack>
  );
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent viewport="dynamic" className="max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{device ? 'Edit device' : 'Add a device'}</DialogTitle>
          <DialogDescription>Brand, model, category and size. Leave a number empty if you don’t know it yet.</DialogDescription>
        </DialogHeader>
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (valid) save.mutate(); }}>
          <div className="grid grid-cols-2 gap-3">
            <FieldStack>
              <Label htmlFor="rb-f-brand">Brand</Label>
              <Input id="rb-f-brand" value={f.manufacturer} onChange={set('manufacturer')} maxLength={120} required data-testid="input-device-brand" />
            </FieldStack>
            <FieldStack>
              <Label htmlFor="rb-f-model">Model</Label>
              <Input id="rb-f-model" value={f.model} onChange={set('model')} maxLength={120} required data-testid="input-device-model" />
            </FieldStack>
          </div>
          <FieldStack className="@container">
            <span className="text-sm font-medium leading-4">Category</span>
            <RadioChoiceGroup label="Category" className={cn(peerRow('columns'), 'grid-cols-2 @2xs:grid-cols-3 gap-1')}>
              {CATEGORIES.map((c, i) => (
                <Button key={c.value} type="button" size="sm" inset="tight" className={peerLabel} variant={f.category === c.value ? 'default' : 'outline'}
                  role="radio" aria-checked={f.category === c.value} tabIndex={i === categoryTabStop ? 0 : -1}
                  onClick={() => setF({ ...f, category: c.value })} data-testid={`chip-category-${c.value}`}>
                  {c.label}
                </Button>
              ))}
            </RadioChoiceGroup>
          </FieldStack>
          <div className="grid grid-cols-2 gap-3">
            {field('ru', 'Rack units', 'U', 'input-device-ru')}
            {field('depthIn', 'Depth', 'in')}
            {field('watts', 'Power', 'W')}
            {field('weightLb', 'Weight', 'lb')}
          </div>
          <Button type="button" variant="link" size="lg" inset="flush" onClick={() => setMore((m) => !m)} className="flex" aria-expanded={more} data-testid="button-device-more">
            <ChevronDown className={cn('size-4 transition-transform', more && 'rotate-180')} /> Additional specifications
          </Button>
          {more && (
            <div className="space-y-3 rounded-md border p-3">
              <div className="grid grid-cols-2 gap-3">
                {field('networkPorts', 'Network ports')}
                {field('outletCount', 'Power outlets')}
                {field('powerCapacityW', 'PDU load limit', 'W')}
                {field('poeBudgetW', 'PoE budget', 'W')}
                {field('poeDrawW', 'PoE draw', 'W')}
              </div>
              <label className="flex items-center gap-2 text-sm">
                <Checkbox checked={f.half} onCheckedChange={(v) => setF({ ...f, half: v === true })} data-testid="checkbox-half" /> Half width (two fit side by side)
              </label>
              <div>
                <Label htmlFor="rb-f-image" className="mb-1.5 flex items-center gap-1"><ImagePlus className="size-4" /> Front picture <span className="font-normal text-muted-foreground">(PNG, JPEG or WebP)</span></Label>
                <Input id="rb-f-image" type="file" accept="image/png,image/jpeg,image/webp" onChange={(e) => setImage(e.target.files?.[0] ?? null)} />
              </div>
              {canManage && field('msrp', 'Sell price', '$')}
            </div>
          )}
          {error && <p className="text-sm text-destructive" role="alert" data-testid="text-device-error">{error}</p>}
          <DialogFooter layout="compact">
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button ref={submit} type="submit" className="scroll-mb-4" disabled={!valid || save.isPending} data-testid="button-save-device">{save.isPending ? 'Saving…' : 'Save'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const groupNames: Record<string, string> = {
  router: 'Router', switch: 'Switches', sources: 'Control and sources', nvr: 'Recorders', audio: 'Audio',
};

export function RulesDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { data, error, refetch } = useQuery<RackSettings>({ queryKey: ['rb-settings'], queryFn: () => get<RackSettings>(`${API}/settings`), enabled: open });
  const { data: devices } = useQuery<Device[]>({ queryKey: ['rb-devices'], queryFn: () => get<Device[]>(`${API}/devices`), enabled: open });
  const [draft, setDraft] = useState<Required<RackSettings> | null>(null);
  // A refresh should never undo a manager's unsaved edits.
  useEffect(() => { if (!open) setDraft(null); }, [open]);
  const rules = draft ?? placementSettings(data ?? PROTECH_SETTINGS);
  const save = useMutation({
    mutationFn: () => put<RackSettings>(`${API}/settings`, rules),
    onSuccess: (updated) => {
      qc.setQueryData(['rb-settings'], updated);
      void qc.invalidateQueries({ queryKey: ['rb-rack'] });
      toast({ title: 'Rack rules saved' });
      onOpenChange(false);
    },
    onError: (e: Error) => toast({ title: 'Not saved', description: e.message, variant: 'destructive' }),
  });
  const move = (i: number, direction: 1 | -1) => {
    const order = [...rules.groupOrder];
    [order[i], order[i + direction]] = [order[i + direction], order[i]];
    setDraft({ ...rules, groupOrder: order });
  };
  const colorField = (key: 'cameraCat6Color' | 'accessPointCat6Color', label: string) => (
    <FieldStack className="min-w-0">
      <Label htmlFor={`rb-rule-${key}`}>{label}</Label>
      <ChoiceField id={`rb-rule-${key}`} value={rules[key]} className="w-full"
        onChange={e => setDraft({ ...rules, [key]: e.target.value })}>
        {CAT6_COLORS.map(color => <option key={color} value={color}>{color || 'No color'}</option>)}
      </ChoiceField>
    </FieldStack>
  );
  const numberField = (key: 'spacingU' | 'ventGapU' | 'heavyThresholdLb' | 'reservePercent' | 'reserveMinU' | 'receiverShelfU',
    label: string, min: number, max: number, testId: string) => (
    <div className="flex min-h-12 items-center justify-between gap-2">
      <Label htmlFor={`rb-rule-${key}`} className="leading-5">{label}</Label>
      <Input id={`rb-rule-${key}`} type="number" required inputMode={key === 'heavyThresholdLb' ? 'decimal' : 'numeric'}
        min={min} max={max} step={key === 'heavyThresholdLb' ? 'any' : 1} className="w-20 shrink-0"
        value={Number.isFinite(rules[key]) ? rules[key] : ''} data-testid={testId}
        onChange={e => setDraft({ ...rules, [key]: e.target.valueAsNumber })} />
    </div>
  );
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Rack settings</DialogTitle>
          <DialogDescription>Layout rules apply when arranging racks. Wire colors apply to unlocked diagrams.</DialogDescription>
        </DialogHeader>
        {error && <LoadError label="rack rules" error={error} retry={() => void refetch()} />}
        <form id="rack-rules" onSubmit={e => { e.preventDefault(); if (data && !error && !save.isPending) save.mutate(); }}>
          <fieldset className="divide-y divide-line text-sm" disabled={!data || !!error || save.isPending}>
            <div className="pb-2">
              {numberField('spacingU', 'Vents between devices (U)', 0, 2, 'input-spacing')}
              {numberField('ventGapU', 'Clearance above amps (U)', 0, 4, 'input-vent-gap')}
              <label className="flex min-h-11 items-center justify-between gap-2 font-medium">
                Center the ProTech panel
                <Checkbox checked={rules.brandPanel} onCheckedChange={v => setDraft({ ...rules, brandPanel: v === true })} />
              </label>
            </div>
            <details>
              <DisclosureSummary density="row">Order from the top</DisclosureSummary>
              <ol>
                {rules.groupOrder.map((g, i) => (
                  <li key={g} className="flex items-center gap-1">
                    <span className="w-5 tabular-nums text-muted-foreground">{i + 1}</span>
                    <span className="flex-1">{groupNames[g]}</span>
                    <Button type="button" size="row" variant="ghost" iconOnly="always" disabled={i === 0}
                      aria-label={`Move ${groupNames[g]} up`} onClick={() => move(i, -1)}><ChevronUp /></Button>
                    <Button type="button" size="row" variant="ghost" iconOnly="always" disabled={i === rules.groupOrder.length - 1}
                      aria-label={`Move ${groupNames[g]} down`} onClick={() => move(i, 1)}><ChevronDown /></Button>
                  </li>
                ))}
              </ol>
              <p className="mb-3 mt-1 text-xs text-muted-foreground">The UPS stays at the base. Spare space goes above it.</p>
            </details>
            <details>
              <DisclosureSummary density="row">WattBox and shelves</DisclosureSummary>
              <p className="text-muted-foreground">Power units mount on the rear. A 2U WattBox sits behind two 2U vent plates.</p>
              <label className="flex min-h-12 items-center justify-between gap-2 font-medium">
                Add a compatible display above the vents
                <Checkbox checked={rules.wattBoxDisplay} onCheckedChange={v => setDraft({ ...rules, wattBoxDisplay: v === true })} />
              </label>
              {numberField('receiverShelfU', 'Strong receiver shelf (U)', 1, 2, 'input-receiver-shelf')}
              <p className="mb-3 mt-1 text-xs text-muted-foreground">Use the receiver’s full height. Equipment without a rack height stays unplaced. Confirm shelf load and depth before installation.</p>
            </details>
            <details>
              <DisclosureSummary density="row">Rack size and weight</DisclosureSummary>
              {numberField('heavyThresholdLb', 'Keep low from (lb)', 1, 500, 'input-heavy')}
              {numberField('reservePercent', 'Spare space (%)', MIN_RESERVE_PERCENT, 30, 'input-reserve-percent')}
              {numberField('reserveMinU', 'Minimum spare space (U)', MIN_RESERVE_U, 12, 'input-reserve-min')}
              <p className="mb-2 text-xs text-muted-foreground">Round up and keep the larger amount free.</p>
            </details>
            <details>
              <DisclosureSummary density="row">Wire labels</DisclosureSummary>
              <div className="grid grid-cols-2 gap-3">
                {colorField('cameraCat6Color', 'Camera Cat6')}
                {colorField('accessPointCat6Color', 'Access point Cat6')}
              </div>
            </details>
          </fieldset>
        </form>
        {open && <EquipmentGallery devices={devices} />}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button form="rack-rules" type="submit" disabled={save.isPending || !data || !!error} data-testid="button-save-rules">
            {save.isPending ? 'Saving…' : 'Save'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
