import { useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Check, MessageSquarePlus, Plus, RotateCcw, X } from 'lucide-react';
import {
  getListDeviceRequestsQueryKey, useListDeviceRequests, useListDevices, useResolveDeviceRequest,
  type Device, type DeviceRequest, type DeviceRequestStatus,
} from '@/pages/rackbuilder/api';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DeviceFormDialog } from '@/pages/rackbuilder/components/device-form-dialog';
import { RequestDeviceDialog } from '@/pages/rackbuilder/components/request-device-dialog';
import { useToast } from '@/hooks/use-toast';
import { useMe } from '@/pages/rackbuilder/lib/auth';
import { cn } from '@/lib/utils';

const TABS: (DeviceRequestStatus | 'all')[] = ['open', 'approved', 'rejected', 'all'];
const STATUS_STYLE: Record<DeviceRequestStatus, string> = {
  open: 'bg-[hsl(var(--warn)/.15)] border-[hsl(var(--warn)/.5)]',
  approved: 'bg-[hsl(var(--ok)/.14)] border-[hsl(var(--ok)/.45)]',
  rejected: 'bg-muted border-border text-muted-foreground',
};

export default function RequestsPage() {
  const me = useMe();
  const isAdmin = me.role === 'admin';
  const reqs = useListDeviceRequests();
  const devices = useListDevices();
  const [tab, setTab] = useState<(typeof TABS)[number]>('open');
  const [newOpen, setNewOpen] = useState(false);
  const [resolving, setResolving] = useState<DeviceRequest | null>(null);
  const byId = useMemo(() => new Map((devices.data ?? []).map((d) => [d.id, d])), [devices.data]);
  const rows = useMemo(() => (reqs.data ?? []).filter((r) => tab === 'all' || r.status === tab), [reqs.data, tab]);
  const counts = useMemo(() => {
    const c: Record<string, number> = { open: 0, approved: 0, rejected: 0, all: reqs.data?.length ?? 0 };
    for (const r of reqs.data ?? []) c[r.status]++;
    return c;
  }, [reqs.data]);

  return (
    <div className="max-w-4xl">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="page-eyebrow">Device requests</p>
          <h1 className="page-title mt-1">{isAdmin ? 'What the field needs added' : 'Gear you asked us to add'}</h1>
          <p className="mt-1 text-sm text-muted-foreground">{isAdmin ? 'Approve by linking or creating a library device, or reject with a note.' : 'Requested items become placeable once an admin adds them to the library.'}</p>
        </div>
        {me.role !== 'view' && <button onClick={() => setNewOpen(true)} className="h-9 px-3 rounded-[8px] btn-primary text-[13px] font-medium inline-flex items-center gap-1.5" data-testid="button-new-request">
          <MessageSquarePlus className="h-4 w-4" /> New request
        </button>}
      </div>

      <div className="mt-5 inline-flex rounded-md border bg-card p-0.5" role="tablist">
        {TABS.map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className={cn('h-8 px-3 rounded text-[12.5px] capitalize inline-flex items-center gap-1.5', tab === t ? 'bg-foreground text-background' : 'text-muted-foreground hover:text-foreground')} data-testid={`tab-${t}`}>
            {t} <span className="font-mono text-[10.5px] opacity-70">{counts[t]}</span>
          </button>
        ))}
      </div>

      <div className="mt-3 rounded-lg border bg-card divide-y">
        {reqs.isLoading ? (
          Array.from({ length: 3 }).map((_, i) => <div key={i} className="h-20 px-4 py-3 space-y-2"><div className="h-4 w-60 rounded bg-muted skeleton-shimmer" /><div className="h-3 w-40 rounded bg-muted skeleton-shimmer" /></div>)
        ) : reqs.isError ? (
          <div className="py-12 text-center" role="alert">
            <p className="font-medium">Could not load requests.</p>
            <button onClick={() => reqs.refetch()} className="mt-3 h-9 px-3 rounded-md border text-sm inline-flex items-center gap-1.5 hover:bg-muted" data-testid="button-retry-requests"><RotateCcw className="h-4 w-4" /> Retry</button>
          </div>
        ) : rows.length === 0 ? (
          <div className="py-14 text-center px-6">
            <p className="font-medium">{tab === 'open' ? 'No open requests.' : `No ${tab === 'all' ? '' : tab + ' '}requests.`}</p>
            <p className="text-sm text-muted-foreground mt-1">Cannot find a device in the editor? Request it with its name and rack units.</p>
          </div>
        ) : (
          rows.map((r) => {
            const linked = r.deviceId ? byId.get(r.deviceId) : undefined;
            return (
              <div key={r.id} className="px-4 py-3.5 flex flex-wrap items-start gap-3" data-testid={`row-request-${r.id}`}>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-[14px] font-medium">{r.name}</span>
                    <span className="font-mono text-[11px] rounded bg-muted px-1.5">{r.ru}U</span>
                    <span className={cn('rounded border px-1.5 text-[10.5px] uppercase tracking-wider font-semibold', STATUS_STYLE[r.status])} data-testid={`status-request-${r.id}`}>{r.status}</span>
                  </div>
                  {r.notes && <p className="mt-1 text-[12.5px] text-muted-foreground whitespace-pre-wrap">{r.notes}</p>}
                  {r.status !== 'open' && (
                    <p className="mt-1.5 text-[12px]">
                      {linked ? <>Linked to <b>{linked.manufacturer} {linked.model}</b>. </> : r.deviceId ? <>Linked device {r.deviceId.slice(0, 8)}. </> : null}
                      {r.resolutionNotes && <span className="text-muted-foreground">Admin note: {r.resolutionNotes}</span>}
                    </p>
                  )}
                </div>
                {isAdmin && r.status === 'open' && (
                  <button onClick={() => setResolving(r)} className="h-8 px-2.5 rounded-md border text-[12.5px] font-medium hover:bg-muted" data-testid={`button-resolve-${r.id}`}>Resolve</button>
                )}
              </div>
            );
          })
        )}
      </div>

      <RequestDeviceDialog open={newOpen} onOpenChange={setNewOpen} />
      {isAdmin && <ResolveDialog req={resolving} onClose={() => setResolving(null)} devices={devices.data ?? []} />}
    </div>
  );
}

function ResolveDialog({ req, onClose, devices }: { req: DeviceRequest | null; onClose: () => void; devices: Device[] }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [deviceId, setDeviceId] = useState('');
  const [notes, setNotes] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const resolve = useResolveDeviceRequest();
  const categories = useMemo(() => Array.from(new Set(devices.map((d) => d.category))).sort(), [devices]);
  const manufacturers = useMemo(() => Array.from(new Set(devices.map((d) => d.manufacturer))).sort(), [devices]);
  const seed = useMemo<Partial<Device> | undefined>(() => (req ? { model: req.name, ru: req.ru, notes: req.notes ?? null } : undefined), [req]);

  const act = (status: 'approved' | 'rejected', linkId?: string) => {
    if (!req) return;
    resolve.mutate(
      { id: req.id, data: { status, ...(linkId ? { deviceId: linkId } : {}), ...(notes.trim() ? { resolutionNotes: notes.trim() } : {}) } },
      {
        onSuccess: () => {
          qc.invalidateQueries({ queryKey: getListDeviceRequestsQueryKey() });
          toast({ title: status === 'approved' ? 'Request approved' : 'Request rejected' });
          setDeviceId(''); setNotes(''); onClose();
        },
        onError: (e) => toast({ title: 'Not resolved', description: e.message, variant: 'destructive' }),
      },
    );
  };

  return (
    <>
      <Dialog open={!!req && !createOpen} onOpenChange={(o) => { if (!o) { setDeviceId(''); setNotes(''); onClose(); } }}>
        <DialogContent className="sm:max-w-[480px]">
          <DialogHeader>
            <DialogTitle>Resolve request</DialogTitle>
            <DialogDescription>{req?.name} · {req?.ru}U</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <label className="block">
              <span className="block mb-1 text-[12px] text-muted-foreground">Link to library device (for approval)</span>
              <select value={deviceId} onChange={(e) => setDeviceId(e.target.value)} className="w-full h-9 rounded-md border border-input bg-card px-2 text-[13px]" data-testid="select-resolve-device">
                <option value="">No device linked</option>
                {devices.map((d) => <option key={d.id} value={d.id}>{d.manufacturer} {d.model}{d.ru != null ? ` (${d.ru}U)` : ''}</option>)}
              </select>
            </label>
            <button onClick={() => setCreateOpen(true)} className="text-[12.5px] text-primary font-medium inline-flex items-center gap-1" data-testid="button-create-from-request">
              <Plus className="h-3.5 w-3.5" /> Create a new library device from this request
            </button>
            <label className="block">
              <span className="block mb-1 text-[12px] text-muted-foreground">Note to requester (optional)</span>
              <textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} className="w-full px-2.5 py-2 rounded-md border border-input bg-card text-[13px]" data-testid="input-resolve-notes" />
            </label>
            <div className="flex justify-end gap-2 pt-1">
              <button disabled={resolve.isPending} onClick={() => act('rejected')} className="h-9 px-3 rounded-md border border-destructive/40 text-destructive text-[13px] inline-flex items-center gap-1.5 hover:bg-destructive/10" data-testid="button-reject">
                <X className="h-4 w-4" /> Reject
              </button>
              <button disabled={resolve.isPending} onClick={() => act('approved', deviceId || undefined)} className="h-9 px-3 rounded-[8px] btn-primary text-[13px] font-medium inline-flex items-center gap-1.5 disabled:opacity-60" data-testid="button-approve">
                <Check className="h-4 w-4" /> Approve
              </button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
      <DeviceFormDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        seed={seed}
        categories={categories}
        manufacturers={manufacturers}
        onSaved={(d) => { setDeviceId(d.id); act('approved', d.id); }}
      />
    </>
  );
}
