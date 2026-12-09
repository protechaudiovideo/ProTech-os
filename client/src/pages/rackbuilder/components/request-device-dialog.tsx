import { useEffect, useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { getListDeviceRequestsQueryKey, useCreateDeviceRequest } from '@/pages/rackbuilder/api';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useToast } from '@/hooks/use-toast';

const inputCls = 'w-full h-9 px-2.5 rounded-md border border-input bg-card text-[13px] outline-none focus:ring-2 focus:ring-ring/40';

export function RequestDeviceDialog({ open, onOpenChange, initialName }: { open: boolean; onOpenChange: (o: boolean) => void; initialName?: string }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [name, setName] = useState('');
  const [ru, setRu] = useState('1');
  const [notes, setNotes] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const create = useCreateDeviceRequest();

  useEffect(() => {
    if (open) { setName(initialName ?? ''); setRu('1'); setNotes(''); setErr(null); }
  }, [open, initialName]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const ruN = Number(ru);
    if (!name.trim()) return setErr('Give the device a name, ideally manufacturer and model.');
    if (ru.trim() === '' || !Number.isInteger(ruN) || ruN < 0) return setErr('RU must be a whole number, 0 or more.');
    setErr(null);
    create.mutate(
      { data: { name: name.trim(), ru: ruN, ...(notes.trim() ? { notes: notes.trim() } : {}) } },
      {
        onSuccess: () => {
          qc.invalidateQueries({ queryKey: getListDeviceRequestsQueryKey() });
          toast({ title: 'Request sent', description: 'An admin will add it to the library or reply on the Requests page.' });
          onOpenChange(false);
        },
        onError: (e) => setErr(e.message || 'Request failed'),
      },
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[440px]">
        <DialogHeader>
          <DialogTitle>Request an unlisted device</DialogTitle>
          <DialogDescription>It will not appear on the rack until an admin adds it to the ProTech library.</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-3">
          <label className="block">
            <span className="block mb-1 text-[12px] text-muted-foreground">Device name</span>
            <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Manufacturer and model" className={inputCls} data-testid="input-request-name" />
          </label>
          <label className="block">
            <span className="block mb-1 text-[12px] text-muted-foreground">Rack units (RU)</span>
            <input type="number" min={0} step={1} inputMode="numeric" value={ru} onChange={(e) => setRu(e.target.value)} className={`${inputCls} font-mono w-28`} data-testid="input-request-ru" />
          </label>
          <label className="block">
            <span className="block mb-1 text-[12px] text-muted-foreground">Notes (optional)</span>
            <textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={3} placeholder="Link, depth, job it is for" className={`${inputCls} h-auto py-2`} data-testid="input-request-notes" />
          </label>
          {err && <p className="text-[12px] text-destructive" role="alert">{err}</p>}
          <div className="flex justify-end gap-2 pt-1">
            <button type="button" onClick={() => onOpenChange(false)} className="h-9 px-3 rounded-md border text-[13px] hover:bg-muted" data-testid="button-request-cancel">Cancel</button>
            <button type="submit" disabled={create.isPending} className="h-9 px-3 rounded-md bg-primary text-primary-foreground text-[13px] font-medium disabled:opacity-60" data-testid="button-request-submit">
              {create.isPending ? 'Sending' : 'Send request'}
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
