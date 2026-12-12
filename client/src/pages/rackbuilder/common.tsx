// Shared pieces of the Rack Builder screens: section tabs, rack rows, the lock badge, the job picker and "New rack".
import { useState } from 'react';
import { Link, useLocation } from 'wouter';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronRight, Lock, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useToast } from '@/hooks/use-toast';
import { get, post } from '@/lib/api';
import { cn } from '@/lib/utils';
import { RACK_DEPTHS, RACK_SIZES } from '@shared/rackbuilder-rules';
import { API, rackSize, shortDate, type Job, type LockInfo, type RackSummary, type RackView } from './api';

export function RackNav() {
  const [location] = useLocation();
  const tabs = [
    { href: '/', label: 'Racks', id: 'racks', active: location === '/' || location.startsWith('/jobs') || location.startsWith('/racks') },
    { href: '/devices', label: 'Devices', id: 'devices', active: location.startsWith('/devices') },
  ];
  return (
    <nav className="-mx-1 mb-5 flex gap-1 overflow-x-auto border-b pb-px" aria-label="Rack Builder sections">
      {tabs.map((t) => (
        <Link key={t.href} href={t.href} data-testid={`tab-rb-${t.id}`}
          className={cn('whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium', t.active ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground')}>
          {t.label}
        </Link>
      ))}
    </nav>
  );
}

export function LockBadge({ locked, compact }: { locked: LockInfo | null; compact?: boolean }) {
  if (!locked) return null;
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-emerald-300 bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200"
      title={`Locked for install${locked.byName ? ` by ${locked.byName}` : ''} on ${shortDate(locked.at)}`} data-testid="badge-locked">
      <Lock className="size-3" /> {compact ? 'Locked' : `Locked for install${locked.byName ? ` · ${locked.byName}` : ''} · ${shortDate(locked.at)}`}
    </span>
  );
}

export function RackRow({ rack }: { rack: RackSummary }) {
  return (
    <Link href={`/racks/${rack.id}`} data-testid={`link-rack-${rack.id}`}
      className="flex items-center gap-3 px-4 py-3 hover:bg-muted/50">
      <RackThumb heightU={rack.heightU} used={rack.ruUsed} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="truncate font-medium">{rack.name}</span>
          <LockBadge locked={rack.locked} compact />
        </div>
        <p className="text-sm text-muted-foreground">
          {rackSize(rack)} · {rack.deviceCount} {rack.deviceCount === 1 ? 'device' : 'devices'} · {rack.ruUsed}U used
        </p>
      </div>
      <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
    </Link>
  );
}

function RackThumb({ heightU, used }: { heightU: number; used: number }) {
  const pct = Math.min(100, Math.round((used / Math.max(1, heightU)) * 100));
  return (
    <span className="relative flex h-10 w-7 shrink-0 items-end overflow-hidden rounded-sm border-2 border-zinc-600 bg-zinc-100 dark:bg-zinc-900" aria-hidden>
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
          <Input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Job, number or customer" className="pl-8" data-testid="input-job-search" aria-label="Search jobs" />
        </div>
        <div className="max-h-80 overflow-y-auto rounded-md border">
          {isLoading ? <p className="p-4 text-sm text-muted-foreground">Loading…</p>
            : !jobs.length ? <p className="p-4 text-sm text-muted-foreground">No jobs match.</p>
              : jobs.map((j) => (
                <button key={j.id} type="button" disabled={busy} onClick={() => onPick(j)} data-testid={`option-job-${j.id}`}
                  className="flex w-full items-start gap-2 border-b px-3 py-2.5 text-left last:border-b-0 hover:bg-muted/60 disabled:opacity-50">
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">{j.name}</p>
                    <p className="truncate text-sm text-muted-foreground">{[j.number, j.customerName, j.address].filter(Boolean).join(' · ')}</p>
                  </div>
                  {j.status !== 'active' && <span className="shrink-0 text-xs text-muted-foreground">{j.status}</span>}
                </button>
              ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** "New rack": a size chip and a depth; the name is optional. */
export function NewRackDialog({ job, open, onOpenChange }: { job: Job; open: boolean; onOpenChange: (o: boolean) => void }) {
  const [, navigate] = useLocation();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [size, setSize] = useState<string>('24-floor');
  const [depth, setDepth] = useState<number>(24);
  const [name, setName] = useState('');
  const create = useMutation({
    mutationFn: () => {
      const s = RACK_SIZES.find((x) => x.key === size)!;
      return post<RackView>(`${API}/jobs/${job.id}/racks`, { heightU: s.heightU, type: s.type, depthIn: depth, ...(name.trim() ? { name: name.trim() } : {}) });
    },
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
          <div>
            <Label className="mb-2 block">Size</Label>
            <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Rack size">
              {RACK_SIZES.map((s) => (
                <button key={s.key} type="button" role="radio" aria-checked={size === s.key} data-testid={`chip-size-${s.key}`}
                  onClick={() => { setSize(s.key); setDepth(s.depthIn); }}
                  className={cn('min-h-10 rounded-full border px-4 text-sm font-medium', size === s.key ? 'border-primary bg-primary text-primary-foreground' : 'hover:bg-muted')}>
                  {s.label}
                </button>
              ))}
            </div>
          </div>
          <div>
            <Label className="mb-2 block">Depth (inches)</Label>
            <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Rack depth">
              {RACK_DEPTHS.map((d) => (
                <button key={d} type="button" role="radio" aria-checked={depth === d} onClick={() => setDepth(d)} data-testid={`chip-depth-${d}`}
                  className={cn('min-h-9 min-w-11 rounded-md border px-2 text-sm', depth === d ? 'border-primary bg-primary/10 font-semibold text-foreground' : 'text-muted-foreground hover:bg-muted')}>
                  {d}"
                </button>
              ))}
            </div>
          </div>
          <div>
            <Label htmlFor="rb-new-name" className="mb-2 block">Name <span className="font-normal text-muted-foreground">(optional)</span></Label>
            <Input id="rb-new-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Main rack, Theater rack" maxLength={200} data-testid="input-rack-name" />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={() => create.mutate()} disabled={create.isPending} data-testid="button-create-rack">{create.isPending ? 'Creating…' : 'Create rack'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
