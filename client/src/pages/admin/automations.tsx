import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';
// Admin → Automations (docs/features/automations.md, AUT-001..AUT-005): every rule as "When … → then …" with its
// on/off switch, its timing numbers (stored once in the business rules' order timing; edited here or there), when it
// last ran or fired, and what it did recently. Admins switch rules; project managers can read the page. The server
// decides who may do what; this page only shows what it is given.
import { FieldStack } from '@/components/ui/field-stack';
import { DisclosureSummary } from '@/components/ui/disclosure';
import { LoadError } from '@/components/load-error';
import { useState } from 'react';
import { Link } from 'wouter';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, CircleAlert, Send } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { useToast } from '@/hooks/use-toast';
import { useAuth } from '@/hooks/use-auth';
import { ApiError, put } from '@/lib/api';
import { FIRING_STATUS_LABELS, type AutomationRuleView, type AutomationsView } from '@shared/automations';
import type { BusinessRules } from '@shared/business-rules';
import { PageHeader } from '../main';
import { AdminNav } from './nav';
import { Tag } from '../clean-kit';

const KEY = '/api/automations';
const errorText = (err: unknown) => (err instanceof ApiError ? err.message : 'Something went wrong.');
const when = (iso: string) => new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
const RUNS: Record<AutomationRuleView['runs'], string> = { event: 'Runs when it happens', daily: 'Checked every morning', frequent: 'Checked every 15 minutes' };

export function AutomationsPage() {
  const { user } = useAuth();
  const { data, isLoading, error, refetch } = useQuery<AutomationsView>({ queryKey: [KEY] });
  return (
    <>
      {user?.isAdmin && <AdminNav />}
      <div className="mx-auto max-w-4xl">
        <PageHeader
          title="Automations"
          description="What ProTech OS does by itself, and when. Each rule can be switched off. Nothing goes to clients or vendors from here, and GrokBot is only told when its switch and sending (OUTBOUND_ENABLED) are both on."
        />
        {error && !data ? <LoadError label="automations" error={error} retry={() => void refetch()} /> : isLoading || !data ? <p className="text-sm text-muted-foreground">Loading…</p> : (
          <LayoutStack data-testid="list-automations">
            {!data.canEdit && <p className="text-sm text-muted-foreground" data-testid="text-read-only">Only an admin can switch these rules.</p>}
            {data.rules.map((r) => <RuleCard key={r.key} rule={r} view={data} />)}
          </LayoutStack>
        )}
      </div>
    </>
  );
}

function RuleCard({ rule, view }: { rule: AutomationRuleView; view: AutomationsView }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const toggle = useMutation({
    mutationFn: (enabled: boolean) => put<AutomationsView>(`${KEY}/${rule.key}`, { enabled }),
    onSuccess: (next) => { qc.setQueryData([KEY], next); toast({ title: `${rule.title}: ${next.rules.find((r) => r.key === rule.key)?.enabled ? 'on' : 'off'}` }); },
    onError: (err) => toast({ title: 'Not saved', description: errorText(err), variant: 'destructive' }),
  });
  const held = rule.outbound && rule.enabled && (!view.outboundEnabled || !view.grokWebhookConfigured);
  return (
    <section className="min-w-0 overflow-hidden rounded-xl bg-surface ring-1 ring-line/70" data-testid={`card-automation-${rule.key}`}>
      <div className="px-4 pb-2 pt-3">
        <LayoutRow wrap={false} space="group" className="items-start justify-between">
          <div className="min-w-0">
            <h2 className="flex flex-wrap items-center gap-1.5 text-[15px] font-semibold leading-5">
              {rule.title}
              {rule.outbound && <Tag><Send /> Leaves ProTech OS</Tag>}
            </h2>
            <p className="mt-0.5 text-xs text-muted-foreground">{RUNS[rule.runs]}{rule.isDefault ? '' : rule.changedBy ? ` · switched by ${rule.changedBy}${rule.changedAt ? `, ${when(rule.changedAt)}` : ''}` : ''}</p>
          </div>
          <LayoutRow wrap={false} className="shrink-0">
            <Label htmlFor={`switch-automation-${rule.key}`} className="text-[13px] text-muted-foreground" data-testid={`text-switch-${rule.key}`}>{rule.enabled ? 'On' : 'Off'}</Label>
            <Switch
              id={`switch-automation-${rule.key}`}
              checked={rule.enabled}
              disabled={!view.canEdit || toggle.isPending}
              onCheckedChange={(v) => toggle.mutate(v)}
              aria-label={`${rule.title} on or off`}
              data-testid={`switch-automation-${rule.key}`}
            />
          </LayoutRow>
        </LayoutRow>
      </div>
      <LayoutStack space="tight" className="px-4 pb-2 text-sm">
        <details><DisclosureSummary>Trigger and action</DisclosureSummary>
        <div className="grid gap-2 pb-2 sm:grid-cols-[1fr_auto_1fr] sm:items-start">
          <p><span className="font-medium">When </span>{lower(rule.when)}</p>
          <ArrowRight className="hidden size-4 text-muted-foreground sm:mt-0.5 sm:block" aria-hidden />
          <p><span className="font-medium">Then </span>{lower(rule.then)}</p>
        </div>
        </details>
        {rule.timing && <Timing rule={rule} canEdit={view.canEdit} />}
        {held && (
          <p className="flex gap-2 text-amber-700 dark:text-amber-400" data-testid={`text-held-${rule.key}`}>
            <CircleAlert className="mt-0.5 size-4 shrink-0" />
            <span>{!view.outboundEnabled ? 'Sending is off (OUTBOUND_ENABLED), so pushes are recorded and held, not sent.' : 'The GrokBot webhook is not set up, so pushes are held.'}</span>
          </p>
        )}
        <details><DisclosureSummary>Recent activity ({rule.activity.length})</DisclosureSummary><Activity rule={rule} /></details>
      </LayoutStack>
    </section>
  );
}

const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

/** The rule's number: read from the business rules (order timing), edited in place by admins, stored once there. */
function Timing({ rule, canEdit }: { rule: AutomationRuleView; canEdit: boolean }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const t = rule.timing!;
  const [days, setDays] = useState('');
  const save = useMutation({
    mutationFn: async () => {
      const current = (await qc.fetchQuery<{ rules: Partial<BusinessRules> }>({ queryKey: ['/api/business-rules'], staleTime: 0 })).rules.orderTiming!;
      return put('/api/business-rules/orderTiming', { ...current, [t.field!]: Number(days) });
    },
    onSuccess: () => {
      setDays('');
      toast({ title: 'Order timing saved in Business rules' });
      qc.invalidateQueries({ queryKey: [KEY] });
      qc.invalidateQueries({ queryKey: ['/api/business-rules'] });
    },
    onError: (err) => toast({ title: 'Not saved', description: errorText(err), variant: 'destructive' }),
  });
  return (
    <LayoutRow className="items-end justify-between rounded-lg bg-surface-sunk/60 px-3 py-2" data-testid={`timing-${rule.key}`}>
      <div className="min-w-0">
        <div className="text-xs text-muted-foreground">Timing</div>
        <div data-testid={`text-timing-${rule.key}`}>{t.label}</div>
        {t.field && <div className="text-xs text-muted-foreground">{canEdit ? <Link href="/admin/business-rules?section=orderTiming" className="underline">Business rules → Order timing</Link> : 'Business rules → Order timing'} · Shared with Purchasing</div>}
      </div>
      {t.field && canEdit && (
        <LayoutRow wrap={false} className="items-end">
          <FieldStack>
            <Label htmlFor={`days-${rule.key}`} className="text-xs">Days before</Label>
            <Input id={`days-${rule.key}`} density="compact" className="w-20" type="number" min={0} max={60} inputMode="numeric" placeholder={String(t.days ?? '')} value={days} onChange={(e) => setDays(e.target.value)} data-testid={`input-days-${rule.key}`} />
          </FieldStack>
          <Button size="sm" variant="outline" disabled={!days.trim() || save.isPending} onClick={() => save.mutate()} data-testid={`button-save-days-${rule.key}`}>Save</Button>
        </LayoutRow>
      )}
    </LayoutRow>
  );
}

function Activity({ rule }: { rule: AutomationRuleView }) {
  const [open, setOpen] = useState(false);
  const shown = open ? rule.activity : rule.activity.slice(0, 3);
  return (
    <LayoutStack space="related" className="-mx-4 border-t border-line px-4 pt-2.5" data-testid={`activity-${rule.key}`}>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span data-testid={`text-last-fired-${rule.key}`}>Last did something: {rule.lastFiredAt ? when(rule.lastFiredAt) : 'not yet'}</span>
        {rule.runs !== 'event' && <span data-testid={`text-last-run-${rule.key}`}>Last checked: {rule.lastRunAt ? `${when(rule.lastRunAt)}${rule.lastRunSummary ? ` · ${rule.lastRunSummary}` : ''}` : 'not yet'}</span>}
      </div>
      {rule.activity.length === 0 ? <p className="text-xs text-muted-foreground">No activity yet.</p> : (
        <ul className="divide-y divide-line">
          {shown.map((a) => (
            <li key={a.id} className="space-y-0.5 py-1.5 text-xs first:pt-0" data-testid={`activity-item-${rule.key}`}>
              <LayoutRow wrap={false} className="justify-between">
                <Tag tone={a.status === 'error' ? 'bad' : 'muted'}>{FIRING_STATUS_LABELS[a.status] ?? a.status}</Tag>
                <span className="shrink-0 text-muted-foreground">{when(a.at)}</span>
              </LayoutRow>
              <p className="min-w-0 break-words">
                {a.jobId && a.jobName ? <><Link href={`/projects/${a.jobId}`} className="font-medium underline">{a.jobName}</Link>: </> : a.jobName ? <span className="font-medium">{a.jobName}: </span> : null}
                {a.summary}
              </p>
            </li>
          ))}
        </ul>
      )}
      {rule.activity.length > 3 && <Button variant="ghost" size="sm" className="self-start -ml-3" onClick={() => setOpen(!open)}>{open ? 'Show less' : `Show all ${rule.activity.length}`}</Button>}
    </LayoutStack>
  );
}
