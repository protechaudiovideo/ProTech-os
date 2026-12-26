// Shared pieces of the Rack Builder screens: section tabs, rack rows, the lock badge, the job picker and "New rack".
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { ChoiceField } from '@/components/ui/choice-field';
import { useState } from 'react';
import { Link, useLocation } from 'wouter';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronRight, Lock, Search, Server, Cpu } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { StatusBadge } from '@/components/ds';
import { FieldStack } from '@/components/ui/field-stack';
import { fieldLabelClass } from '@/components/ui/kit-styles';
import { choiceLabel, choiceMarker, choiceTrack } from '@/components/ui/collection-styles';
import { useSelectionTravel } from '@/components/ui/sliding-highlight';
import { cn } from '@/lib/utils';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useToast } from '@/hooks/use-toast';
import { get, patch, post } from '@/lib/api';
import { ModuleTabs } from '@/components/page-chrome';
import { MAX_HEIGHT_U, RACK_REFERENCE, type RackDoc } from '@shared/rackbuilder-rules';
import { API, deviceName, rackSize, shortDate, type Device, type Job, type LockInfo, type RackSummary, type RackView } from './api';

export function RackNav() {
  const [location] = useLocation();
  return (
    <ModuleTabs label="Rack Builder sections" location={location} tabs={[
      { href: '/', label: 'Racks', icon: Server, testId: 'tab-rb-racks', active: location === '/' || location.startsWith('/jobs') || location.startsWith('/racks') },
      { href: '/devices', label: 'Devices', icon: Cpu, testId: 'tab-rb-devices' },
    ]} />
  );
}

export function LockBadge({ locked, compact }: { locked: LockInfo | null; compact?: boolean }) {
  if (!locked) return null;
  return (
    <StatusBadge tone="ok" dot={false}
      title={`Locked for install${locked.byName ? ` by ${locked.byName}` : ''} on ${shortDate(locked.at)}`} testId="badge-locked">
      <Lock className="size-3" /> {compact ? 'Locked' : `Locked for install${locked.byName ? ` · ${locked.byName}` : ''} · ${shortDate(locked.at)}`}
    </StatusBadge>
  );
}

export function RackRow({ rack }: { rack: RackSummary }) {
  return (
    <Link href={`/racks/${rack.id}`} data-testid={`link-rack-${rack.id}`}
      className="flex items-center gap-3 py-2 pl-3.5 pr-2.5 hover:bg-surface-sunk/60">
      <RackThumb heightU={rack.heightU} used={rack.ruUsed} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className="break-words text-[14px] font-medium leading-[19px]">{rack.name}</span>
          <LockBadge locked={rack.locked} compact />
        </div>
        <p className="text-xs text-ink-muted">
          {rackSize(rack)} · {rack.deviceCount} {rack.deviceCount === 1 ? 'device' : 'devices'} · {rack.ruUsed}U used
        </p>
      </div>
      <ChevronRight className="size-4 shrink-0 text-ink-muted opacity-60" />
    </Link>
  );
}

function RackThumb({ heightU, used }: { heightU: number; used: number }) {
  const pct = Math.min(100, Math.round((used / Math.max(1, heightU)) * 100));
  return (
    <span className="relative flex h-8 w-5 shrink-0 items-end overflow-hidden rounded-[3px] border-[1.5px] border-zinc-500 bg-zinc-100 dark:bg-zinc-900" aria-hidden>
      <span className="w-full bg-primary/70" style={{ height: `${pct}%` }} />
    </span>
  );
}

/** Pick a job (search by name, number or customer). */
export function JobPicker({ open, onOpenChange, title, description, onPick, busy }: {
  open: boolean; onOpenChange: (o: boolean) => void; title: string; description?: string; onPick: (job: Job) => void; busy?: boolean;
}) {
  const [q, setQ] = useState('');
  const { data: jobs = [], isLoading } = useQuery<Job[]>({
    queryKey: ['rb-jobs', q], queryFn: () => get<Job[]>(`${API}/jobs?q=${encodeURIComponent(q.trim())}`), enabled: open,
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Job, number or customer" leadingIconInset data-testid="input-job-search" aria-label="Search jobs" />
        </div>
        <div className="max-h-80 overflow-y-auto rounded-xl border border-line">
          {isLoading ? <p className="p-4 text-sm text-muted-foreground">Loading…</p>
            : !jobs.length ? <p className="p-4 text-sm text-muted-foreground">No jobs match.</p>
              : jobs.map((j) => (
                <Button surface="choice-row" key={j.id} type="button" disabled={busy} onClick={() => onPick(j)} data-testid={`option-job-${j.id}`}
                 >
                  <div className="min-w-0 flex-1">
                    <p className="break-words text-[14px] font-medium leading-[19px]">{j.name}</p>
                    <p className="truncate text-xs text-ink-muted">{[j.number, j.customerName, j.address].filter(Boolean).join(' · ')}</p>
                  </div>
                  {j.status !== 'active' && <span className="shrink-0 text-xs text-muted-foreground">{j.status}</span>}
                </Button>
              ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}

type RackSize = Pick<RackDoc['rack'], 'heightU' | 'type' | 'depthIn'>;

function UnitOptions({ original }: { original?: number }) {
  return <>
    {Array.from({ length: MAX_HEIGHT_U }, (_, i) => <option key={i + 1} value={i + 1}>{i + 1}U</option>)}
    {original != null && original > MAX_HEIGHT_U && <option value={original}>{original}U (saved)</option>}
  </>;
}

export function RackSizeFields({ value, original, onChange }: {
  value: RackSize; original?: RackSize; onChange: (next: RackSize) => void;
}) {
  // Leave the label and moving marker visible over the shared radio target.
  const [mount, setMount] = useState<HTMLDivElement | null>(null);
  useSelectionTravel(mount, value.type);
  const reference = value.type !== 'swing' && RACK_REFERENCE[value.type];
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-3 gap-2">
        <fieldset className="col-span-2 min-w-0">
          <legend className="mb-1.5 text-sm font-medium leading-4">Mount</legend>
          <RadioGroup ref={setMount} aria-label="Mount" name="rack-mount-type" value={value.type}
            className={cn(choiceTrack, "relative isolate grid grid-cols-2")} onValueChange={type => {
              if (type === 'floor' || type === 'wall') onChange({ ...value, type,
                depthIn: original?.type === type ? original.depthIn : RACK_REFERENCE[type].depthIn });
            }}>
            {(['floor', 'wall'] as const).map((type) => (
              <label key={type} className={cn(choiceLabel, "relative grid min-h-8 cursor-pointer place-items-center")}>
                <RadioGroupItem value={type} presentation="segment" data-testid={`rack-type-${type}`} />
                <span aria-hidden data-glass-highlight={value.type === type ? '' : undefined}
                  className={cn(choiceMarker, 'pointer-events-none absolute inset-0 rounded-[inherit]', value.type !== type && 'invisible')} />
                <span className="pointer-events-none relative z-10 grid size-full place-items-center rounded-[inherit] text-ink-muted peer-data-[state=checked]:text-ink peer-focus-visible:outline-2 peer-focus-visible:-outline-offset-2 peer-focus-visible:outline-brand">
                  {type === 'floor' ? 'Floor' : 'Wall'}
                </span>
              </label>
            ))}
          </RadioGroup>
        </fieldset>
        <label className={cn(fieldLabelClass, "text-sm font-medium")}>Height
          <ChoiceField aria-label="Rack units" className="w-full" data-testid="select-rack-units"
            value={value.heightU} onChange={(e) => onChange({ ...value, heightU: Number(e.target.value) })}>
            <UnitOptions original={original?.heightU} />
          </ChoiceField>
        </label>
      </div>
      <p className="text-xs text-ink-muted" data-testid="rack-depth">
        {reference && value.depthIn === reference.depthIn
          ? `Fit reference · ${reference.series} · ${value.depthIn}″ rail to rail`
          : `Saved ${value.type === 'swing' ? 'swing-out ' : ''}depth · ${value.depthIn}″`}
      </p>
    </div>
  );
}

export type HeightDevice = Pick<Device, 'id' | 'manufacturer' | 'model'>;

export function DeviceHeightDialog({ device, onClose, onPlace }: {
  device: HeightDevice; onClose: () => void; onPlace?: (id: string) => void;
}) {
  const qc = useQueryClient();
  const [height, setHeight] = useState('');
  const save = useMutation({
    mutationFn: () => patch<Device>(`${API}/devices/${device.id}`, { ru: Number(height) }),
    onSuccess: (saved) => {
      // Preserve favorites. A job may match a device beyond the library's first page.
      qc.setQueryData<Device[]>(['rb-devices'], (old) => !old ? old : old.some((d) => d.id === saved.id)
        ? old.map((d) => d.id === saved.id ? { ...d, ru: saved.ru } : d) : [...old, saved]);
      void qc.invalidateQueries({ queryKey: ['rb-job'] });
      void qc.invalidateQueries({ queryKey: ['rb-rack'], refetchType: 'none' });
      onClose();
      onPlace?.(saved.id);
    },
  });
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !save.isPending) onClose(); }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Set rack height</DialogTitle>
          <DialogDescription>Use the manufacturer’s height for {deviceName(device)}. Saving updates this model in Devices for all unlocked racks.</DialogDescription>
        </DialogHeader>
        <label className={cn(fieldLabelClass, "text-sm font-medium")}>Device height
          <ChoiceField className="w-full" value={height}
            disabled={save.isPending} onChange={(e) => setHeight(e.target.value)} data-testid="select-device-height">
            <option value="" disabled>Choose height…</option>
            <UnitOptions />
          </ChoiceField>
        </label>
        {save.isError && <p role="alert" className="text-sm text-destructive">{save.error.message}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={save.isPending}>Cancel</Button>
          <Button onClick={() => save.mutate()} disabled={!height || save.isPending} data-testid="button-save-height">
            {save.isPending ? 'Saving…' : onPlace ? 'Save and place' : 'Save height'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function NewRackDialog({ job, open, onOpenChange }: { job: Job; open: boolean; onOpenChange: (o: boolean) => void }) {
  const [, navigate] = useLocation();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [size, setSize] = useState<RackSize>({ heightU: 24, type: 'floor', depthIn: RACK_REFERENCE.floor.depthIn });
  const [name, setName] = useState('');
  const create = useMutation({
    mutationFn: () => post<RackView>(`${API}/jobs/${job.id}/racks`, { ...size, ...(name.trim() ? { name: name.trim() } : {}) }),
    onSuccess: (rack) => {
      void qc.invalidateQueries({ queryKey: ['rb-home'] });
      void qc.invalidateQueries({ queryKey: ['rb-job', job.id] });
      onOpenChange(false);
      navigate(`/racks/${rack.id}`);
    },
    onError: (e: Error) => toast({ title: 'Could not create the rack', description: e.message, variant: 'destructive' }),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>New rack</DialogTitle>
          <DialogDescription>For {job.name}{job.customerName ? ` · ${job.customerName}` : ''}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <RackSizeFields value={size} onChange={setSize} />
          <FieldStack>
            <Label htmlFor="rb-new-name">Name <span className="font-normal text-muted-foreground">(optional)</span></Label>
            <Input id="rb-new-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Main rack, Theater rack" maxLength={200} data-testid="input-rack-name" />
          </FieldStack>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={() => create.mutate()} disabled={create.isPending} data-testid="button-create-rack">{create.isPending ? 'Creating…' : 'Create rack'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
