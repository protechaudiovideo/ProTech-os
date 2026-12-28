// "Send to client" for proposals and change orders (client portal, CLP-010..014): pick who gets it (the customer's
// email and mobile, and each contact's), the message in Ben's words, then Send (email and/or text, held while
// switched off) or Copy link (always works). The status line shows sent, opened, views and accepted.
import { formatPhone } from '@shared/phone';
import { useEffect, useState } from 'react';
import { deliveryRecipient, type DeliveryReview } from '@shared/client-delivery';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Copy, Eye, Mail, MessageSquare, PauseCircle, Send } from 'lucide-react';
import { StatusBadge } from '@/components/ds/status-badge';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { FieldStack } from '@/components/ui/field-stack';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { ApiError, get, post } from '@/lib/api';

export type SendKind = 'proposals' | 'change-orders';

export interface ClientDocStatus {
  firstSentAt: string | null; lastSentAt: string | null; firstViewedAt: string | null; lastViewedAt: string | null; viewCount: number;
  remindersSent: number; signedAt: string | null; signerName: string | null; acceptedAt: string | null; declinedAt: string | null; declineReason: string | null; paidAt: string | null;
}
export interface SendRow { id: string; channel: string; recipient: string | null; status: string; detail: string | null; reminder: boolean; createdAt: string }
export interface SendStatus {
  canRelease?: boolean;
  reviews?: DeliveryReview[];
  document: ClientDocStatus | null;
  sends: SendRow[];
  link: string | null;
  recipients: Array<{ name: string; email: string | null; phone: string | null; primary: boolean }>;
  channels: { email: { on: boolean; held: string | null }; sms: { on: boolean; held: string | null }; outboundEnabled: boolean };
  defaultMessage: string;
}

export const sendStatusKey = (kind: SendKind, id: string) => [`/api/client-portal/${kind}/${id}`];
export function useSendStatus(kind: SendKind, id: string, enabled = true) {
  // An explicit fetcher: Proposals has its own query client without the shell's default one.
  return useQuery<SendStatus>({ queryKey: sendStatusKey(kind, id), queryFn: () => get<SendStatus>(sendStatusKey(kind, id)[0]!), enabled, refetchInterval: 30_000 });
}

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');

/** Sent · Opened · N views · Accepted, and the last few sends (held ones say why). */
export function SendStatusLine({ status, testId = 'client-send-status' }: { status: SendStatus | undefined; testId?: string }) {
  const d = status?.document;
  if (!d) return null;
  const last = status!.sends.filter((s) => s.channel !== 'link').slice(0, 3);
  return (
    <div className="space-y-2 text-sm" data-testid={testId}>
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge variant="secondary" className="gap-1"><Send className="size-3" /> {d.lastSentAt ? `Last sent ${when(d.lastSentAt)}` : 'Link ready · No confirmed send'}</Badge>
        {d.firstViewedAt ? <Badge variant="secondary" className="gap-1" data-testid="badge-opened"><Eye className="size-3" /> Opened {when(d.firstViewedAt)} · {d.viewCount} view{d.viewCount === 1 ? '' : 's'}</Badge> : <Badge variant="outline">Not opened yet</Badge>}
        {d.acceptedAt && <Badge className="gap-1" data-testid="badge-accepted"><CheckCircle2 className="size-3" /> Accepted{d.signerName ? ` by ${d.signerName}` : ''}</Badge>}
        {d.declinedAt && <Badge variant="destructive">Declined</Badge>}
        {d.paidAt && <StatusBadge tone="ok" dot={false}>Paid</StatusBadge>}
        {d.remindersSent > 0 && <Badge variant="outline">{d.remindersSent} reminder{d.remindersSent === 1 ? '' : 's'}</Badge>}
      </div>
      {d.declineReason && <p className="text-muted-foreground">Client’s reason: “{d.declineReason}”</p>}
      {last.length > 0 && (
        <ul className="space-y-1 text-xs text-muted-foreground" data-testid="list-sends">
          {last.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center gap-1.5">
              {s.channel === 'email' ? <Mail className="size-3" /> : <MessageSquare className="size-3" />}
              <span>{s.reminder ? 'Reminder ' : ''}{s.channel === 'email' ? 'Email' : 'Text'} to {s.channel === 'sms' ? formatPhone(s.recipient) : s.recipient}</span>
              {s.status === 'held' ? <StatusBadge tone="warn" dot={false} testId="badge-held"><PauseCircle className="size-3" /> Held</StatusBadge> : <Badge variant={s.status === 'sent' ? 'secondary' : 'outline'}>{s.status}</Badge>}
              {s.detail && s.status !== 'sent' && <span className="w-full pl-4">{s.detail}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function SendToClientDialog({ kind, id, open, onOpenChange, title }: { kind: SendKind; id: string; open: boolean; onOpenChange: (o: boolean) => void; title: string }) {
  const qc = useQueryClient();
  const { data } = useSendStatus(kind, id, open);
  const [emails, setEmails] = useState<string[]>([]);
  const [phones, setPhones] = useState<string[]>([]);
  const [extra, setExtra] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState<null | 'send' | 'link' | 'check'>(null);
  const [reviewed, setReviewed] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [link, setLink] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !data) return;
    const first = data.recipients[0];
    setEmails(first?.email ? [first.email] : []);
    setPhones([]);
    setExtra('');
    setReviewed([]);
    setMessage(data.defaultMessage);
    setLink(null);
    setError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, !!data, id, kind]);

  const toggle = (list: string[], set: (v: string[]) => void, v: string) => set(list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  const all = [...emails, ...(extra.trim() ? [extra.trim()] : [])];
  const reviews = (data?.reviews ?? []).filter(r => (r.channel === 'sms' ? phones : all)
    .some(value => deliveryRecipient(r.channel, value) === r.recipient));
  const blocked = reviews.some(r => r.blocked || !reviewed.includes(r.id));
  const check = async (attemptId: string) => {
    setBusy('check');
    setError(null);
    try {
      await post(`/api/client-portal/${kind}/${id}/check-delivery`, { attemptId });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'No receipt was confirmed. Keep this message on hold.');
    } finally {
      await qc.invalidateQueries({ queryKey: sendStatusKey(kind, id) });
      setBusy(null);
    }
  };
  const act = async (mode: 'send' | 'link') => {
    setBusy(mode);
    setError(null);
    try {
      const r = await post<{ url: string; sends: SendRow[] }>(`/api/client-portal/${kind}/${id}/${mode}`, mode === 'send'
        ? { emails: all, phones, message, reviewed: reviews.filter(r => reviewed.includes(r.id)).map(r => r.id) } : {});
      await qc.invalidateQueries({ queryKey: sendStatusKey(kind, id) });
      await qc.invalidateQueries();
      if (mode === 'link') {
        setLink(r.url);
        await navigator.clipboard?.writeText(r.url).catch(() => undefined);
      } else onOpenChange(false);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'This could not be sent.');
      await qc.invalidateQueries({ queryKey: sendStatusKey(kind, id) });
    } finally {
      setBusy(null);
    }
  };

  const ch = data?.channels;
  const emailHold = all.length ? ch?.email.held : null;
  const textHold = phones.length ? ch?.sms.held : null;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92svh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Send to the client</DialogTitle>
          <DialogDescription>{title}. They get a private link where they can review it, accept, sign and pay.</DialogDescription>
        </DialogHeader>
        {!data ? <p className="text-sm text-muted-foreground">Loading…</p> : (
          <div className="space-y-3 text-sm">
            {(emailHold || textHold) && (
              <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-amber-900 dark:bg-amber-950/30 dark:text-amber-200" data-testid="text-held-warning">
                {emailHold && <p>{emailHold.replace(' Nothing was sent.', '')}</p>}
                {textHold && <p>{textHold.replace(' Nothing was sent.', '')}</p>}
                {!reviews.length && <p className="mt-1">Requests on a paused channel are recorded as held.</p>}
              </div>
            )}
            <FieldStack role="group" aria-labelledby="send-recipients">
              <span id="send-recipients" className="font-medium leading-4">Who gets it</span>
              {!data.recipients.length && <p className="text-muted-foreground">This customer has no email or mobile number yet.</p>}
              {data.recipients.map((r, n) => (
                <div key={n} className="min-w-0 rounded-md border p-2 [overflow-wrap:anywhere]">
                  <p className="font-medium">{r.name}</p>
                  <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
                    {r.email && <label className="flex min-h-10 items-center gap-2"><Checkbox checked={emails.includes(r.email)} onCheckedChange={() => toggle(emails, setEmails, r.email!)} data-testid={`check-email-${n}`} /> <Mail className="size-3.5 shrink-0" /> <span>{r.email}</span></label>}
                    {r.phone && <label className="flex min-h-10 items-center gap-2"><Checkbox checked={phones.includes(r.phone)} onCheckedChange={() => toggle(phones, setPhones, r.phone!)} data-testid={`check-phone-${n}`} /> <MessageSquare className="size-3.5" /> Text {formatPhone(r.phone)}</label>}
                  </div>
                </div>
              ))}
              <Input type="email" aria-label="Another email address (optional)" placeholder="Another email address (optional)"
                value={extra} onChange={(e) => setExtra(e.target.value)} data-testid="input-extra-email" />
            </FieldStack>
            <FieldStack>
              <Label htmlFor="send-message">Message</Label>
              <Textarea id="send-message" rows={reviews.length ? 4 : 8} aria-describedby="send-message-help" value={message}
                onChange={(e) => { setMessage(e.target.value); setReviewed([]); }} data-testid="input-send-message" />
              <p id="send-message-help" className="text-xs text-muted-foreground">{'{firstName}'} and {'{title}'} are filled in for you. The link goes under the message.</p>
            </FieldStack>
            {reviews.map(r => (
              <div key={r.id} className="space-y-2 rounded-md border p-3 text-sm [overflow-wrap:anywhere]">
                <p className="font-medium">{r.channel === 'sms' ? 'Text' : 'Email'} to {r.channel === 'sms' ? formatPhone(r.recipient) : r.recipient}</p>
                {r.blocked ? (
                  <>
                    <p>{r.status === 'queued' ? 'Waiting for approval in Auto SMS.' : 'The last attempt has no confirmed result.'} Do not send another copy.</p>
                    {r.canCheck
                      ? <Button type="button" variant="outline" disabled={!!busy} onClick={() => void check(r.id)} data-testid="check-delivery">Check delivery</Button>
                      : <p className="text-muted-foreground">Check the provider’s message history. Resending is on hold.</p>}
                  </>
                ) : (
                  <label className="flex min-h-10 items-center gap-2">
                    <Checkbox checked={reviewed.includes(r.id)} onCheckedChange={() => toggle(reviewed, setReviewed, r.id)} data-testid="review-resend" />
                    <span>The provider {r.status === 'sent' ? 'accepted' : 'rejected'} the message on {when(r.createdAt)}. Send another copy.</span>
                  </label>
                )}
              </div>
            ))}
            {link && (
              <div className="rounded-md border bg-muted/50 p-2" data-testid="box-portal-link">
                <p className="mb-1 text-xs text-muted-foreground">Copied. Send this link yourself:</p>
                <code className="block break-all text-xs" data-testid="text-portal-link">{link}</code>
              </div>
            )}
            {error && <p className="text-destructive" role="alert">{error}</p>}
          </div>
        )}
        <DialogFooter className="gap-2 sm:gap-2">
          <Button variant="outline" disabled={!!busy || !data} onClick={() => void act('link')} data-testid="button-copy-portal-link"><Copy /> Copy link</Button>
          <Button disabled={!!busy || !data || blocked || (!emails.length && !phones.length && !extra.trim())} onClick={() => void act('send')} data-testid="button-send-client"><Send /> {busy === 'send' ? 'Sending…' : reviews.length ? 'Send again' : 'Send'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
