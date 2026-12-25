// Job settings (LIF-053, LIF-033): the client message schedule (each kind off until an admin switches it on;
// nothing leaves ProTech OS while OUTBOUND_ENABLED is off) and the van sundries checklist template.
import { LoadError } from '@/components/load-error';
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { DisclosureButton } from '@/components/ui/disclosure';
import { Link, useSearch } from 'wouter';
import { FieldStack } from '@/components/ui/field-stack';
import { Button } from '@/components/ui/button';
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
  const checklistFirst = new URLSearchParams(useSearch()).get('section') === 'checklist';
  const { data, error, refetch } = useQuery<SettingsAnswer>({ queryKey: ['/api/lifecycle/settings'] });
  return (
    <div className="mx-auto max-w-4xl">
      <Link href="/settings/jobs" className="mb-1 inline-flex min-h-10 items-center text-sm font-medium text-primary">← Jobs and materials</Link>
      <PageHeader title="Job settings" description="Shared by Clients and Projects. Changes apply across jobs." />
      {error && !data ? <LoadError label="job settings" error={error} retry={() => void refetch()} /> : !data ? <p className="text-sm text-muted-foreground">Loading…</p> : (
        <div className="space-y-6">
          {checklistFirst && <SundriesSettings initial={data.sundries} />}
          <CommsSettings initial={data.comms} canEdit={data.canEditComms} />
          {!checklistFirst && <SundriesSettings initial={data.sundries} />}
        </div>
      )}
    </div>
  );
}

function CommsSettings({ initial, canEdit }: { initial: CommSettings; canEdit: boolean }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [v, setV] = useState(initial);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  useEffect(() => setV(initial), [initial]);
  const save = async () => {
    try {
      await put('/api/lifecycle/settings/comms', v);
      await qc.invalidateQueries({ queryKey: ['/api/lifecycle/settings'] });
      toast({ title: 'Saved' });
    } catch (err) { toast({ title: 'Not saved', description: errorText(err), variant: 'destructive' }); }
  };
  return (
    <section className="min-w-0 overflow-hidden rounded-xl bg-surface ring-1 ring-line/70" data-testid="card-comms-settings">
      <div className="px-4 pb-2 pt-3">
        <h2 className="text-[15px] font-semibold leading-5">Client messages</h2>
        <p className="text-sm text-muted-foreground">
          Switches allow delivery only after an administrator reviews the exact draft on the job. Auto SMS settings and opt-outs still apply. Use the private form under Logins for temporary access.
          {!canEdit && ' Only an admin can change these.'}
          {canEdit && <> <Link href="/settings/communications" className="underline">Communication settings</Link></>}
        </p>
      </div>
      <div className="px-4 pb-3 space-y-4">
        <FieldStack>
          <Label htmlFor="comms-from">Send emails from</Label>
          <Input id="comms-from" value={v.fromEmail} disabled={!canEdit} placeholder="ProTech Audio & Video <hello@example.com>" onChange={(e) => setV({ ...v, fromEmail: e.target.value })} data-testid="input-comms-from" />
        </FieldStack>
        {COMM_KINDS.map((k) => {
          const s = v.kinds[k.key];
          const visible = expanded[k.key] ?? s.enabled;
          const set = (patch: Partial<typeof s>) => setV({ ...v, kinds: { ...v.kinds, [k.key]: { ...s, ...patch } } });
          return (
            <div key={k.key} className="space-y-2 rounded-lg bg-surface-sunk/60 p-3" data-testid={`comm-setting-${k.key}`}>
              <div className="flex items-center justify-between gap-3">
                <DisclosureButton
                  className="min-h-10 flex-1"
                  expanded={visible}
                  onClick={() => setExpanded(prev => ({ ...prev, [k.key]: !visible }))}
                  secondary={`${k.channel === 'sms' ? 'Text' : 'Email'} · ${k.when}`}
                >
                  {k.label}
                </DisclosureButton>
                <Switch checked={s.enabled} disabled={!canEdit} onCheckedChange={(c) => { set({ enabled: c }); setExpanded(prev => ({ ...prev, [k.key]: c })); }} aria-label={`${k.label} on`} data-testid={`switch-comm-${k.key}`} />
              </div>
              {visible && k.channel === 'email' && <Input value={s.subject} disabled={!canEdit} onChange={(e) => set({ subject: e.target.value })} aria-label={`${k.label} subject`} />}
              {visible && <Textarea rows={k.channel === 'email' ? 5 : 3} value={s.body} disabled={!canEdit} onChange={(e) => set({ body: e.target.value })} aria-label={`${k.label} text`} />}
            </div>
          );
        })}
        <p className="text-xs text-muted-foreground">Placeholders: {'{first_name}'} {'{job_name}'} {'{install_date}'} {'{sender_name}'} {'{company_name}'}. The confirmation text uses Auto SMS’s project confirmation template when one is active.</p>
        {canEdit && <Button onClick={save} data-testid="button-save-comms">Save client messages</Button>}
      </div>
    </section>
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
    <section className="min-w-0 overflow-hidden rounded-xl bg-surface ring-1 ring-line/70" data-testid="card-sundries-settings">
      <div className="px-4 pb-2 pt-3">
        <h2 id="sundries-title" className="text-[15px] font-semibold leading-5">Van sundries checklist</h2>
        <p className="text-sm text-muted-foreground">One item per line. My Day shows this list. The field team checks each item before the job is ready.</p>
      </div>
      <div className="px-4 pb-3 space-y-3">
        <Textarea aria-labelledby="sundries-title" rows={10} value={text} onChange={(e) => setText(e.target.value)} data-testid="input-sundries-template" />
        <Button onClick={save} data-testid="button-save-sundries">Save checklist</Button>
      </div>
    </section>
  );
}
