import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';
// Admin → Integrations → Client portal (CLP-001): the email and text switches for sending proposals and change orders
// to clients (both off by default; OUTBOUND_ENABLED must be on too), the send-from address, reminders (off by
// default) and the default messages. Saved changes are audited.
import { FieldStack } from '@/components/ui/field-stack';
import { Link } from 'wouter';
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, CirclePause } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/hooks/use-toast';
import { ApiError, put } from '@/lib/api';
import { Tag } from '../clean-kit';

interface Settings {
  emailEnabled: boolean; smsEnabled: boolean; fromEmail: string; fromName: string; replyTo: string;
  remindAfterDays: number | null; remindMax: number; proposalMessage: string; changeOrderMessage: string;
}
interface Resp { settings: Settings; status: { email: { on: boolean; held: string | null }; sms: { on: boolean; held: string | null }; outboundEnabled: boolean } }
const KEY = '/api/client-portal/settings';

export function usePortalSettings() {
  return useQuery<Resp>({ queryKey: [KEY] });
}

export function ClientPortalCard() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { data } = usePortalSettings();
  const [form, setForm] = useState<Settings | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => { if (data && !form) setForm(data.settings); }, [data, form]);
  if (!data || !form) return null;

  const save = async (patch: Partial<Settings>) => {
    setSaving(true);
    try {
      const r = await put<Resp>(KEY, patch);
      qc.setQueryData([KEY], r);
      setForm(r.settings);
      toast({ title: 'Saved' });
    } catch (e) {
      toast({ title: 'Not saved', description: e instanceof ApiError ? e.message : 'Please try again.', variant: 'destructive' });
    } finally {
      setSaving(false);
    }
  };
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => setForm((f) => f && { ...f, [k]: v });
  const live = data.status.email.held === null;
  return (
    <section className="min-w-0 overflow-hidden rounded-xl bg-surface ring-1 ring-line/70 lg:col-span-2" data-testid="card-client-portal">
      <div className="px-4 pb-2 pt-3">
        <h2 className="flex flex-wrap items-center gap-1.5 text-[15px] font-semibold leading-5">
          Client portal · Proposals and change orders
          {live ? <Tag tone="good"><CheckCircle2 className="size-3" /> Email on</Tag> : <Tag data-testid="badge-client-email-held"><CirclePause className="size-3" /> Email held</Tag>}
        </h2>
        <p className="mt-0.5 text-[13px] text-muted-foreground">These switches apply to private review links. “Copy link” works with sending off. <Link href="/job-settings?section=messages" className="inline-block py-1 font-semibold text-brand underline">Manage scheduled job messages</Link></p>
      </div>
      <div className="px-4 pb-3 grid gap-3 text-sm md:grid-cols-2">
        <div className="grid gap-3 md:col-span-2 md:grid-cols-2">
          <LayoutRow wrap={false} space="group" className="justify-between rounded-lg bg-surface-sunk/60 p-3">
            <div><p className="font-medium">Email to clients</p><p className="text-xs text-muted-foreground">{data.status.email.held ?? 'Emails go out from the address below.'}</p></div>
            <Switch checked={form.emailEnabled} disabled={saving} onCheckedChange={(v) => void save({ emailEnabled: v })} aria-label="Email to clients on or off" data-testid="switch-client-email" />
          </LayoutRow>
          <LayoutRow wrap={false} space="group" className="justify-between rounded-lg bg-surface-sunk/60 p-3">
            <div><p className="font-medium">Texts to clients (Auto SMS)</p><p className="text-xs text-muted-foreground">{data.status.sms.held ?? 'Delivery also depends on Auto SMS, client opt-outs and the sending mode.'}</p></div>
            <Switch checked={form.smsEnabled} disabled={saving} onCheckedChange={(v) => void save({ smsEnabled: v })} aria-label="Texts to clients on or off" data-testid="switch-client-sms" />
          </LayoutRow>
        </div>
        <LayoutStack>
          <h3 className="text-sm font-semibold">Sender identity</h3>
          <FieldStack><Label htmlFor="cp-from">Send from (verified address)</Label><Input id="cp-from" type="email" value={form.fromEmail} onChange={(e) => set('fromEmail', e.target.value)} placeholder="ben@protechaudiovideo.com" data-testid="input-client-from" /></FieldStack>
          <FieldStack><Label htmlFor="cp-name">From name</Label><Input id="cp-name" value={form.fromName} onChange={(e) => set('fromName', e.target.value)} /></FieldStack>
          <FieldStack><Label htmlFor="cp-reply">Replies go to (optional)</Label><Input id="cp-reply" type="email" value={form.replyTo} onChange={(e) => set('replyTo', e.target.value)} /></FieldStack>
          <FieldStack>
            <Label htmlFor="cp-remind">Internal proposal review (days, blank for off)</Label>
            <Input id="cp-remind" inputMode="numeric" value={form.remindAfterDays ?? ''} onChange={(e) => set('remindAfterDays', e.target.value.trim() ? Math.max(1, Math.min(60, Number(e.target.value) || 1)) : null)} data-testid="input-client-remind" />
            <p className="text-xs text-muted-foreground">Up to {form.remindMax} private checks before the owner records a conversation. No messages are sent automatically.</p>
          </FieldStack>
        </LayoutStack>
        <LayoutStack>
          <FieldStack><Label htmlFor="cp-pmsg">Proposal message</Label><Textarea id="cp-pmsg" rows={6} value={form.proposalMessage} onChange={(e) => set('proposalMessage', e.target.value)} /></FieldStack>
          <FieldStack><Label htmlFor="cp-cmsg">Change-order message</Label><Textarea id="cp-cmsg" rows={4} value={form.changeOrderMessage} onChange={(e) => set('changeOrderMessage', e.target.value)} /></FieldStack>
          <p className="text-xs text-muted-foreground">{'{firstName}'}, {'{title}'} and {'{number}'} are filled in. The person sending can change the message each time.</p>
        </LayoutStack>
        <div className="md:col-span-2">
          <Button disabled={saving} onClick={() => void save({ fromEmail: form.fromEmail.trim(), fromName: form.fromName, replyTo: form.replyTo.trim(), remindAfterDays: form.remindAfterDays, proposalMessage: form.proposalMessage, changeOrderMessage: form.changeOrderMessage })} data-testid="button-save-client-portal">Save</Button>
        </div>
      </div>
    </section>
  );
}
