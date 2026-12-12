// Job settings (LIF-053, LIF-033): the client message schedule (each kind off until an admin switches it on;
// nothing leaves ProTech OS while OUTBOUND_ENABLED is off) and the van sundries checklist template.
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/hooks/use-toast';
import { put } from '@/lib/api';
import { PageHeader } from '@/components/page-chrome';
import { COMM_KINDS, type CommSettings } from '@shared/lifecycle';
import { errorText } from './crm/job-lifecycle';

interface SettingsAnswer { comms: CommSettings; sundries: string[]; canEditComms: boolean }

export function JobSettingsPage() {
  const { data } = useQuery<SettingsAnswer>({ queryKey: ['/api/lifecycle/settings'] });
  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title="Job settings" description="Client messages on the job’s schedule, and the van sundries checklist." />
      {!data ? <p className="text-sm text-muted-foreground">Loading…</p> : (
        <div className="space-y-6">
          <CommsSettings initial={data.comms} canEdit={data.canEditComms} />
          <SundriesSettings initial={data.sundries} />
        </div>
      )}
    </div>
  );
}

function CommsSettings({ initial, canEdit }: { initial: CommSettings; canEdit: boolean }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [v, setV] = useState(initial);
  useEffect(() => setV(initial), [initial]);
  const save = async () => {
    try {
      await put('/api/lifecycle/settings/comms', v);
      await qc.invalidateQueries({ queryKey: ['/api/lifecycle/settings'] });
      toast({ title: 'Saved' });
    } catch (err) { toast({ title: 'Not saved', description: errorText(err), variant: 'destructive' }); }
  };
  return (
    <Card data-testid="card-comms-settings">
      <CardHeader className="pb-3">
        <CardTitle className="text-base">Client messages</CardTitle>
        <p className="text-sm text-muted-foreground">
          Prepared on every scheduled job. A message goes out only when its kind is on here <strong>and</strong> sending is switched on for ProTech OS (OUTBOUND_ENABLED). Texts go through Auto SMS (its send mode, opt-outs and the project confirmation template); emails through ProTech OS email.
          {!canEdit && ' Only an admin can change these.'}
        </p>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="space-y-1">
          <Label htmlFor="comms-from">Send emails from</Label>
          <Input id="comms-from" value={v.fromEmail} disabled={!canEdit} placeholder="ProTech Audio & Video <hello@example.com>" onChange={(e) => setV({ ...v, fromEmail: e.target.value })} data-testid="input-comms-from" />
        </div>
        {COMM_KINDS.map((k) => {
          const s = v.kinds[k.key];
          const set = (patch: Partial<typeof s>) => setV({ ...v, kinds: { ...v.kinds, [k.key]: { ...s, ...patch } } });
          return (
            <div key={k.key} className="space-y-2 rounded-md border p-3" data-testid={`comm-setting-${k.key}`}>
              <div className="flex items-center justify-between gap-3">
                <div>
                  <div className="font-medium">{k.label}</div>
                  <div className="text-xs text-muted-foreground">{k.channel === 'sms' ? 'Text' : 'Email'} · {k.when}</div>
                </div>
                <Switch checked={s.enabled} disabled={!canEdit} onCheckedChange={(c) => set({ enabled: c })} aria-label={`${k.label} on`} data-testid={`switch-comm-${k.key}`} />
              </div>
              {k.channel === 'email' && <Input value={s.subject} disabled={!canEdit} onChange={(e) => set({ subject: e.target.value })} aria-label={`${k.label} subject`} />}
              <Textarea rows={k.channel === 'email' ? 5 : 3} value={s.body} disabled={!canEdit} onChange={(e) => set({ body: e.target.value })} aria-label={`${k.label} text`} />
            </div>
          );
        })}
        <p className="text-xs text-muted-foreground">Placeholders: {'{first_name}'} {'{job_name}'} {'{install_date}'} {'{sender_name}'} {'{company_name}'}. The confirmation text uses Auto SMS’s project confirmation template when one is active.</p>
        {canEdit && <Button onClick={save} data-testid="button-save-comms">Save client messages</Button>}
      </CardContent>
    </Card>
  );
}

function SundriesSettings({ initial }: { initial: string[] }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [text, setText] = useState(initial.join('\n'));
  useEffect(() => setText(initial.join('\n')), [initial]);
  const save = async () => {
    try {
      await put('/api/lifecycle/settings/sundries', { items: text.split('\n').map((s) => s.trim()).filter(Boolean) });
      await qc.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith('/api/lifecycle') });
      toast({ title: 'Saved' });
    } catch (err) { toast({ title: 'Not saved', description: errorText(err), variant: 'destructive' }); }
  };
  return (
    <Card data-testid="card-sundries-settings">
      <CardHeader className="pb-3">
        <CardTitle className="text-base">Van sundries checklist</CardTitle>
        <p className="text-sm text-muted-foreground">One item per line. Every job’s readiness check ticks these before “Ready”.</p>
      </CardHeader>
      <CardContent className="space-y-3">
        <Textarea rows={10} value={text} onChange={(e) => setText(e.target.value)} data-testid="input-sundries-template" />
        <Button onClick={save} data-testid="button-save-sundries">Save checklist</Button>
      </CardContent>
    </Card>
  );
}
