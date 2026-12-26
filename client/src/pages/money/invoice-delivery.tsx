import { ChoiceField } from '@/components/ui/choice-field';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { FieldStack } from '@/components/ui/field-stack';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { post } from '@/lib/api';
import { useAct, usd } from './common';

export type Delivery = {
  attemptId: string | null; recipient: string | null; startedAt: string | null; providerId: string | null;
  today: string; earliest: string;
};

type Props = { id: string; number: string; delivery: Delivery; balance: number; email: string | null; review: boolean };

export function InvoiceDelivery({ id, number, delivery, balance, email, review }: Props) {
  const act = useAct();
  const [dialog, setDialog] = useState<{ snapshot: Delivery; recipient: string | null; amount: number } | null>(null);
  const [outcome, setOutcome] = useState('');
  const [when, setWhen] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const open = () => {
    setOutcome(''); setNote(''); setWhen('');
    setDialog({ snapshot: delivery, recipient: email, amount: balance });
  };
  const save = async () => {
    if (!dialog) return;
    const data = { attemptId: dialog.snapshot.attemptId, note: note.trim() };
    const path = '/api/money/invoices/' + id;
    setBusy(true);
    const ok = review
      ? await act(() => post(path + '/delivery-review', { ...data, outcome, deliveredOn: outcome === 'sent' ? when : null }), 'Delivery review saved')
      : await act(() => post(path + '/resend', { ...data, recipient: dialog.recipient, balanceCents: dialog.amount }), 'Check the delivery status on this invoice');
    setBusy(false);
    if (ok) setDialog(null);
  };
  return (
    <>
      <Button size="sm" variant={review ? 'outline' : 'ghost'} onClick={open}
        data-testid={review ? 'button-verify-delivery' : 'button-resend-invoice'}>
        {review ? 'Verify delivery' : 'Send another copy'}
      </Button>
      <Dialog open={!!dialog} onOpenChange={v => { if (!v && !busy) setDialog(null); }}>
        {dialog && <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{review ? 'Verify delivery of ' : 'Send another copy of '}{number}</DialogTitle>
            <DialogDescription className="[overflow-wrap:anywhere]">
              {review ? 'Check the email provider first. Recording the result will not send a message.'
                : 'This emails the existing invoice with its payment link to ' + dialog.recipient + '. The balance is ' + usd(dialog.amount) + '.'}
            </DialogDescription>
          </DialogHeader>
          {review && <>
            <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
              {dialog.snapshot.recipient ?? 'Check the original recipient in the email provider.'}
              {dialog.snapshot.startedAt && ' · ' + new Date(dialog.snapshot.startedAt).toLocaleString('en-US', { timeZone: 'America/New_York' }) + ' ET'}
              {dialog.snapshot.providerId && ' · ' + dialog.snapshot.providerId}
            </p>
            <FieldStack>
              <Label htmlFor="delivery-outcome">What did the provider confirm?</Label>
              <ChoiceField className="w-full" id="delivery-outcome" value={outcome} onChange={e => setOutcome(e.target.value)}>
                <option value="">Choose a result</option>
                <option value="sent">The message was sent</option>
                <option value="not_sent">The provider never accepted it</option>
              </ChoiceField>
            </FieldStack>
            {outcome === 'sent' && <FieldStack>
              <Label htmlFor="delivery-date">Date sent</Label>
              <Input type="date" id="delivery-date" min={dialog.snapshot.earliest} max={dialog.snapshot.today}
                value={when} onChange={e => setWhen(e.target.value)} />
            </FieldStack>}
          </>}
          <FieldStack>
            <Label htmlFor="delivery-note">{review ? 'Where did you verify this?' : 'Why is another copy needed?'}</Label>
            <Textarea rows={3} id="delivery-note" maxLength={500} value={note} onChange={e => setNote(e.target.value)} />
          </FieldStack>
          <DialogFooter>
            <Button variant="ghost" disabled={busy} onClick={() => setDialog(null)}>Cancel</Button>
            <Button data-testid="button-save-delivery" onClick={save} disabled={busy || note.trim().length < 5 ||
              (review && (!outcome || (outcome === 'sent' && (!when || when < dialog.snapshot.earliest || when > dialog.snapshot.today))))}>
              {review ? 'Save review' : 'Email another copy'}
            </Button>
          </DialogFooter>
        </DialogContent>}
      </Dialog>
    </>
  );
}
