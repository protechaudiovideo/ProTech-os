import { useEffect, useState } from 'react';
import { BadgeCheck, ExternalLink, RotateCcw, ShieldAlert } from 'lucide-react';
import type { Device } from '@/pages/rackbuilder/api';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useToast } from '@/hooks/use-toast';
import { errMessage, fmtWhen } from '@/pages/rackbuilder/lib/projects/adapters';
import { evidenceActor, useAddEvidence, useEvidence } from '@/pages/rackbuilder/lib/standards-api';

const field = 'h-9 w-full rounded-md border border-input bg-background px-2 text-[13px] outline-none focus:ring-2 focus:ring-ring/40';
const today = () => new Date().toISOString().slice(0, 10);

/** Spec verification is an admin act backed by a cited source. Nothing here is AI-verified. */
export function EvidenceDialog({ device, isAdmin, onOpenChange }: { device: Device | null; isAdmin: boolean; onOpenChange: (o: boolean) => void }) {
  const q = useEvidence(device?.id);
  const add = useAddEvidence(device?.id ?? '');
  const { toast } = useToast();
  const [url, setUrl] = useState('');
  const [date, setDate] = useState(today());
  const [notes, setNotes] = useState('');
  const [verified, setVerified] = useState(true);
  const [confirm, setConfirm] = useState(false);
  useEffect(() => { if (device) { setUrl(''); setDate(today()); setNotes(''); setVerified(true); setConfirm(false); } }, [device]);
  const validUrl = /^https?:\/\/\S+$/.test(url.trim());
  const submit = () => add.mutate({ sourceUrl: url.trim(), checkedAt: new Date(date).toISOString(), notes: notes.trim() || undefined, verified }, {
    onSuccess: () => { toast({ title: verified ? 'Marked verified' : 'Marked unverified', description: 'Evidence recorded in the audit trail.' }); setUrl(''); setNotes(''); setConfirm(false); },
    onError: (e) => toast({ title: 'Not recorded', description: errMessage(e), variant: 'destructive' }),
  });
  return (
    <Dialog open={!!device} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">{device?.verified ? <BadgeCheck className="h-4 w-4 text-[hsl(var(--ok))]" /> : <ShieldAlert className="h-4 w-4 text-muted-foreground" />}Verification evidence</DialogTitle>
          <DialogDescription>{device?.manufacturer} {device?.model}. Specs count as verified only when an admin checks them against a cited source.</DialogDescription>
        </DialogHeader>
        {isAdmin && (
          <div className="rounded-lg border p-3 space-y-2.5" data-testid="form-evidence">
            <label className="block text-[12px] font-medium space-y-1"><span>Source URL (manufacturer spec sheet)</span><input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://" className={field} data-testid="input-evidence-url" /></label>
            <div className="grid grid-cols-2 gap-2">
              <label className="text-[12px] font-medium space-y-1"><span>Checked on</span><input type="date" value={date} max={today()} onChange={(e) => setDate(e.target.value)} className={field} data-testid="input-evidence-date" /></label>
              <label className="text-[12px] font-medium space-y-1"><span>Result</span>
                <select value={verified ? 'y' : 'n'} onChange={(e) => setVerified(e.target.value === 'y')} className={field} data-testid="select-evidence-result"><option value="y">Specs match source</option><option value="n">Mismatch / unverify</option></select>
              </label>
            </div>
            <label className="block text-[12px] font-medium space-y-1"><span>Notes</span><textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} className={`${field} h-auto py-2`} data-testid="input-evidence-notes" /></label>
            <label className="text-[12.5px] flex items-start gap-2"><input type="checkbox" className="mt-0.5" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} data-testid="checkbox-evidence-confirm" /> I personally compared RU, depth, power and weight against this source.</label>
            <div className="flex justify-end"><button onClick={submit} disabled={!validUrl || !date || !confirm || add.isPending} className="h-9 px-3 rounded-[8px] btn-primary text-[13px] font-medium disabled:opacity-50" data-testid="button-submit-evidence">{add.isPending ? 'Recording' : 'Record evidence'}</button></div>
          </div>
        )}
        <div>
          <p className="text-[11px] uppercase tracking-[0.1em] font-semibold text-muted-foreground mb-2">History</p>
          {q.isLoading ? <div className="space-y-2">{[0, 1].map((i) => <div key={i} className="h-12 rounded bg-muted skeleton-shimmer" />)}</div>
            : q.isError ? <div role="alert" className="text-[13px]">History did not load. <button onClick={() => q.refetch()} className="text-primary inline-flex items-center gap-1" data-testid="button-retry-evidence"><RotateCcw className="h-3 w-3" /> Retry</button></div>
            : (q.data ?? []).length === 0 ? <p className="text-[13px] text-muted-foreground empty-state px-3 py-5 text-center">No evidence on record. Treat these specs as unverified.</p>
            : (
              <ul className="divide-y rounded-lg border">
                {q.data!.map((ev) => (
                  <li key={ev.id} className="px-3 py-2 text-[12.5px]" data-testid={`row-evidence-${ev.id}`}>
                    <div className="flex items-center gap-2">
                      <span className={`font-semibold ${ev.verified ? 'text-[hsl(var(--ok))]' : 'text-[hsl(var(--warn))]'}`}>{ev.verified ? 'Verified' : 'Unverified'}</span>
                      <span className="text-muted-foreground">checked {fmtWhen(ev.checkedAt)}{evidenceActor(ev) ? ` by ${evidenceActor(ev)}` : ''}</span>
                    </div>
                    <a href={ev.sourceUrl} target="_blank" rel="noreferrer" className="text-primary inline-flex items-center gap-1 break-all" data-testid={`link-evidence-${ev.id}`}>{ev.sourceUrl} <ExternalLink className="h-3 w-3 shrink-0" /></a>
                    {ev.notes && <p className="text-muted-foreground mt-0.5">{ev.notes}</p>}
                  </li>
                ))}
              </ul>
            )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
