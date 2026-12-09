import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ChevronDown, ChevronUp, Inbox } from 'lucide-react';
import { useListDevices } from '@/pages/rackbuilder/api';
import { useToast } from '@/hooks/use-toast';
import { errMessage, httpStatus } from '@/pages/rackbuilder/lib/projects/adapters';
import { trayKey, useLayoutTray, usePlaceFromPlan } from '@/pages/rackbuilder/lib/standards-api';

/** Persistent tray of accepted-plan items the server could not place. Placement is atomic on the server and creates a new version. */
export function LayoutTray({ rackId, version, blocked, onPlaced }: { rackId: string; version: number; blocked: string | null; onPlaced: () => void }) {
  const tray = useLayoutTray(rackId);
  const devices = useListDevices();
  const place = usePlaceFromPlan();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [open, setOpen] = useState(true);
  const [form, setForm] = useState<Record<string, { u: string; q: string }>>({});
  const items = (tray.data ?? []).flatMap((p) => p.unplaced.filter((u) => u.quantity > 0).map((u) => ({ plan: p, u, key: `${p.id}:${u.deviceId}` })));
  if (!items.length) return null;
  const total = items.reduce((n, i) => n + i.u.quantity, 0);
  const dev = (id: string) => devices.data?.find((d) => d.id === id);

  const submit = (planId: string, deviceId: string, key: string, max: number) => {
    const f = form[key] ?? { u: '', q: '1' };
    const uBottom = Math.floor(Number(f.u)); const quantity = Math.min(max, Math.max(1, Math.floor(Number(f.q) || 1)));
    if (!uBottom || uBottom < 1) { toast({ title: 'Enter a bottom U position', variant: 'destructive' }); return; }
    place.mutate({ planId, data: { deviceId, quantity, uBottom, expectedVersion: version } }, {
      onSuccess: (r) => {
        qc.invalidateQueries({ queryKey: trayKey(rackId) });
        setForm((s) => ({ ...s, [key]: { u: '', q: '1' } }));
        toast({ title: `Placed ${quantity} at U${uBottom}`, description: `Saved as v${r.version}.` });
        onPlaced();
      },
      onError: (e) => {
        const st = httpStatus(e);
        if (st === 409) { qc.invalidateQueries({ queryKey: trayKey(rackId) }); onPlaced(); toast({ title: 'The rack changed', description: 'Reloaded the latest version. Try again.', variant: 'destructive' }); }
        else toast({ title: st === 422 ? 'Unsafe position' : 'Not placed', description: errMessage(e), variant: 'destructive' });
      },
    });
  };

  return (
    <div className="border-b bg-card text-[12px]" data-testid="panel-layout-tray">
      <button onClick={() => setOpen((o) => !o)} className="w-full flex items-center gap-2 px-3 py-1.5 hover:bg-muted/60" data-testid="button-toggle-tray">
        <Inbox className="h-3.5 w-3.5 text-[hsl(var(--warn))]" />
        <span className="font-medium">Arrangement tray</span>
        <span className="text-muted-foreground" data-testid="text-tray-total">{total} unit{total === 1 ? '' : 's'} not yet placed</span>
        {open ? <ChevronUp className="ml-auto h-3.5 w-3.5" /> : <ChevronDown className="ml-auto h-3.5 w-3.5" />}
      </button>
      {open && (
        <div className="px-3 pb-2 space-y-1.5 max-h-56 overflow-y-auto">
          {blocked && <p className="text-muted-foreground" data-testid="text-tray-blocked">{blocked}</p>}
          {items.map(({ plan, u, key }) => {
            const d = dev(u.deviceId); const f = form[key] ?? { u: '', q: '1' };
            return (
              <div key={key} className="flex flex-wrap items-center gap-2" data-testid={`row-tray-${key}`}>
                <span className="font-mono tnum w-8">{u.quantity}x</span>
                <span className="font-medium min-w-[140px]">{d ? `${d.manufacturer} ${d.model}` : u.deviceId}{d?.ru != null && <span className="text-muted-foreground font-normal"> {d.ru}U</span>}</span>
                <span className="text-muted-foreground flex-1 min-w-[160px]">{u.reason || 'No reason recorded'}</span>
                <input value={f.q} onChange={(e) => setForm((s) => ({ ...s, [key]: { ...f, q: e.target.value } }))} type="number" min={1} max={u.quantity} aria-label="Quantity" className="h-7 w-14 rounded border bg-background px-1.5 font-mono" data-testid={`input-tray-qty-${key}`} />
                <input value={f.u} onChange={(e) => setForm((s) => ({ ...s, [key]: { ...f, u: e.target.value } }))} type="number" min={1} placeholder="Bottom U" aria-label="Bottom U" className="h-7 w-20 rounded border bg-background px-1.5 font-mono" data-testid={`input-tray-u-${key}`} />
                <button onClick={() => submit(plan.id, u.deviceId, key, u.quantity)} disabled={!!blocked || place.isPending || d?.ru == null} title={d?.ru == null ? 'RU unknown in catalog; cannot place' : blocked ?? 'Place and save a new version'} className="h-7 px-2 rounded-[6px] btn-primary font-medium disabled:opacity-40" data-testid={`button-tray-place-${key}`}>Place</button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
