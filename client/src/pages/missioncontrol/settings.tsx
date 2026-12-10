// Mission Control > Settings (manage only): the TV / wall-screen device links of decision D-30b, which replace the
// app's secret `/k/<token>` link. New in ProTech OS; built in the style of Admin > Bot tokens.
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, Plus } from 'lucide-react';
import type { DeviceLinkRow } from '@shared/missioncontrol/api';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { useToast } from '@/hooks/use-toast';
import { ApiError, post } from '@/lib/api';
import { PageHeader } from '../main';

const KEY = ['/api/missioncontrol/devices'];
const STATUS: Record<DeviceLinkRow['status'], { label: string; variant: 'default' | 'secondary' | 'outline' | 'destructive' }> = {
  waiting: { label: 'Not opened yet', variant: 'outline' },
  active: { label: 'Signed in', variant: 'default' },
  revoked: { label: 'Revoked', variant: 'secondary' },
  expired: { label: 'Expired', variant: 'secondary' },
};
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : 'Never');

export default function MissionControlSettings() {
  const qc = useQueryClient();
  const { data } = useQuery<{ devices: DeviceLinkRow[] }>({ queryKey: KEY });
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
        actions={<Button onClick={() => setCreating(true)} data-testid="button-new-device"><Plus /> Add a screen</Button>}
      />
      <Card>
        <CardContent className="p-0">
          {devices.length === 0 ? (
            <p className="p-6 text-sm text-muted-foreground" data-testid="text-no-devices">No screens yet.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow><TableHead>Screen</TableHead><TableHead>Created</TableHead><TableHead>Last used</TableHead><TableHead>Status</TableHead><TableHead /></TableRow>
              </TableHeader>
              <TableBody>
                {devices.map((d) => (
                  <TableRow key={d.id} data-testid={`row-device-${d.id}`}>
                    <TableCell>
                      <div className="font-medium" data-testid="text-device-name">{d.name}</div>
                      {d.userAgent && <div className="max-w-xs truncate text-xs text-muted-foreground">{d.userAgent}</div>}
                    </TableCell>
                    <TableCell className="text-sm">
                      <div>{when(d.createdAt)}</div>
                      {d.createdBy && <div className="text-xs text-muted-foreground">by {d.createdBy}</div>}
                    </TableCell>
                    <TableCell className="text-sm text-muted-foreground" data-testid="text-device-last-used">{when(d.lastUsedAt)}</TableCell>
                    <TableCell><Badge variant={STATUS[d.status].variant} data-testid="badge-device-status">{STATUS[d.status].label}</Badge></TableCell>
                    <TableCell className="text-right">
                      {(d.status === 'active' || d.status === 'waiting') && (
                        <Button variant="outline" size="sm" onClick={() => setRevoking(d)} data-testid="button-revoke-device">Revoke</Button>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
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
          <div className="my-4 space-y-1.5">
            {error && <p className="text-sm text-destructive">{error}</p>}
            <Label htmlFor="device-name">Name</Label>
            <Input id="device-name" required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} data-testid="input-device-name" />
          </div>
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
          <Input readOnly value={link?.url ?? ''} className="font-mono" onFocus={(e) => e.target.select()} data-testid="input-device-link" />
          <Button variant="outline" size="icon" aria-label="Copy" onClick={() => link && navigator.clipboard.writeText(link.url).then(() => toast({ title: 'Copied' }))}><Copy /></Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
