import { DisclosureSummary } from '@/components/ui/disclosure';
import { SearchField } from '@/components/ui/search-field';
import { LayoutStack, LayoutRow } from '@/components/ui/layout-stack';
import { PageTools } from '@/shell/PageTools';
// The trainee's other screens (ONB-030..ONB-065): the Training Library, outside tools, help requests, equipment receipts
// and the team (Dale shown as an AI assistant, not a person).
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useSearch } from 'wouter';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BookOpen, Bot, CheckCircle2, ChevronDown, ClipboardCheck, ExternalLink, LifeBuoy, Package, Smartphone, UserRound, Wrench } from 'lucide-react';
import { PageHeader } from '@/components/page-chrome';
import { EmptyState, Segmented, StatusBadge, type StatusTone } from '@/components/ds';
import { Button } from '@/components/ui/button';
import { FieldStack } from '@/components/ui/field-stack';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/hooks/use-toast';
import { patch, post } from '@/lib/api';
import { cn } from '@/lib/utils';
import { ACCESS_LABEL, EQUIPMENT_TYPES, HELP_CATEGORIES, type OnbAccessState } from '@shared/onboarding';
import type { OnbContentBlock } from '@shared/schema';
import { errorText, Group, Loading, Md, newKey, OnbPage, Problem, Row, shortDate, useOnbAccess, when } from './common';
import { Blocks } from './step';
import { HandbookButton, trainingLabel, type TrainingReview } from './handbook';

// ---------------------------------------------------------------- library

type LibItem = TrainingReview & { itemId: string; kind: string; topic: string | null; title: string; summary: string | null; minutes: number };

export function LibraryPage() {
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  useEffect(() => { const t = setTimeout(() => setDebounced(q.trim()), 250); return () => clearTimeout(t); }, [q]);
  const url = `/api/onboarding/library${debounced ? `?q=${encodeURIComponent(debounced)}` : ''}`;
  const { data, isLoading, error } = useQuery<LibItem[]>({ queryKey: [url] });
  const topics = [...new Set((data ?? []).map((i) => i.topic ?? 'Other'))];
  return (
    <OnbPage>
      <PageHeader title="Library" description="Use the handbook for current procedures. Find training lessons and quizzes below." actions={<HandbookButton />} />
      <PageTools
        search={<SearchField inToolbar className="flex-1" label="Search the library" value={q}
          onChange={(e) => setQ(e.target.value)} placeholder="Search lessons" data-testid="input-library-search" />}
      />
      {isLoading && <Loading />}
      {error && <Problem error={error} />}
      {data && !data.length && (debounced
        ? <EmptyState density="compact" title="Nothing matches" description="Try another word." onClearFilter={() => setQ('')} />
        : <EmptyState density="compact" icon={BookOpen} title="No lessons yet" description="Published lessons and quizzes will appear here." />)}
      {topics.map((t) => (
        <Group key={t} title={t}>
          {data!.filter((i) => (i.topic ?? 'Other') === t).map((i) => (
            <Row key={i.itemId} icon={i.kind === 'lesson' ? BookOpen : ClipboardCheck} tone="info" title={i.title} meta={[`${i.minutes} min`, trainingLabel(i), i.summary].filter(Boolean).join(' · ')} href={`/onboarding/library/${i.itemId}`} testId={`row-library-${i.itemId}`} />
          ))}
        </Group>
      ))}
    </OnbPage>
  );
}

export function LibraryItemPage({ id }: { id: string }) {
  const { data, isLoading, error } = useQuery<TrainingReview & { kind: string; topic: string | null; title: string; summary: string | null; whyItMatters: string | null; estimatedMinutes: number; blocks: OnbContentBlock[] }>({ queryKey: [`/api/onboarding/library/${id}`] });
  if (isLoading) return <OnbPage><Loading /></OnbPage>;
  if (error || !data) return <OnbPage><Problem error={error} /></OnbPage>;
  return (
    <OnbPage>
      <PageHeader title={data.title} description={[data.topic, `${data.estimatedMinutes} min`, trainingLabel(data)].filter(Boolean).join(' · ')} />
      <p className="mb-3 text-sm text-ink-muted">Library reference · Use <Link href="/onboarding" className="text-brand underline">My training</Link> to complete assigned steps.</p>
      {data.summary && <p className="mb-2 text-body">{data.summary}</p>}
      {data.whyItMatters && <p className="mb-4 text-small text-ink-muted"><span className="font-semibold text-ink">Why it matters: </span>{data.whyItMatters}</p>}
      <Blocks blocks={data.blocks} readOnly />
      {data.kind !== 'lesson' && <p className="mt-4 text-small text-ink-muted">Quizzes and scenarios are taken from the step on your path.</p>}
    </OnbPage>
  );
}

// ---------------------------------------------------------------- outside tools

type Tool = {
  accessId: string; state: OnbAccessState; blockedReason: string | null; name: string; description: string; category: string; webUrl: string | null; iosUrl: string | null;
  androidUrl: string | null; trainingUrl: string | null; setupInstructions: string | null; troubleshooting: string | null; mfaNotes: string | null; blocksFirstDay: boolean;
};

export const ACCESS_TONE: Record<OnbAccessState, StatusTone> = {
  not_requested: 'neutral', requested: 'warn', invitation_sent: 'info', user_reports_access: 'warn', verified: 'ok', blocked: 'danger', not_required: 'neutral', revoked: 'neutral',
};

export function ToolsPage() {
  const { data, isLoading, error } = useQuery<Tool[]>({ queryKey: ['/api/onboarding/tools'] });
  const [open, setOpen] = useState<string | null>(null);
  const qc = useQueryClient();
  const { toast } = useToast();
  const act = useMutation({
    mutationFn: (v: { id: string; action: 'request' | 'report_access' }) => post(`/api/onboarding/tools/${v.id}`, { action: v.action }),
    onSuccess: async (_d, v) => {
      await Promise.all([qc.invalidateQueries({ queryKey: ['/api/onboarding/tools'] }), qc.invalidateQueries({ queryKey: ['/api/onboarding/me'] })]);
      toast({ title: v.action === 'request' ? 'Asked your manager' : 'Your manager will verify it' });
    },
    onError: (err) => toast({ title: 'Not saved', description: errorText(err), variant: 'destructive' }),
  });
  return (
    <OnbPage>
      <PageHeader title="Tools" description="Outside apps you need an account for. Projects, Inventory, Time Clock and Package Track are part of ProTech OS: nothing to set up." />
      {isLoading && <Loading />}
      {error && <Problem error={error} />}
      {data && !data.length && <EmptyState icon={Wrench} title="No outside tools yet" description="They appear here when your path is assigned." />}
      {data && data.length > 0 && (
        <Group>
          {data.map((t) => {
            const isOpen = open === t.accessId;
            const link = t.webUrl ?? t.iosUrl ?? t.androidUrl;
            return (
              <li key={t.accessId} data-testid={`tool-${t.name}`}>
                <Button surface="directory-row" type="button" onClick={() => setOpen(isOpen ? null : t.accessId)} aria-expanded={isOpen} className="items-start">
                  <span aria-hidden className="mt-0.5 flex shrink-0 text-ink-muted"><Smartphone className="size-4" /></span>
                  <span className="min-w-0 flex-1">
                    <span className="block break-words text-[15px] font-semibold leading-[21px]">{t.name}</span>
                    <span className="block text-small text-ink-muted">{t.category}{t.blocksFirstDay ? ' · Needed on day one' : ''}</span>
                    <span className="mt-1 flex"><StatusBadge tone={ACCESS_TONE[t.state]}>{t.state === 'user_reports_access' ? 'Waiting to verify' : ACCESS_LABEL[t.state]}</StatusBadge></span>
                  </span>
                  <ChevronDown aria-hidden className={cn('size-4 shrink-0 self-center text-ink-muted', isOpen && 'rotate-180')} />
                </Button>
                {isOpen && (
                  <LayoutStack className="border-t border-line px-4 py-3">
                    <p className="text-small text-ink">{t.description}</p>
                    {t.state === 'blocked' && t.blockedReason && <p className="rounded-lg bg-danger-soft px-3 py-2 text-small">Blocked: {t.blockedReason}</p>}
                    {t.setupInstructions && <div><p className="mb-1 text-body-strong">How to set it up</p><Md className="text-[14px] leading-[20px]">{t.setupInstructions}</Md></div>}
                    {t.mfaNotes && <p className="text-small text-ink-muted">Sign-in security: {t.mfaNotes}</p>}
                    {t.troubleshooting && <p className="text-small text-ink-muted">Stuck? {t.troubleshooting}</p>}
                    {['not_requested', 'requested', 'invitation_sent'].includes(t.state) &&
                      <p className="text-sm text-ink-muted">Choose “I can log in” to report access for verification.</p>}
                    <LayoutRow>
                      {link && <Button variant="outline" size="sm" asChild><a href={link} target="_blank" rel="noreferrer"><ExternalLink /> Open {t.name.split(' (')[0]}</a></Button>}
                      {(t.state === 'not_requested' || t.state === 'blocked') && <Button size="sm" variant="secondary" disabled={act.isPending} onClick={() => act.mutate({ id: t.accessId, action: 'request' })} data-testid={`button-request-${t.accessId}`}>Ask for access</Button>}
                      {['not_requested', 'requested', 'invitation_sent'].includes(t.state) && <Button size="sm" disabled={act.isPending} onClick={() => act.mutate({ id: t.accessId, action: 'report_access' })} data-testid={`button-can-login-${t.accessId}`}><CheckCircle2 /> I can log in</Button>}
                    </LayoutRow>
                  </LayoutStack>
                )}
              </li>
            );
          })}
        </Group>
      )}
      <p className="mt-3 px-1 text-small text-ink-muted">Never share a password, recovery code or sign-in code with anyone, including your manager, Dale or ProTech OS.</p>
    </OnbPage>
  );
}

// ---------------------------------------------------------------- help

type HelpRow = { id: string; category: string; description: string; urgency: string; isPrivate: boolean; status: string; createdAt: string; requester: string; mine: boolean };
const HELP_TONE: Record<string, StatusTone> = { open: 'warn', in_progress: 'info', resolved: 'ok' };
const HELP_LABEL: Record<string, string> = { open: 'Open', in_progress: 'Being handled', resolved: 'Resolved' };

export function HelpPage() {
  const a = useOnbAccess();
  const search = useSearch();
  const [scope, setScope] = useState<'mine' | 'queue'>(new URLSearchParams(search).get('scope') === 'queue' && a.manage ? 'queue' : 'mine');
  const { data, isLoading, error } = useQuery<HelpRow[]>({ queryKey: [`/api/onboarding/help?scope=${scope}`] });
  return (
    <OnbPage>
      <PageHeader title="Help" description="Ask your manager anything about your training, tools or the job." actions={<Button asChild size="sm"><Link href="/onboarding/help/new" data-testid="button-new-help"><LifeBuoy /> Ask for help</Link></Button>} />
      {data && <p className="mb-2 text-sm text-ink-muted" role="status">{data.filter(h => h.status !== 'resolved').length} open requests</p>}
      {a.manage && <Segmented aria-label="Show" className="mb-2" value={scope} onChange={setScope} options={[{ value: 'mine', label: 'Mine' }, { value: 'queue', label: 'Everyone’s', testId: 'seg-help-queue' }]} />}
      {isLoading && <Loading />}
      {error && <Problem error={error} />}
      {data && !data.length && <EmptyState icon={LifeBuoy} title="No help requests" description={scope === 'mine' ? 'Tap “Need a hand?” whenever you’re stuck.' : 'Requests from the team show here.'} />}
      {data && data.length > 0 && (
        <Group>
          {data.map((h) => (
            <Row key={h.id} icon={LifeBuoy} tone={HELP_TONE[h.status]} title={h.description} meta={[scope === 'queue' ? h.requester : null, h.category, h.isPrivate ? 'Private' : null, when(h.createdAt)].filter(Boolean).join(' · ')}
              end={<StatusBadge tone={HELP_TONE[h.status]}>{HELP_LABEL[h.status]}</StatusBadge>} href={`/onboarding/help/${h.id}`} testId={`row-help-${h.id}`} />
          ))}
        </Group>
      )}
    </OnbPage>
  );
}

export function NewHelpPage() {
  const search = useSearch();
  const step = new URLSearchParams(search).get('step');
  const [, go] = useLocation();
  const [category, setCategory] = useState<(typeof HELP_CATEGORIES)[number]>(step ? 'Lesson or quiz' : 'Field question');
  const [urgency, setUrgency] = useState<'low' | 'normal' | 'urgent'>('normal');
  const [text, setText] = useState('');
  const key = useRef(newKey());
  const { toast } = useToast();
  const qc = useQueryClient();
  const send = useMutation({
    mutationFn: () => post<{ id: string }>('/api/onboarding/help', { category, urgency, description: text, relatedTaskId: step, idempotencyKey: key.current }),
    onSuccess: async (r) => { await qc.invalidateQueries({ queryKey: ['/api/onboarding/help?scope=mine'] }); toast({ title: 'Sent', description: 'Your manager has it.' }); go(`/onboarding/help/${r.id}`); },
    onError: (err) => toast({ title: 'Not sent', description: errorText(err), variant: 'destructive' }),
  });
  const risky = /(password|passcode|code|pin)\b/i.test(text);
  return (
    <OnbPage>
      <PageHeader title="Ask for help" description="Saved first, then your manager is told in ProTech OS." />
      <LayoutStack space="section" className="rounded-xl bg-surface p-4 shadow-card">
        <div>
          <p className="mb-1.5 text-body-strong">What’s it about?</p>
          <RadioGroup aria-label="Category" value={category} onValueChange={value => setCategory(value as typeof category)}
            className="grid-cols-2 gap-1.5 max-[359px]:grid-cols-[2fr_3fr]">
            {HELP_CATEGORIES.map((c) => (
              <Label key={c} className={cn('flex min-h-11 min-w-0 cursor-pointer items-center gap-1.5 rounded-xl px-2 py-2 font-normal leading-5 max-[359px]:px-1.5',
                category === c ? 'bg-brand-soft text-brand-ink' : 'bg-surface-sunk text-ink hover:bg-surface-sunk/70')}>
                <RadioGroupItem value={c} data-testid={`help-cat-${c.split(' ')[0]}`} />
                <span className="min-w-0 [overflow-wrap:anywhere]">{c}</span>
              </Label>
            ))}
          </RadioGroup>
          {category === 'Private / accommodation' && <p className="mt-1.5 text-small text-ink-muted">Private: only your manager sees it.</p>}
        </div>
        <div>
          <FieldStack>
            <label htmlFor="help-text" className="block text-body-strong">What do you need?</label>
            <Textarea id="help-text" rows={4} value={text} onChange={(e) => setText(e.target.value)} data-testid="input-help-text" />
          </FieldStack>
          {risky && <p className="mt-1 text-small text-warn">Don’t include passwords, codes or a client’s security details.</p>}
        </div>
        <div><p className="mb-1.5 text-body-strong">How urgent?</p>
          <Segmented aria-label="How urgent" value={urgency} onChange={setUrgency} options={[{ value: 'low', label: 'Whenever' }, { value: 'normal', label: 'Today' }, { value: 'urgent', label: 'Urgent' }]} />
        </div>
        <Button className="self-start" onClick={() => send.mutate()} disabled={text.trim().length < 5 || send.isPending} data-testid="button-send-help">Send</Button>
      </LayoutStack>
    </OnbPage>
  );
}

type HelpDetail = HelpRow & { resolution: string | null; owner: string | null; taskTitle: string | null; canManage: boolean; comments: Array<{ id: string; author: string; body: string; createdAt: string }> };

export function HelpDetailPage({ id }: { id: string }) {
  const url = `/api/onboarding/help/${id}`;
  const { data, isLoading, error } = useQuery<HelpDetail>({ queryKey: [url] });
  const [reply, setReply] = useState('');
  const [resolution, setResolution] = useState('');
  const qc = useQueryClient();
  const { toast } = useToast();
  const refresh = () => qc.invalidateQueries({ queryKey: [url] });
  const comment = useMutation({ mutationFn: () => post(`${url}/comments`, { body: reply }), onSuccess: async () => { setReply(''); await refresh(); }, onError: (e) => toast({ title: 'Not sent', description: errorText(e), variant: 'destructive' }) });
  const status = useMutation({ mutationFn: (s: string) => patch(url, { status: s, resolution: resolution || null }), onSuccess: refresh, onError: (e) => toast({ title: 'Not saved', description: errorText(e), variant: 'destructive' }) });
  if (isLoading) return <OnbPage><Loading /></OnbPage>;
  if (error || !data) return <OnbPage><Problem error={error} /></OnbPage>;
  return (
    <OnbPage>
      <PageHeader title={data.category} description={[data.requester, when(data.createdAt), data.isPrivate ? 'Private' : null, data.owner ? `With ${data.owner}` : null].filter(Boolean).join(' · ')} actions={<StatusBadge tone={HELP_TONE[data.status]} testId="badge-help-status">{HELP_LABEL[data.status]}</StatusBadge>} />
      <div className="rounded-xl bg-surface p-4 shadow-card">
        <p className="whitespace-pre-wrap break-words text-body">{data.description}</p>
        {data.taskTitle && <p className="mt-2 text-small text-ink-muted">About: {data.taskTitle}</p>}
        {data.resolution && <p className="mt-2 rounded-lg bg-ok-soft px-3 py-2 text-small">Resolved: {data.resolution}</p>}
      </div>
      {data.comments.length > 0 && (
        <Group title="Replies">
          {data.comments.map((c) => <li key={c.id} className="px-4 py-2.5"><p className="text-small text-ink-muted">{c.author} · {when(c.createdAt)}</p><p className="whitespace-pre-wrap break-words text-body">{c.body}</p></li>)}
        </Group>
      )}
      {data.status !== 'resolved' && (
        <LayoutStack space="related" className="mt-4">
          <Textarea rows={3} value={reply} onChange={(e) => setReply(e.target.value)} placeholder="Write a reply" aria-label="Reply" data-testid="input-help-reply" />
          <Button className="self-start" variant="secondary" size="sm" onClick={() => comment.mutate()} disabled={reply.trim().length < 2 || comment.isPending} data-testid="button-help-reply">Reply</Button>
        </LayoutStack>
      )}
      {data.canManage && data.status !== 'resolved' && (
        <details className="mt-5 space-y-2 rounded-xl bg-surface p-4 shadow-card">
          <DisclosureSummary density="inline" className="py-1 font-medium">Manager actions</DisclosureSummary>
          <FieldStack>
            <label htmlFor="resolution" className="block text-body-strong">Resolution</label>
            <Input id="resolution" value={resolution} onChange={(e) => setResolution(e.target.value)} placeholder="How it was sorted out" data-testid="input-help-resolution" />
          </FieldStack>
          <LayoutRow>
            {data.status === 'open' && <Button variant="outline" size="sm" onClick={() => status.mutate('in_progress')} data-testid="button-help-take">I’m on it</Button>}
            <Button size="sm" onClick={() => status.mutate('resolved')} disabled={!resolution.trim() || status.isPending} data-testid="button-help-resolve">Resolve</Button>
          </LayoutRow>
        </details>
      )}
    </OnbPage>
  );
}

// ---------------------------------------------------------------- equipment, team

type Equip = { id: string; itemType: keyof typeof EQUIPMENT_TYPES; description: string; reference: string | null; condition: string; assignedOn: string; assignedByName: string; acknowledgedAt: string | null; returnStatus: string };

export function EquipmentPage() {
  const { data, isLoading, error } = useQuery<Equip[]>({ queryKey: ['/api/onboarding/equipment'] });
  const qc = useQueryClient();
  const confirm = useMutation({ mutationFn: (id: string) => post(`/api/onboarding/equipment/${id}/acknowledge`), onSuccess: () => qc.invalidateQueries({ queryKey: ['/api/onboarding/equipment'] }) });
  return (
    <OnbPage>
      <PageHeader title="My equipment" description="Tools, uniforms, keys and devices issued to you. Confirm each one when you have it." />
      {isLoading && <Loading />}
      {error && <Problem error={error} />}
      {data && !data.length && <EmptyState icon={Package} title="Nothing issued yet" description="Your manager records what they hand you, and it shows here." />}
      {data && data.length > 0 && (
        <Group>
          {data.map((e) => (
            <Row key={e.id} icon={Package} tone={e.acknowledgedAt ? 'ok' : 'warn'} title={<>{e.description}{e.reference && <span className="ml-2 text-sm text-ink-muted">{e.reference}</span>}</>}
              meta={<>{EQUIPMENT_TYPES[e.itemType]}{e.returnStatus !== 'issued' && ' · ' + e.returnStatus}<span className="block">{shortDate(e.assignedOn)} · From {e.assignedByName}</span></>}
              end={e.acknowledgedAt ? <StatusBadge tone="ok">Received</StatusBadge> : <Button size="sm" onClick={() => confirm.mutate(e.id)} disabled={confirm.isPending} data-testid={`button-equip-ack-${e.id}`}>I have it</Button>} />
          ))}
        </Group>
      )}
    </OnbPage>
  );
}

type TeamRow = { id: string; kind: string; name: string; nickname: string | null; title: string; bio: string | null; howToReach: string | null };

export function TeamPage() {
  const { data, isLoading, error } = useQuery<TeamRow[]>({ queryKey: ['/api/onboarding/team'] });
  return (
    <OnbPage>
      <PageHeader title="Team" description="Who you’ll work with, and who to ask." />
      {isLoading && <Loading />}
      {error && <Problem error={error} />}
      {data && (
        <Group>
          {data.map((t) => (
            <Row key={t.id} icon={t.kind === 'ai_assistant' ? Bot : UserRound} tone={t.kind === 'ai_assistant' ? 'info' : 'neutral'}
              title={<>{t.name}{t.nickname ? ` (“${t.nickname}”)` : ''}</>} meta={t.title}
              end={t.kind === 'ai_assistant' ? <StatusBadge tone="info" dot={false}>AI, not a person</StatusBadge> : undefined}>
              {t.bio && <span className="mt-1 block text-small text-ink">{t.bio}</span>}
              {t.howToReach && <span className="mt-0.5 block text-small text-ink-muted"><strong>Contact</strong> {/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t.howToReach) ? <a className="text-brand underline" href={'mailto:' + t.howToReach}>{t.howToReach}</a> : t.howToReach}</span>}
            </Row>
          ))}
        </Group>
      )}
    </OnbPage>
  );
}
