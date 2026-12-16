// Device list (D-42): the handful of devices ProTech racks, favorites first. Adding one takes 8 fields (brand, model,
// category, rack units, depth, watts, weight; "More" for ports, PoE, outlets, half width and a picture). Managers also
// set prices and the two rack rules (vent gap above amps, heavy gear threshold).
import { LoadError } from '@/components/load-error';
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Archive, ChevronDown, ImagePlus, MoreHorizontal, Plus, Search, Settings2, Star } from 'lucide-react';
import { EditIcon } from '@/components/ds/edit-icon';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useToast } from '@/hooks/use-toast';
import { ApiError, del, get, patch, post, put } from '@/lib/api';
import { cn } from '@/lib/utils';
import { PageHeader } from '@/pages/main';
import type { RackSettings } from '@shared/rackbuilder-rules';
import { API, CATEGORIES, categoryLabel, categoryTone, deviceName, useRackAccess, type Device } from './api';
import { RackNav } from './common';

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
      <PageHeader title="Device library" description="Rack units determine placement and fit."
        actions={<div className="flex gap-1.5">
          {canManage && <Button variant="outline" size="sm" onClick={() => setRules(true)} data-testid="button-rack-rules"><Settings2 /> Rack rules</Button>}
          {canEdit && <Button size="sm" onClick={() => setEditing('new')} data-testid="button-add-device"><Plus /> Add device</Button>}
        </div>} />
      <RackNav />
      {error && <LoadError label="rack devices" error={error} retry={() => void refetch()} />}
      <div className="relative mb-3">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-ink-muted" />
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Brand, model or category" className="h-9 pl-8 text-base md:text-sm" aria-label="Search devices" data-testid="input-device-search" />
      </div>
      <Card className="overflow-hidden rounded-xl border-line shadow-card">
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
                <TableHead className="w-20"><span className="sr-only">Actions</span></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {shown.map((d) => (
                <TableRow key={d.id} data-testid={`row-device-${d.id}`}>
                  <TableCell>
                    <button type="button" disabled={!canEdit} onClick={() => favorite.mutate(d)} aria-label={d.favorite ? 'Remove favorite' : 'Add favorite'} aria-pressed={d.favorite} data-testid={`button-favorite-${d.id}`}
                      className="flex size-8 items-center justify-center rounded-md hover:bg-muted disabled:opacity-50">
                      <Star className={cn('size-4', d.favorite ? 'fill-amber-400 text-amber-400' : 'text-muted-foreground')} />
                    </button>
                  </TableCell>
                  <TableCell>
                    <div className="flex items-center gap-2">
                      <span className={cn('h-7 w-1 shrink-0 rounded-full border', categoryTone(d.category))} aria-hidden />
                      <div className="min-w-0">
                        <p className="font-medium">{deviceName(d)}</p>
                        <p className="text-xs text-muted-foreground">{categoryLabel(d.category)}<span className="sm:hidden"> · {d.ru ? `${d.ru}U` : 'RU not set'}</span></p>
                      </div>
                    </div>
                  </TableCell>
                  <TableCell className="hidden text-sm sm:table-cell">{d.ru ? `${d.ru}U${d.width === 'half' ? ' half' : ''}` : <span className="text-amber-700 dark:text-amber-400">RU not set</span>}{d.depthIn != null ? ` · ${d.depthIn}"` : ''}</TableCell>
                  <TableCell className="hidden text-sm md:table-cell">{d.watts != null ? `${d.watts} W` : '—'}</TableCell>
                  <TableCell className="hidden text-sm md:table-cell">{d.weightLb != null ? `${d.weightLb} lb` : '—'}</TableCell>
                  {canManage && <TableCell className="hidden text-sm lg:table-cell">{d.msrp != null ? d.msrp.toLocaleString('en-US', { style: 'currency', currency: 'USD' }) : '—'}</TableCell>}
                  <TableCell>
                    {canEdit && (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button size="icon" variant="ghost" className="size-10" aria-label={`Actions for ${deviceName(d)}`} data-testid={`button-device-menu-${d.id}`}><MoreHorizontal /></Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem className="min-h-10" onSelect={() => setEditing(d)} data-testid={`button-edit-${d.id}`}><EditIcon /> Edit device</DropdownMenuItem>
                          {canManage && <>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem className="min-h-10 text-destructive" onSelect={() => setRemoving(d)}><Archive /> Remove from library</DropdownMenuItem>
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

type Form = Record<'manufacturer' | 'model' | 'category' | 'ru' | 'depthIn' | 'watts' | 'weightLb' | 'networkPorts' | 'poeBudgetW' | 'poeDrawW' | 'outletCount' | 'msrp', string> & { half: boolean };
const toForm = (d: Device | null): Form => ({
  manufacturer: d?.manufacturer ?? '', model: d?.model ?? '', category: d?.category ?? 'source',
  ru: d?.ru != null ? String(d.ru) : '', depthIn: d?.depthIn != null ? String(d.depthIn) : '', watts: d?.watts != null ? String(d.watts) : '',
  weightLb: d?.weightLb != null ? String(d.weightLb) : '', networkPorts: d?.networkPorts != null ? String(d.networkPorts) : '',
  poeBudgetW: d?.poeBudgetW != null ? String(d.poeBudgetW) : '', poeDrawW: d?.poeDrawW != null ? String(d.poeDrawW) : '',
  outletCount: d?.outletCount != null ? String(d.outletCount) : '', msrp: d?.msrp != null ? String(d.msrp) : '', half: d?.width === 'half',
});
const num = (v: string) => (v.trim() === '' ? null : Number(v));

function DeviceDialog({ device, canManage, onClose }: { device: Device | null; canManage: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [f, setF] = useState<Form>(() => toForm(device));
  const [more, setMore] = useState(() => !!device && (device.networkPorts != null || device.poeBudgetW != null || device.outletCount != null || device.width === 'half'));
  const [image, setImage] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof Form) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  const save = useMutation({
    mutationFn: async () => {
      const body: Record<string, unknown> = {
        manufacturer: f.manufacturer.trim(), model: f.model.trim(), category: f.category, ru: num(f.ru), depthIn: num(f.depthIn), watts: num(f.watts), weightLb: num(f.weightLb),
        networkPorts: num(f.networkPorts), poeBudgetW: num(f.poeBudgetW), poeDrawW: num(f.poeDrawW), outletCount: num(f.outletCount), width: f.half ? 'half' : 'full',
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
    <div>
      <Label htmlFor={`rb-f-${k}`} className="mb-1.5 block">{label}{unit && <span className="font-normal text-muted-foreground"> ({unit})</span>}</Label>
      <Input id={`rb-f-${k}`} type="number" inputMode="decimal" min={0} step="any" value={f[k] as string} onChange={set(k)} data-testid={testId ?? `input-device-${k}`} />
    </div>
  );
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90dvh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{device ? 'Edit device' : 'Add a device'}</DialogTitle>
          <DialogDescription>Brand, model, category and size. Leave a number empty if you don’t know it yet.</DialogDescription>
        </DialogHeader>
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (valid) save.mutate(); }}>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label htmlFor="rb-f-brand" className="mb-1.5 block">Brand</Label>
              <Input id="rb-f-brand" value={f.manufacturer} onChange={set('manufacturer')} maxLength={120} required data-testid="input-device-brand" />
            </div>
            <div>
              <Label htmlFor="rb-f-model" className="mb-1.5 block">Model</Label>
              <Input id="rb-f-model" value={f.model} onChange={set('model')} maxLength={120} required data-testid="input-device-model" />
            </div>
          </div>
          <div>
            <Label className="mb-1.5 block">Category</Label>
            <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Category">
              {CATEGORIES.map((c) => (
                <button key={c.value} type="button" role="radio" aria-checked={f.category === c.value} onClick={() => setF({ ...f, category: c.value })} data-testid={`chip-category-${c.value}`}
                  className={cn('min-h-9 rounded-full border px-3 text-sm', f.category === c.value ? 'border-primary bg-primary text-primary-foreground' : 'hover:bg-muted')}>{c.label}</button>
              ))}
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            {field('ru', 'Rack units', 'U', 'input-device-ru')}
            {field('depthIn', 'Depth', 'in')}
            {field('watts', 'Power', 'W')}
            {field('weightLb', 'Weight', 'lb')}
          </div>
          <button type="button" onClick={() => setMore((m) => !m)} className="flex min-h-11 items-center gap-1 text-sm font-medium text-primary" aria-expanded={more} data-testid="button-device-more">
            <ChevronDown className={cn('size-4 transition-transform', more && 'rotate-180')} /> Additional specifications
          </button>
          {more && (
            <div className="space-y-3 rounded-md border p-3">
              <div className="grid grid-cols-2 gap-3">
                {field('networkPorts', 'Network ports')}
                {field('outletCount', 'Power outlets')}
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
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={!valid || save.isPending} data-testid="button-save-device">{save.isPending ? 'Saving…' : 'Save'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function RulesDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { data, error, refetch } = useQuery<RackSettings>({ queryKey: ['rb-settings'], queryFn: () => get<RackSettings>(`${API}/settings`), enabled: open });
  const [vent, setVent] = useState('1');
  const [heavy, setHeavy] = useState('30');
  useEffect(() => { if (data) { setVent(String(data.ventGapU)); setHeavy(String(data.heavyThresholdLb)); } }, [data]);
  const save = useMutation({
    mutationFn: () => put<RackSettings>(`${API}/settings`, { ventGapU: Number(vent), heavyThresholdLb: Number(heavy) }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['rb-settings'] }); void qc.invalidateQueries({ queryKey: ['rb-rack'] }); toast({ title: 'Rack rules saved' }); onOpenChange(false); },
    onError: (e: Error) => toast({ title: 'Not saved', description: e.message, variant: 'destructive' }),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Rack rules</DialogTitle>
          <DialogDescription>Used by the checks and Auto-arrange on every rack.</DialogDescription>
        </DialogHeader>
        {error && <LoadError label="rack rules" error={error} retry={() => void refetch()} />}
        <div className="grid grid-cols-2 gap-3">
          <div>
            <Label htmlFor="rb-vent" className="mb-1.5 block">Open space above amps <span className="font-normal text-muted-foreground">(U)</span></Label>
            <Input id="rb-vent" type="number" min={0} max={4} value={vent} onChange={(e) => setVent(e.target.value)} data-testid="input-vent-gap" />
          </div>
          <div>
            <Label htmlFor="rb-heavy" className="mb-1.5 block">Heavy gear from <span className="font-normal text-muted-foreground">(lb)</span></Label>
            <Input id="rb-heavy" type="number" min={1} max={500} value={heavy} onChange={(e) => setHeavy(e.target.value)} data-testid="input-heavy" />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={() => save.mutate()} disabled={save.isPending || !data || !!error} data-testid="button-save-rules">Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
