// Admin → Integrations → Client portal (CLP-001): the email and text switches for sending proposals and change orders
// to clients (both off by default; OUTBOUND_ENABLED must be on too), the send-from address, reminders (off by
// default) and the default messages. Saved changes are audited.
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, CirclePause } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/hooks/use-toast';
import { ApiError, put } from '@/lib/api';

interface Settings {
  emailEnabled: boolean; smsEnabled: boolean; fromEmail: string; fromName: string; replyTo: string;
  remindAfterDays: number | null; remindMax: number; proposalMessage: string; changeOrderMessage: string;
}
interface Resp { settings: Settings; status: { email: { on: boolean; held: string | null }; sms: { on: boolean; held: string | null }; outboundEnabled: boolean } }
const KEY = '/api/client-portal/settings';

export function ClientPortalCard() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { data } = useQuery<Resp>({ queryKey: [KEY] });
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
    <Card className="lg:col-span-2" data-testid="card-client-portal">
      <CardHeader className="pb-3">
        <CardTitle className="flex flex-wrap items-center gap-2 text-base">
          Client portal: sending proposals and change orders
          {live ? <Badge className="gap-1"><CheckCircle2 className="size-3" /> Email on</Badge> : <Badge variant="outline" className="gap-1" data-testid="badge-client-email-held"><CirclePause className="size-3" /> Email held</Badge>}
        </CardTitle>
        <CardDescription>“Send to client” emails (and optionally texts) a private link where the client reviews, chooses options, signs and pays. While a switch is off, sends are recorded as held and nothing leaves; “Copy link” always works.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-5 text-sm md:grid-cols-2">
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-3 rounded-md border p-3">
            <div><p className="font-medium">Email to clients</p><p className="text-xs text-muted-foreground">{data.status.email.held ?? 'Emails go out from the address below.'}</p></div>
            <Switch checked={form.emailEnabled} disabled={saving} onCheckedChange={(v) => void save({ emailEnabled: v })} aria-label="Email to clients on or off" data-testid="switch-client-email" />
          </div>
          <div className="flex items-center justify-between gap-3 rounded-md border p-3">
            <div><p className="font-medium">Texts to clients (Auto SMS)</p><p className="text-xs text-muted-foreground">{data.status.sms.held ?? 'Texts follow Auto SMS’s switch and send mode.'}</p></div>
            <Switch checked={form.smsEnabled} disabled={saving} onCheckedChange={(v) => void save({ smsEnabled: v })} aria-label="Texts to clients on or off" data-testid="switch-client-sms" />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1"><Label htmlFor="cp-from">Send from (verified address)</Label><Input id="cp-from" type="email" value={form.fromEmail} onChange={(e) => set('fromEmail', e.target.value)} placeholder="ben@protechaudiovideo.com" data-testid="input-client-from" /></div>
            <div className="space-y-1"><Label htmlFor="cp-name">From name</Label><Input id="cp-name" value={form.fromName} onChange={(e) => set('fromName', e.target.value)} /></div>
            <div className="space-y-1"><Label htmlFor="cp-reply">Replies go to (optional)</Label><Input id="cp-reply" type="email" value={form.replyTo} onChange={(e) => set('replyTo', e.target.value)} /></div>
            <div className="space-y-1">
              <Label htmlFor="cp-remind">Remind after (days, empty = off)</Label>
              <Input id="cp-remind" inputMode="numeric" value={form.remindAfterDays ?? ''} onChange={(e) => set('remindAfterDays', e.target.value.trim() ? Math.max(1, Math.min(60, Number(e.target.value) || 1)) : null)} data-testid="input-client-remind" />
              <p className="text-xs text-muted-foreground">Up to {form.remindMax} reminders while not accepted.</p>
            </div>
          </div>
        </div>
        <div className="space-y-3">
          <div className="space-y-1"><Label htmlFor="cp-pmsg">Proposal message</Label><Textarea id="cp-pmsg" rows={6} value={form.proposalMessage} onChange={(e) => set('proposalMessage', e.target.value)} /></div>
          <div className="space-y-1"><Label htmlFor="cp-cmsg">Change-order message</Label><Textarea id="cp-cmsg" rows={4} value={form.changeOrderMessage} onChange={(e) => set('changeOrderMessage', e.target.value)} /></div>
          <p className="text-xs text-muted-foreground">{'{firstName}'}, {'{title}'} and {'{number}'} are filled in. The person sending can change the message each time.</p>
        </div>
        <div className="md:col-span-2">
          <Button disabled={saving} onClick={() => void save({ fromEmail: form.fromEmail.trim(), fromName: form.fromName, replyTo: form.replyTo.trim(), remindAfterDays: form.remindAfterDays, proposalMessage: form.proposalMessage, changeOrderMessage: form.changeOrderMessage })} data-testid="button-save-client-portal">Save</Button>
        </div>
      </CardContent>
    </Card>
  );
}
