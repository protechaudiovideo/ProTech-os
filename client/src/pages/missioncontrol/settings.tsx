import { groupedRows } from '@/components/ui/collection-styles';
// Mission Control > Settings (manage only): the TV / wall-screen device links of decision D-30b, which replace the
// app's secret `/k/<token>` link. New in ProTech OS; built in the style of Admin > Bot tokens.
import { LoadError } from '@/components/load-error';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, Plus } from 'lucide-react';
import type { DeviceLinkRow } from '@shared/missioncontrol/api';
import { Button } from '@/components/ui/button';
import { StatusBadge, type StatusTone } from '@/components/ds';
import { FieldStack } from '@/components/ui/field-stack';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { useToast } from '@/hooks/use-toast';
import { ApiError, post } from '@/lib/api';
import { PageHeader } from '../main';

const KEY = ['/api/missioncontrol/devices'];
const STATUS: Record<DeviceLinkRow['status'], { label: string; tone: StatusTone }> = {
  waiting: { label: 'Not opened yet', tone: 'warn' },
  active: { label: 'Signed in', tone: 'ok' },
  revoked: { label: 'Revoked', tone: 'neutral' },
  expired: { label: 'Expired', tone: 'neutral' },
};
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : 'Never');

export default function MissionControlSettings() {
  const qc = useQueryClient();
  const { data, error, refetch } = useQuery<{ devices: DeviceLinkRow[] }>({ queryKey: KEY });
  const [creating, setCreating] = useState(false);
  const [shown, setShown] = useState<{ name: string; url: string } | null>(null);
  const [revoking, setRevoking] = useState<DeviceLinkRow | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: KEY });
  const devices = data?.devices ?? [];

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader
        title="Screens"
        description="A TV or wall screen signs in to Mission Control with its own link. It can open Mission Control and nothing else, stays signed in for 400 days while it is used, and you can revoke it at any time."
        actions={<Button size="sm" onClick={() => setCreating(true)} data-testid="button-new-device"><Plus /> Add a screen</Button>}
      />
      {/* One grouped list: the screen's name over its browser, then Created … by … · Last used …, its status and Revoke. */}
      {error ? <LoadError label="screens" error={error} retry={() => void refetch()} /> : !data ? <p className="text-sm text-muted-foreground">Loading…</p> : devices.length === 0 ? (
        <p className="rounded-xl border border-line bg-surface p-5 text-small text-ink-muted shadow-card" data-testid="text-no-devices">No screens yet.</p>
      ) : (
        <ul className={groupedRows}>
          {devices.map((d) => (
            <li key={d.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5 pl-3.5 pr-2" data-testid={`row-device-${d.id}`}>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  <span className="break-words text-[14px] font-medium leading-[19px] text-ink" data-testid="text-device-name">{d.name}</span>
                  <StatusBadge tone={STATUS[d.status].tone} className="px-1.5 py-px text-[11px]" testId="badge-device-status">{STATUS[d.status].label}</StatusBadge>
                </div>
                <div className="mt-0.5 text-xs text-ink-muted">
                  Created {when(d.createdAt)}{d.createdBy && <> by {d.createdBy}</>}
                  <div>Last used <span data-testid="text-device-last-used">{when(d.lastUsedAt)}</span></div>
                  {d.status === 'waiting' && <div>Pairing link expires {when(d.linkExpiresAt)}</div>}
                  {d.status === 'active' && d.sessionExpiresAt && <div>Session expires {when(d.sessionExpiresAt)}</div>}
                </div>
                {d.userAgent && <div className="truncate text-[11px] text-ink-muted/80">{d.userAgent}</div>}
              </div>
              {(d.status === 'active' || d.status === 'waiting') && (
                <details className="shrink-0">
                  <summary className="cursor-pointer rounded-lg bg-muted px-3 py-3 text-sm font-medium" aria-label={'Screen actions for ' + d.name} data-testid="screen-actions">Actions</summary>
                  <Button variant="outline" size="sm" className="mt-2 min-h-10 text-destructive" onClick={() => setRevoking(d)} data-testid="button-revoke-device">Revoke</Button>
                </details>
              )}
            </li>
          ))}
        </ul>
      )}
      {creating && <NewDeviceDialog onClose={() => setCreating(false)} onCreated={(d) => { setShown(d); void refresh(); }} />}
      <ShowLinkDialog link={shown} onClose={() => setShown(null)} />
      <AlertDialog open={!!revoking} onOpenChange={(v) => !v && setRevoking(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Revoke {revoking?.name}?</AlertDialogTitle>
            <AlertDialogDescription>The screen is signed out at once. To use it again, add it as a new screen.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              data-testid="button-confirm-revoke"
              onClick={() => revoking && void post(`/api/missioncontrol/devices/${revoking.id}/revoke`).then(refresh)}
            >
              Revoke
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function NewDeviceDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (d: { name: string; url: string }) => void }) {
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    try {
      const res = await post<{ name: string; url: string }>('/api/missioncontrol/devices', { name });
      onClose();
      onCreated(res);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not add the screen.');
    }
  }
  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
      <DialogContent>
        <form onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>Add a screen</DialogTitle>
            <DialogDescription>Name it after where it hangs, for example "Office TV".</DialogDescription>
          </DialogHeader>
          <FieldStack className="my-4">
            {error && <p className="text-sm text-destructive">{error}</p>}
            <Label htmlFor="device-name">Name</Label>
            <Input id="device-name" required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} data-testid="input-device-name" />
          </FieldStack>
          <p className="mb-4 text-sm text-ink-muted">Open the link on the display you want to pair. It signs in to Mission Control only. The session lasts up to 400 days and can be revoked here.</p>
          <DialogFooter><Button type="submit" disabled={!name.trim()} data-testid="button-create-device">Create link</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ShowLinkDialog({ link, onClose }: { link: { name: string; url: string } | null; onClose: () => void }) {
  const { toast } = useToast();
  return (
    <Dialog open={!!link} onOpenChange={(v) => !v && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Open this link on {link?.name}</DialogTitle>
          <DialogDescription>It is shown only once, works for one screen, and must be opened within 7 days.</DialogDescription>
        </DialogHeader>
        <div className="flex gap-2">
          <Input readOnly aria-label="Private screen link" value={link?.url ?? ''} onFocus={(e) => e.target.select()} data-testid="input-device-link" />
          <Button variant="outline" size="icon" className="shrink-0" aria-label="Copy" onClick={() => link && navigator.clipboard.writeText(link.url).then(() => toast({ title: 'Copied' }))}><Copy /></Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
