import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'wouter';
import { COLLECTION_ACTIONS, type CollectionReview, type CollectionSubject } from '@shared/collections';
import { LoadError } from '@/components/load-error';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { FieldStack } from '@/components/ui/field-stack';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useAuth } from '@/hooks/use-auth';
import { post } from '@/lib/api';
import { Pad, rowLink, rows, Section } from '../clean-kit';
import { longDay, useAct, useSeesFinances, usd } from './common';

function useOffice() {
  const { user } = useAuth();
  const finance = useSeesFinances();
  return { enabled: finance && !!user && (user.isAdmin || (user.access.crm ?? 'none') !== 'none'), admin: !!user?.isAdmin };
}

export function CollectionQueue() {
  const { enabled } = useOffice();
  const [all, setAll] = useState(false);
  const { data, error, refetch } = useQuery<{ items: CollectionReview[] }>({ queryKey: ['/api/money/collections'], enabled });
  if (!enabled) return null;
  if (error) return <LoadError label="invoice follow-up" error={error} retry={() => void refetch()} />;
  if (!data?.items.length) return null;
  return (
    <Section title={'Follow-up · ' + data.items.length} testId="collection-queue"
      action={data.items.length > 6 && <Button size="sm" variant="ghost" onClick={() => setAll(!all)}>{all ? 'Show fewer' : 'Show all'}</Button>}>
      <div className={rows}>
        {(all ? data.items : data.items.slice(0, 6)).map(item => (
          <Link key={item.id} className={rowLink} href={item.url}>
            <span className="min-w-0 [overflow-wrap:anywhere]">
              <span className="block font-medium">{item.customer}{item.invoiceNumber && ' · ' + item.invoiceNumber}</span>
              <span className="text-xs text-muted-foreground">{COLLECTION_ACTIONS[item.action]}{item.day > 0 && ' · Day ' + item.day}</span>
            </span>
            <span className="shrink-0 tabular-nums">{usd(item.amountCents)}</span>
          </Link>
        ))}
      </div>
    </Section>
  );
}

const DECISIONS = {
  reviewed: 'Record review',
  sms_permitted: 'Record text permission',
  sms_revoked: 'Remove text permission',
  contact_reviewed: 'Review client contact',
  provider_sent: 'Confirm delivery',
  provider_not_sent: 'Confirm no delivery',
};
type Decision = keyof typeof DECISIONS;
const PROMPTS: Record<Decision, string> = {
  reviewed: 'What did you decide, and who will follow up?',
  sms_permitted: 'When and how did the client agree to invoice texts at this number?',
  sms_revoked: 'Why are you removing permission?',
  contact_reviewed: 'What did the client say? Record any payment promise or dispute using Pause reminders before you clear this hold.',
  provider_sent: 'Where did you verify delivery in the email provider?',
  provider_not_sent: 'Where did you confirm the provider never accepted this email?',
};

export function CollectionPanel({ subject, id }: { subject: CollectionSubject; id: string }) {
  const { enabled, admin } = useOffice();
  const act = useAct();
  const [dialog, setDialog] = useState<{ decision: Decision; plan: CollectionReview } | null>(null);
  const [note, setNote] = useState('');
  const [mobile, setMobile] = useState('');
  const [saving, setSaving] = useState(false);
  const path = '/api/money/' + subject + '/' + id;
  const { data, error, refetch } = useQuery<{ plan: CollectionReview | null; check: { recipient: string | null; startedAt: string; providerId: string | null } | null }>({ queryKey: [path + '/collection-plan'], enabled });
  if (!enabled) return null;
  if (error) return <LoadError label="invoice follow-up" error={error} retry={() => void refetch()} />;
  const plan = data?.plan;
  if (!plan || plan.action === 'waiting') return null;
  const { action, permission, finished } = plan;
  const adminOnly = ['personal', 'owner', 'provider'].includes(action);
  const ordinary = ['personal', 'installation', 'owner', 'weekend', 'dates', 'change_timing', 'final_timing', 'progress_email', 'progress_both'].includes(action);
  const open = (decision: Decision) => { setNote(''); setMobile(''); setDialog({ decision, plan }); };
  const save = async () => {
    if (!dialog) return;
    const { today, level, eventId, contactAt, action: expectedAction } = dialog.plan;
    setSaving(true);
    const ok = await act(() => post(path + '/collection-review', {
      decision: dialog.decision, today, level, eventId, contactAt, expectedAction, note: note.trim(),
      ...(dialog.decision === 'sms_permitted' ? { mobile } : {}),
    }), 'Follow-up updated');
    if (ok) setDialog(null);
    else await refetch();
    setSaving(false);
  };
  return (
    <Section title={finished ? 'Follow-up reviewed' : COLLECTION_ACTIONS[action]} testId="collection-plan"
      action={plan.day > 0 && <span className="text-xs text-muted-foreground">Day {plan.day} past due</span>}>
      <Pad>
        <p>{plan.detail}</p>
        {data?.check && <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
          {data.check.recipient} · {new Date(data.check.startedAt).toLocaleString('en-US', { timeZone: 'America/New_York' })} ET
          {data.check.providerId && ' · ' + data.check.providerId}
        </p>}
        {action === 'reply' && plan.contactAt && <p>Latest contact on {longDay(plan.contactAt)}.</p>}
        {plan.email && <div>
          <div className="mb-1 text-xs font-medium text-muted-foreground">Private email draft</div>
          <p className="whitespace-pre-line [overflow-wrap:anywhere]">{plan.email}</p>
        </div>}
        {plan.text && <div>
          <div className="mb-1 text-xs font-medium text-muted-foreground">Private text draft</div>
          <p className="[overflow-wrap:anywhere]">{plan.text}</p>
        </div>}
        {!finished && action === 'progress_both' && permission !== 'confirmed' &&
          <p className="text-muted-foreground">{permission === 'opted_out' ? 'The client opted out of texts.' :
            permission === 'unavailable' ? 'No client mobile number on file.' : 'Text draft on hold until the client agrees.'}</p>}
        {!finished && adminOnly && !admin && <p className="text-muted-foreground">An administrator needs to review this.</p>}
        <div className="flex flex-wrap items-center gap-2 empty:hidden">
          {!finished && ordinary && (!adminOnly || admin) &&
            <Button size="sm" variant="outline" onClick={() => open('reviewed')} data-testid="button-review-follow-up">{DECISIONS.reviewed}</Button>}
          {!finished && action === 'progress_both' && permission === 'needs_evidence' &&
            <Button size="sm" variant="outline" onClick={() => open('sms_permitted')}>{DECISIONS.sms_permitted}</Button>}
          {permission === 'confirmed' && <Button size="sm" variant="ghost" onClick={() => open('sms_revoked')}>{DECISIONS.sms_revoked}</Button>}
          {action === 'reply' && <Button size="sm" variant="outline" onClick={() => open('contact_reviewed')}>{DECISIONS.contact_reviewed}</Button>}
          {action === 'provider' && admin && <>
            <Button size="sm" variant="outline" onClick={() => open('provider_sent')}>{DECISIONS.provider_sent}</Button>
            <Button size="sm" variant="outline" onClick={() => open('provider_not_sent')}>{DECISIONS.provider_not_sent}</Button>
          </>}
        </div>
      </Pad>
      <Dialog open={!!dialog} onOpenChange={value => { if (!value) setDialog(null); }}>
        {dialog && <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{DECISIONS[dialog.decision]}</DialogTitle>
            <DialogDescription>This saves an office note. No message goes out and the work schedule stays in place.</DialogDescription>
          </DialogHeader>
          {dialog.decision === 'sms_permitted' && <FieldStack>
            <Label htmlFor="permission-mobile">Confirm the client’s mobile number</Label>
            <Input id="permission-mobile" type="tel" value={mobile} onChange={e => setMobile(e.target.value)} maxLength={32} />
          </FieldStack>}
          <FieldStack>
            <Label htmlFor="follow-up-note">{PROMPTS[dialog.decision]}</Label>
            <Textarea id="follow-up-note" value={note} rows={3} maxLength={500} data-testid="input-review-note" onChange={e => setNote(e.target.value)} />
          </FieldStack>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setDialog(null)}>Cancel</Button>
            <Button disabled={saving || note.trim().length < 5 || (dialog.decision === 'sms_permitted' && !mobile.trim())} onClick={save} data-testid="button-save-collection-review">Save review</Button>
          </DialogFooter>
        </DialogContent>}
      </Dialog>
    </Section>
  );
}
