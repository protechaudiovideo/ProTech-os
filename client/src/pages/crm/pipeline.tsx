import { LayoutRow } from '@/components/ui/layout-stack';
// Pipeline board (one column per stage), lead dialogs and the follow-ups list.
import { ListGroup } from '@/components/ds/list';
import { CustomerMatches } from './customer-matches';
import { LoadError } from '@/components/load-error';
import { formatPhone, formatPhoneInput } from '@shared/phone';
import { useState } from 'react';
import { Link, useSearch } from 'wouter';
import { IntakeStatus } from './intake-status';
import { InquiriesPage } from './inquiries';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, CalendarClock, Check, MoreHorizontal, Plus } from 'lucide-react';
import { DisclosureSummary } from '@/components/ui/disclosure';
import { FieldStack } from '@/components/ui/field-stack';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Checkbox } from '@/components/ui/checkbox';
import { Switch } from '@/components/ui/switch';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useToast } from '@/hooks/use-toast';
import { useAuth } from '@/hooks/use-auth';
import { ApiError, patch, post } from '@/lib/api';
import { cn } from '@/lib/utils';
import { PageHeader } from '../main';
import { Segmented } from '@/components/ds/segmented';
import { BoardStageTabs } from '@/components/ds/board-stage-tabs';
import { FilterSwitch, directoryFilters, filterBar } from '../grouped';
import { canEdit, CrmNav, day, money, today, useCrmLevel, useDebounced, type CustomerRow, type FollowUp, type Lead, type Paged, type Stage } from './common';

/** The stages shown as their own column by default (plan 5.11); the rest share the "Other stages" column. */
const PRIMARY_STAGES = ['lead', 'discovery_call', 'site_consultation', 'proposal', 'signature', 'project'];

// The panel and the accessible tab name retain the complete stage label.
const shortStageLabels: Record<string, string> = {
  discovery_call: 'Discovery', site_consultation: 'On-site', other: 'Other',
  design_agreement: 'Agreement', design_services: 'Design', closeout: 'Closeout',
};

const errorText = (err: unknown) => (err instanceof ApiError ? err.message : 'Something went wrong.');
const refreshCrm = (qc: ReturnType<typeof useQueryClient>) => qc.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith('/api/crm') });

export function PipelinePage() {
  const params = new URLSearchParams(useSearch());
  const view = params.get('inquiries'), id = params.get('inquiry');
  if (id || view) return <InquiriesPage view={view} id={id} />;
  return <PipelineBoard />;
}

function PipelineBoard() {
  const level = useCrmLevel();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [compact, setCompact] = useState(false);
  const [owner, setOwner] = useState<'all' | 'me'>('all');
  const [status, setStatus] = useState<'open' | 'won' | 'lost'>('open');
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState<Lead | null>(null);
  const { data: stages = [], error: stagesError, refetch: retryStages, isLoading: stagesLoading } = useQuery<Stage[]>({ queryKey: ['/api/crm/stages'] });
  const { data: leads = [], isLoading, error, refetch } = useQuery<Lead[]>({ queryKey: [`/api/crm/leads?status=${status}&owner=${owner}`] });
  // Phones show one stage at a time (UI-035): the picked stage, which follows a lead you move.
  const [pick, setPick] = useState('lead');
  const move = useMutation({
    mutationFn: ({ id, stage }: { id: string; stage: string }) => patch(`/api/crm/leads/${id}`, { stage }),
    onSuccess: (_d, v) => { setPick(v.stage); return refreshCrm(qc); },
    onError: (err) => toast({ title: 'Not moved', description: errorText(err), variant: 'destructive' }),
  });
  const due = today();
  // Plan 5.11: six main columns; the rarely used stages (the optional design steps and the after-sale steps) fold
  // into one "Other stages" column, unless "All stages" is on.
  const [allStages, setAllStages] = useState(() => { try { return localStorage.getItem('crm:pipeline-all-stages') === '1'; } catch { return false; } });
  const toggleAll = (v: boolean) => { setAllStages(v); try { localStorage.setItem('crm:pipeline-all-stages', v ? '1' : '0'); } catch { /* per-browser convenience */ } };
  const stageLabel = (k: string) => stages.find((t) => t.key === k)?.label ?? k;
  const order = stages.map((t) => t.key);
  const nextStage = (k: string) => {
    const i = order.indexOf(k);
    return order.slice(i + 1).find((key) => !stages.find((t) => t.key === key)?.optional) ?? null;
  };
  const folded = stages.filter((t) => !PRIMARY_STAGES.includes(t.key)).map((t) => t.key);
  const columns: Array<{ id: string; label: string; keys: string[]; optional?: boolean }> = allStages
    ? stages.map((t) => ({ id: t.key, label: t.label, keys: [t.key], optional: t.optional }))
    : [
        ...stages.filter((t) => PRIMARY_STAGES.includes(t.key)).map((t) => ({ id: t.key, label: t.label, keys: [t.key] })),
        ...(folded.length ? [{ id: 'other', label: 'Other stages', keys: folded }] : []),
      ];
  const picked = columns.find((c) => c.keys.includes(pick)) ?? columns[0];
  if (stagesError) return <><CrmNav top /><LoadError label="pipeline stages" error={stagesError} retry={() => void retryStages()} /></>;
  if (error) return <><CrmNav top /><LoadError label="leads" error={error} retry={() => void refetch()} /></>;

  return (
    <>
    <CrmNav top />
    <div className="min-w-0">
      <PageHeader
        title="Pipeline"
        description="Every lead at its stage, from first call to closeout."
        actions={canEdit(level) ? <Button size="sm" onClick={() => setAdding(true)} data-testid="button-new-lead"><Plus /> New lead</Button> : null}
      />
      {canEdit(level) && <div className="mb-3 -mt-4"><IntakeStatus /></div>}
      <div className={cn(directoryFilters, 'mb-3 max-md:grid max-md:grid-cols-[minmax(0,1fr)_auto] max-md:[&>div:first-child]:col-span-2')}>
        <FilterSwitch label="Owner" value={owner} onChange={setOwner} options={[{ value: 'all', label: "Everyone's leads" }, { value: 'me', label: 'My leads' }]} />
        <FilterSwitch label="Status" value={status} onChange={setStatus} options={[{ value: 'open', label: 'Open' }, { value: 'won', label: 'Won' }, { value: 'lost', label: 'Lost' }]} />
        <label className="flex min-h-9 shrink-0 items-center gap-2 whitespace-nowrap pl-1 text-[13px] text-ink-muted md:ml-auto">
          <Switch checked={allStages} onCheckedChange={toggleAll} data-testid="switch-all-stages" />
          All stages
        </label>
      </div>
      {isLoading || stagesLoading ? <p role="status">Loading leads…</p> : <>
      {leads.length === 0 && <p className="mb-4 text-sm text-muted-foreground">No {status} leads{owner === 'me' ? ' of yours' : ''}.</p>}
      {picked && (
        <BoardStageTabs
          layout="inline"
          className="mb-3 md:hidden"
          testId="stage-picker"
          onVisibilityChange={setCompact}
          value={picked.keys[0]}
          onSelect={setPick}
          stages={columns.map(col => ({
            value: col.keys[0],
            label: col.label,
            shortLabel: shortStageLabels[col.id],
            count: leads.filter(l => col.keys.includes(l.stage)).length,
            testId: 'button-stage-pick-' + col.id,
            columnId: 'lead-stage-' + col.id,
          }))}
        />
      )}
      <div className="flex gap-3 overflow-x-auto pb-4 max-md:overflow-visible" data-testid="board-pipeline">
        {columns.map((col) => {
          const inCol = leads.filter((l) => col.keys.includes(l.stage));
          const total = inCol.reduce((n, l) => n + (l.estimatedValueCents ?? 0), 0);
          const other = col.keys.length > 1;
          return (
            <section
              key={col.id}
              id={'lead-stage-' + col.id}
              role={compact ? 'tabpanel' : undefined}
              tabIndex={compact && !inCol.length ? 0 : undefined}
              className={cn('flex w-64 shrink-0 flex-col rounded-xl bg-surface-sunk/70 p-2 max-md:w-full max-md:bg-transparent max-md:p-0', col.id !== picked?.id && 'max-md:hidden')}
              data-testid={`column-${col.id}`}
              aria-label={col.label}
            >
              <header className="mb-1.5 px-1">
                <div className="flex items-center justify-between gap-2 text-small font-semibold text-ink-muted">
                  <span>{col.label}{col.optional && <span className="ml-1 text-xs font-normal text-muted-foreground">(optional)</span>}</span>
                  <span className="text-xs text-muted-foreground">{inCol.length}</span>
                </div>
                {other && <div className="text-xs text-muted-foreground">{col.keys.map(stageLabel).join(', ')}</div>}
                {total > 0 && <div className="text-xs text-muted-foreground">{money(total)}</div>}
              </header>
              {inCol.length === 0 ? (
                <p className="px-1 py-6 text-center text-sm text-muted-foreground md:hidden">No leads at this stage.</p>
              ) : (
                <ListGroup>
                  {inCol.map((l) => {
                    const late = l.nextFollowUp && l.nextFollowUp < due;
                    const isToday = l.nextFollowUp === due;
                    const meta = [l.estimatedValueCents != null ? money(l.estimatedValueCents) : null, l.ownerName].filter(Boolean).join(' · ');
                    const next = nextStage(l.stage);
                    return (
                      <li key={l.id} data-testid={`card-lead-${l.id}`} className="space-y-1 px-3 py-2">
                        <Button surface="line" type="button" onClick={() => setOpen(l)}>
                          <span className="line-clamp-2 text-sm font-medium [overflow-wrap:anywhere] hover:underline">{l.title}</span>
                          <span className="block truncate text-xs text-ink-muted">{l.customerName ?? '—'}</span>
                        </Button>
                        <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                          {other && <Badge variant="secondary">{stageLabel(l.stage)}</Badge>}
                          {meta && <span>{meta}</span>}
                          {l.nextFollowUp && (
                            <span className={cn('flex items-center gap-1', late && 'font-medium text-destructive', isToday && 'font-medium text-foreground')}>
                              <CalendarClock className="size-3" />{late ? 'Overdue' : isToday ? 'Today' : day(l.nextFollowUp)}
                            </span>
                          )}
                        </div>
                        {canEdit(level) && status === 'open' && (
                          // Plan 5.11: one clear "next stage" button instead of a stage dropdown on every card; any
                          // other stage is in the menu next to it.
                          <LayoutRow space="tight" wrap={false}>
                            {next ? (
                              <Button
                                variant="secondary" size="sm" className="min-w-0 flex-1 justify-start"
                                disabled={move.isPending}
                                onClick={() => move.mutate({ id: l.id, stage: next })}
                                data-testid={`button-next-stage-${l.id}`}
                              >
                                <ArrowRight className="size-3.5" /><span className="truncate">Move to {stageLabel(next)}</span>
                              </Button>
                            ) : <span className="flex-1 text-xs text-muted-foreground">Last stage</span>}
                            <DropdownMenu>
                              <DropdownMenuTrigger asChild>
                                <Button variant="ghost" size="sm" iconOnly="always" aria-label={`Move ${l.title} to another stage`} data-testid={`button-stage-menu-${l.id}`}><MoreHorizontal /></Button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="end">
                                <DropdownMenuLabel className="text-xs font-medium text-muted-foreground">Move {l.title} to stage</DropdownMenuLabel>
                                <DropdownMenuRadioGroup value={l.stage} onValueChange={(stage) => stage !== l.stage && move.mutate({ id: l.id, stage })}>
                                  {stages.map((t) => <DropdownMenuRadioItem key={t.key} value={t.key} data-testid={`menu-stage-${t.key}`}>{t.label}</DropdownMenuRadioItem>)}
                                </DropdownMenuRadioGroup>
                              </DropdownMenuContent>
                            </DropdownMenu>
                          </LayoutRow>
                        )}
                      </li>
                    );
                  })}
                </ListGroup>
              )}
            </section>
          );
        })}
      </div>
      </>}
      <NewLeadDialog open={adding} onOpenChange={setAdding} onSaved={() => refreshCrm(qc)} />
      {open && <LeadDialog lead={open} onClose={() => { setOpen(null); refreshCrm(qc); }} />}
    </div>
    </>
  );
}

interface Assignee { id: string; name: string }

/** New lead, for an existing customer (picked or given) or a new one. */
export function NewLeadDialog({ open, onOpenChange, onSaved, customer }: { open: boolean; onOpenChange: (v: boolean) => void; onSaved: () => void; customer?: { id: string; displayName: string } }) {
  const { user } = useAuth();
  const { data: stages = [] } = useQuery<Stage[]>({ queryKey: ['/api/crm/stages'], enabled: open });
  const { data: people = [] } = useQuery<Assignee[]>({ queryKey: ['/api/crm/assignees'], enabled: open });
  const blank = { mode: 'existing' as 'existing' | 'new', customerId: '', customerLabel: '', newName: '', newPhone: '', newEmail: '', title: '', stage: 'lead', source: '', owner: '', value: '', notes: '', followUpOn: '', followUpNote: '' };
  const [f, setF] = useState(blank);
  const [search, setSearch] = useState('');
  const [error, setError] = useState<string | null>(null);
  const q = useDebounced(search.trim());
  const { data: matches } = useQuery<Paged<CustomerRow>>({ queryKey: [`/api/crm/customers?active=all&q=${encodeURIComponent(q)}`], enabled: open && !customer && f.mode === 'existing' && q.length >= 2 && !f.customerId });

  function close(v: boolean) {
    if (!v) { setF(blank); setSearch(''); setError(null); }
    onOpenChange(v);
  }
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const value = f.value.trim() ? Math.round(Number(f.value.replace(/[$,]/g, '')) * 100) : null;
    if (value != null && !Number.isFinite(value)) return setError('Estimated value must be a number.');
    const body = {
      ...(customer ? { customerId: customer.id } : f.mode === 'existing' ? { customerId: f.customerId || undefined } : { newCustomer: { displayName: f.newName, phone: f.newPhone || null, email: f.newEmail } }),
      title: f.title, stage: f.stage, source: f.source || null, ownerUserId: f.owner || user?.id, estimatedValueCents: value, notes: f.notes || null,
      followUp: f.followUpOn ? { dueOn: f.followUpOn, note: f.followUpNote || null } : undefined,
    };
    if (!customer && f.mode === 'existing' && !f.customerId) return setError('Pick a customer, or switch to a new customer.');
    try {
      await post('/api/crm/leads', body);
      onSaved();
      close(false);
    } catch (err) {
      setError(errorText(err));
    }
  }
  const set = (k: keyof typeof blank) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent viewport="small" className="overflow-y-auto sm:max-w-lg">
        <form onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>New lead{customer ? ` for ${customer.displayName}` : ''}</DialogTitle>
            <DialogDescription>Nothing is sent to the customer.</DialogDescription>
          </DialogHeader>
          <div className="my-3 grid grid-cols-1 gap-2 sm:grid-cols-2 sm:gap-3">
            {error && <p className="text-sm text-destructive sm:col-span-2" data-testid="text-lead-error">{error}</p>}
            {!customer && (
              <div className="space-y-2 sm:col-span-2">
                <Segmented
                  aria-label="Customer type"
                  size="compact"
                  value={f.mode}
                  onChange={(mode) => setF({ ...f, mode })}
                  options={[
                    { value: 'existing', label: 'Existing customer' },
                    { value: 'new', label: 'New customer', testId: 'button-lead-new-customer' },
                  ]}
                />
                {f.mode === 'existing' ? (
                  f.customerId ? (
                    <div className="flex items-center justify-between gap-2 rounded-xl border border-line bg-surface px-3 py-1 text-sm">
                      <span className="min-w-0 font-medium [overflow-wrap:anywhere]">{f.customerLabel}</span>
                      <Button type="button" variant="ghost" size="sm" onClick={() => setF({ ...f, customerId: '', customerLabel: '' })}>Change</Button>
                    </div>
                  ) : (
                    <div className="space-y-2">
                      <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search customers" aria-label="Customer" data-testid="input-lead-customer-search" />
                      {q.length >= 2 && q === search.trim() && matches && (
                        matches.items.length ? (
                          <CustomerMatches items={matches.items}
                            details={(c) => [c.city, c.email, formatPhone(c.phone)].filter(Boolean).join(' · ')}
                            onPick={(c) => setF({ ...f, customerId: c.id, customerLabel: c.displayName })}
                          />
                        ) : <p className="px-3 py-2 text-sm text-muted-foreground">No matches.</p>
                      )}
                    </div>
                  )
                ) : (
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <Input required value={f.newName} onChange={set('newName')} placeholder="Customer name" aria-label="Customer name" className="sm:col-span-2" data-testid="input-lead-customer-name" />
                    <Input type="tel" value={f.newPhone} onChange={(e) => setF({ ...f, newPhone: formatPhoneInput(e.target.value) })} placeholder="Phone" aria-label="Phone" />
                    <Input type="email" value={f.newEmail} onChange={set('newEmail')} placeholder="Email" aria-label="Email" />
                  </div>
                )}
              </div>
            )}
            <FieldStack className="sm:col-span-2"><Label htmlFor="l-title">What they want</Label><Input id="l-title" required value={f.title} onChange={set('title')} placeholder="e.g. Whole-home audio" data-testid="input-lead-title" /></FieldStack>
            <FieldStack>
              <Label htmlFor="l-stage">Stage</Label>
              <Select value={f.stage} onValueChange={(v) => setF({ ...f, stage: v })}>
                <SelectTrigger id="l-stage"><SelectValue /></SelectTrigger>
                <SelectContent>{stages.map((s) => <SelectItem key={s.key} value={s.key}>{s.label}</SelectItem>)}</SelectContent>
              </Select>
            </FieldStack>
            <FieldStack>
              <Label htmlFor="l-owner">Owner</Label>
              <Select value={f.owner || user?.id || ''} onValueChange={(v) => setF({ ...f, owner: v })}>
                <SelectTrigger id="l-owner"><SelectValue /></SelectTrigger>
                <SelectContent>{people.map((p) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}</SelectContent>
              </Select>
            </FieldStack>
            <details className="sm:col-span-2">
              <DisclosureSummary>Source, value, notes and follow-up
                <span className="text-ink-muted">{[f.source, f.value, f.notes, f.followUpOn].some(Boolean) && ' · Details added'}</span>
              </DisclosureSummary>
              <div className="grid gap-3 sm:grid-cols-2">
                <FieldStack><Label htmlFor="l-source">Came from</Label><Input id="l-source" value={f.source} onChange={set('source')} placeholder="Referral, website, phone…" /></FieldStack>
                <FieldStack><Label htmlFor="l-value">Estimated value ($)</Label><Input id="l-value" inputMode="decimal" value={f.value} onChange={set('value')} /></FieldStack>
                <FieldStack className="sm:col-span-2"><Label htmlFor="l-notes">Notes</Label><Textarea id="l-notes" value={f.notes} onChange={set('notes')} rows={2} /></FieldStack>
                <FieldStack><Label htmlFor="l-fu">Follow up on</Label><Input id="l-fu" type="date" value={f.followUpOn} onChange={set('followUpOn')} data-testid="input-lead-follow-up" /></FieldStack>
                <FieldStack><Label htmlFor="l-fun">Follow-up note</Label><Input id="l-fun" value={f.followUpNote} onChange={set('followUpNote')} disabled={!f.followUpOn} /></FieldStack>
              </div>
            </details>
          </div>
          <DialogFooter><Button type="submit" data-testid="button-save-lead">Add lead</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** One lead: stage, status, owner, value, notes and its follow-ups. */
export function LeadDialog({ lead, onClose }: { lead: Lead; onClose: () => void }) {
  const level = useCrmLevel();
  const qc = useQueryClient();
  const editable = canEdit(level);
  const { data: stages = [] } = useQuery<Stage[]>({ queryKey: ['/api/crm/stages'] });
  const { data: people = [] } = useQuery<Assignee[]>({ queryKey: ['/api/crm/assignees'] });
  const fusKey = `/api/crm/follow-ups?scope=all&status=all&leadId=${lead.id}`;
  const { data: fus = [] } = useQuery<FollowUp[]>({ queryKey: [fusKey] });
  const [draft, setDraft] = useState({
    title: lead.title, stage: lead.stage, status: lead.status, ownerUserId: lead.ownerUserId ?? '', value: lead.estimatedValueCents != null ? String(lead.estimatedValueCents / 100) : '', notes: lead.notes ?? '', closedReason: lead.closedReason ?? '',
  });
  const [confirmed, setConfirmed] = useState(false);
  const clientDecline = lead.status === 'open' && draft.status === 'lost' && lead.lossChoice === 'client_declined';
  const [fu, setFu] = useState({ dueOn: '', note: '' });
  const [error, setError] = useState<string | null>(null);
  const refreshFus = () => qc.invalidateQueries({ queryKey: [fusKey] });

  async function save() {
    setError(null);
    if (clientDecline && (!confirmed || !draft.closedReason.trim())) return setError('Confirm the client declined and record how they told you.');
    const value = draft.value.trim() ? Math.round(Number(draft.value.replace(/[$,]/g, '')) * 100) : null;
    if (value != null && !Number.isFinite(value)) return setError('Estimated value must be a number.');
    try {
      await patch(`/api/crm/leads/${lead.id}`, {
        title: draft.title, stage: draft.stage, status: draft.status, ownerUserId: draft.ownerUserId || null, estimatedValueCents: value, notes: draft.notes || null,
        closedReason: draft.status === 'open' ? null : draft.closedReason || null,
        ...(clientDecline ? { clientDeclined: true } : {}),
      });
      onClose();
    } catch (err) {
      setError(errorText(err));
    }
  }
  async function addFollowUp(e: React.FormEvent) {
    e.preventDefault();
    try {
      await post(`/api/crm/leads/${lead.id}/follow-ups`, { dueOn: fu.dueOn, note: fu.note || null });
      setFu({ dueOn: '', note: '' });
      refreshFus();
    } catch (err) {
      setError(errorText(err));
    }
  }
  const toggle = (f: FollowUp) => patch(`/api/crm/follow-ups/${f.id}`, { done: !f.doneAt }).then(refreshFus, (err) => setError(errorText(err)));

  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
      <DialogContent viewport="small" className="overflow-y-auto sm:max-w-lg">
        <DialogHeader className="[overflow-wrap:anywhere]">
          <DialogTitle>{lead.title}</DialogTitle>
          <DialogDescription>
            {lead.customerId ? <Link href={`/customers/${lead.customerId}`} className="underline" onClick={onClose}>{lead.customerName ?? 'Open customer'}</Link> : null}
          </DialogDescription>
        </DialogHeader>
        {error && <p className="text-sm text-destructive">{error}</p>}
        <fieldset disabled={!editable} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <FieldStack className="sm:col-span-2"><Label htmlFor="ld-title">Title</Label><Input id="ld-title" value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} /></FieldStack>
          <FieldStack>
            <Label htmlFor="ld-stage">Stage</Label>
            <Select value={draft.stage} onValueChange={(v) => setDraft({ ...draft, stage: v })} disabled={!editable}>
              <SelectTrigger id="ld-stage" data-testid="select-lead-stage"><SelectValue /></SelectTrigger>
              <SelectContent>{stages.map((s) => <SelectItem key={s.key} value={s.key}>{s.label}</SelectItem>)}</SelectContent>
            </Select>
          </FieldStack>
          <FieldStack>
            <Label htmlFor="ld-status">Status</Label>
            <Select value={draft.status} onValueChange={(v) => setDraft({ ...draft, status: v as Lead['status'] })} disabled={!editable}>
              <SelectTrigger id="ld-status" data-testid="select-lead-status"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="open">Open</SelectItem><SelectItem value="won">Won</SelectItem>
                {(lead.status === 'lost' || lead.lossChoice === 'lost') && <SelectItem value="lost">Lost</SelectItem>}
                {lead.status === 'open' && lead.lossChoice === 'client_declined' && <SelectItem value="lost" disabled={draft.stage !== lead.stage}>Client declined</SelectItem>}
              </SelectContent>
            </Select>
          </FieldStack>
          {draft.status !== 'open' && (
            <div className="space-y-1.5 sm:col-span-2">
              <FieldStack>
                <Label htmlFor="ld-reason">{clientDecline ? 'How did the client decline?' : 'Why'}</Label>
                <Input id="ld-reason" maxLength={500} value={draft.closedReason} onChange={(e) => setDraft({ ...draft, closedReason: e.target.value })} />
              </FieldStack>
              {clientDecline && <label className="flex min-h-11 items-center gap-2 text-sm">
                <Checkbox checked={confirmed} onCheckedChange={v => setConfirmed(v === true)} />The client confirmed they declined.
              </label>}
            </div>
          )}
          <FieldStack>
            <Label htmlFor="ld-owner">Owner</Label>
            <Select value={draft.ownerUserId} onValueChange={(v) => setDraft({ ...draft, ownerUserId: v })} disabled={!editable}>
              <SelectTrigger id="ld-owner"><SelectValue placeholder="No one" /></SelectTrigger>
              <SelectContent>{people.map((p) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}</SelectContent>
            </Select>
          </FieldStack>
          <FieldStack><Label htmlFor="ld-value">Estimated value ($)</Label><Input id="ld-value" inputMode="decimal" value={draft.value} onChange={(e) => setDraft({ ...draft, value: e.target.value })} /></FieldStack>
          <FieldStack className="sm:col-span-2"><Label htmlFor="ld-notes">Notes</Label><Textarea id="ld-notes" rows={3} value={draft.notes} onChange={(e) => setDraft({ ...draft, notes: e.target.value })} /></FieldStack>
        </fieldset>
        <div className="space-y-2 border-t pt-3">
          <h3 className="text-sm font-medium">Follow-ups</h3>
          {fus.length === 0 && <p className="text-sm text-muted-foreground">None.</p>}
          {fus.map((f) => (
            <label key={f.id} className="flex items-start gap-2 text-sm">
              <Checkbox checked={!!f.doneAt} disabled={!editable} onCheckedChange={() => toggle(f)} className="mt-0.5" data-testid={`check-follow-up-${f.id}`} />
              <span className={cn(f.doneAt && 'text-muted-foreground line-through')}>{day(f.dueOn)}{f.note ? ` · ${f.note}` : ''}</span>
            </label>
          ))}
          {editable && (
            <form onSubmit={addFollowUp} className="flex flex-wrap gap-2">
              <Input type="date" required value={fu.dueOn} onChange={(e) => setFu({ ...fu, dueOn: e.target.value })} className="w-40" aria-label="Due" data-testid="input-follow-up-date" />
              <Input value={fu.note} onChange={(e) => setFu({ ...fu, note: e.target.value })} placeholder="Note" aria-label="Note" className="min-w-32 flex-1" />
              <Button type="submit" variant="outline" data-testid="button-add-follow-up"><Plus /> Add</Button>
            </form>
          )}
        </div>
        {editable && <DialogFooter><Button onClick={save} data-testid="button-save-lead-changes">Save</Button></DialogFooter>}
      </DialogContent>
    </Dialog>
  );
}

interface FollowUpRow extends FollowUp { leadTitle: string; leadStage: string; customerId: string | null; customerName: string | null; assigneeName: string | null }

export function FollowUpsPage() {
  const level = useCrmLevel();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [scope, setScope] = useState<'mine' | 'all'>('mine');
  const [status, setStatus] = useState<'open' | 'done'>('open');
  const key = `/api/crm/follow-ups?scope=${scope}&status=${status}`;
  const { data: rows = [], isLoading, error, refetch } = useQuery<FollowUpRow[]>({ queryKey: [key] });
  const done = useMutation({
    mutationFn: (f: FollowUpRow) => patch(`/api/crm/follow-ups/${f.id}`, { done: !f.doneAt }),
    onSuccess: () => refreshCrm(qc),
    onError: (err) => toast({ title: 'Not saved', description: errorText(err), variant: 'destructive' }),
  });
  const t = today();
  const groups = status === 'done'
    ? [{ label: 'Done', items: rows }]
    : [
        { label: 'Overdue', items: rows.filter((r) => r.dueOn < t) },
        { label: 'Today', items: rows.filter((r) => r.dueOn === t) },
        { label: 'Coming up', items: rows.filter((r) => r.dueOn > t) },
      ];

  if (error) return <><CrmNav top /><LoadError label="follow-ups" error={error} retry={() => void refetch()} /></>;
  return (
    <>
    <CrmNav top />
    <div className="mx-auto max-w-4xl">
      <PageHeader title="Follow-ups" description="Reminders on leads. You get one notification a day for anything due." />
      <div className={cn(filterBar, 'mb-4')}>
        <FilterSwitch label="Whose" value={scope} onChange={setScope} options={[{ value: 'mine', label: 'Mine' }, { value: 'all', label: "Everyone's" }]} />
        <FilterSwitch label="Status" value={status} onChange={setStatus} options={[{ value: 'open', label: 'To do' }, { value: 'done', label: 'Done' }]} />
      </div>
      {!isLoading && rows.length === 0 && <Card density="compact"><CardContent className="py-10 text-center text-sm text-muted-foreground" data-testid="text-no-follow-ups">Nothing {status === 'open' ? 'to follow up on' : 'done yet'}.</CardContent></Card>}
      <div className="space-y-4">
        {groups.filter((g) => g.items.length).map((g) => (
          <section key={g.label}>
            <h2 className={cn('px-1 pb-1.5 text-small font-semibold', g.label === 'Overdue' ? 'text-danger' : 'text-ink-muted')}>{g.label} <span className="font-normal text-ink-muted">({g.items.length})</span></h2>
            <Card density="compact">
              <CardContent className="divide-y p-0">
                {g.items.map((f) => (
                  <div key={f.id} className="flex items-start gap-3 px-4 py-2.5" data-testid={`row-follow-up-${f.id}`}>
                    {canEdit(level) && (
                      <Button variant="outline" size="icon" className="shrink-0" aria-pressed={!!f.doneAt} aria-label={(f.doneAt ? 'Reopen ' : 'Mark done · ') + (f.note || f.leadTitle)} onClick={() => done.mutate(f)} data-testid={`button-done-${f.id}`}>
                        <Check className={f.doneAt ? "text-brand" : "text-ink-muted"} />
                      </Button>
                    )}
                    <div className="min-w-0 flex-1 text-sm">
                      <div className="font-medium [overflow-wrap:anywhere]">{f.note || f.leadTitle}</div>
                      <div className="text-xs text-ink-muted [overflow-wrap:anywhere]">
                        {f.customerId ? <Link href={`/customers/${f.customerId}`} className="hover:underline">{f.customerName}</Link> : f.customerName} · {f.leadTitle}
                        {scope === 'all' && f.assigneeName ? ` · ${f.assigneeName}` : ''}
                      </div>
                    </div>
                    <span className={cn('shrink-0 pt-0.5 text-xs tabular-nums', f.dueOn < t && !f.doneAt ? 'font-medium text-danger' : 'text-ink-muted')}>{day(f.dueOn)}</span>
                  </div>
                ))}
              </CardContent>
            </Card>
          </section>
        ))}
      </div>
    </div>
    </>
  );
}
