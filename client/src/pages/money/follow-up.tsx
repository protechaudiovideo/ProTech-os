import { ChoiceField } from '@/components/ui/choice-field';
import { useState } from 'react';
import type { FollowUpHold } from '@shared/money';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { FieldStack } from '@/components/ui/field-stack';
import { Label } from '@/components/ui/label';
import { put } from '@/lib/api';
import { longDay, todayYmd, useAct } from './common';

type Props = { subject: 'invoices' | 'milestones'; id: string; hold: FollowUpHold | null; pending?: boolean };
export function FollowUpControl({ subject, id, hold, pending }: Props) {
  const act = useAct();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [through, setThrough] = useState('');
  const [busy, setBusy] = useState(false);
  const today = todayYmd();
  const active = hold?.reason === 'promise' && hold.through && hold.through < today ? null : hold;
  const status = active?.reason === 'promise' ? 'Paused through ' + longDay(active.through) :
    active?.reason === 'reply' ? 'Paused for a client reply' : active?.reason === 'dispute' ? 'Paused for a dispute' : null;
  const save = async () => {
    setBusy(true);
    const ok = await act(() => put('/api/money/' + subject + '/' + id + '/follow-up', {
      hold: reason === 'resume' ? null : { reason, through: reason === 'promise' ? through : null },
    }), 'Reminder settings saved');
    if (ok) setOpen(false);
    setBusy(false);
  };
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm" data-testid="follow-up">
      {status && <span>{status}</span>}
      {pending && <span>Reminders paused while payment clears.</span>}
      <Button variant="outline" size="sm" onClick={() => {
        setReason(active?.reason ?? ''); setThrough(active?.through ?? ''); setOpen(true);
      }}>{active ? 'Manage reminders' : 'Pause reminders'}</Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>Invoice reminders</DialogTitle>
            <DialogDescription>Saving only changes future reminders. Pending payments and payment disputes pause them automatically.</DialogDescription>
          </DialogHeader>
          <FieldStack>
            <Label htmlFor="reminder-reason">Client follow-up</Label>
            <ChoiceField id="reminder-reason" className="w-full" value={reason} onChange={e => setReason(e.target.value)}>
              <option value="">Choose a reason</option>
              <option value="promise">Payment promised</option>
              <option value="reply">Client replied</option>
              <option value="dispute">Dispute</option>
              {active && <option value="resume">Clear this pause</option>}
            </ChoiceField>
          </FieldStack>
          {reason === 'promise' && <FieldStack>
            <Label htmlFor="reminder-date">Pause through</Label>
            <Input type="date" id="reminder-date" min={today} value={through} onChange={e => setThrough(e.target.value)} />
          </FieldStack>}
          <DialogFooter>
            <Button variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
            <Button disabled={busy || !reason || (reason === 'promise' && through < today)} onClick={save}>Save reminders</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
