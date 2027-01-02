import { useRef, useState } from 'react';
import { useLocation } from 'wouter';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, ExternalLink, Plus } from 'lucide-react';
import { useAuth } from '@/hooks/use-auth';
import { useToast } from '@/hooks/use-toast';
import { ApiError, get, post } from '@/lib/api';
import { isIPhoneApp } from '@/lib/iphone-app';
import { GroupSection } from '@/components/ds/list';
import { StatusBadge, type StatusTone } from '@/components/ds/status-badge';
import { LoadError } from '@/components/load-error';
import { Button } from '@/components/ui/button';
import { rowPad } from '@/components/ui/collection-styles';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { DisclosureSummary } from '@/components/ui/disclosure';
import { FieldStack } from '@/components/ui/field-stack';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';
import { OverlayLayersProvider } from '@/components/ui/overlay-layers';
import { TextActionDialog } from '@/components/ui/text-action-dialog';
import { Textarea } from '@/components/ui/textarea';

export const developmentEndpoint = '/api/admin/feedback-development';
const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;
const statusLabels = {
  queued: ['Queued', 'neutral'], planning: ['Planning', 'info'], planned: ['Plan ready', 'warn'],
  building: ['Building', 'info'], testing: ['Testing', 'info'], releasing: ['Releasing', 'info'],
  live: ['Live', 'ok'], blocked: ['Needs input', 'warn'], declined: ['Declined', 'neutral'],
} satisfies Record<string, [string, StatusTone]>;
type Decision = 'plan' | 'build' | 'decline';
type Job = {
  id: string; kind: Decision; status: keyof typeof statusLabels; summary: string; instructions: string;
  threadId: string | null; demoSha: string | null; productionSha: string | null; updatedAt: string;
  snapshotReplyCount: number;
};
type Entry = { replyCount: number; revision: string; latest: Job | null; history: Job[] };
type Dashboard = { owner: boolean; connected: boolean; items: Record<string, Entry> };
const running = (job?: Job | null) => !!job && ['queued', 'planning', 'building', 'testing', 'releasing'].includes(job.status);

export function canDecide(job?: Job | null) {
  return !running(job) && job?.status !== 'live';
}

function hasCurrentPlan(job: Job | null, replyCount: number) {
  return job?.status === 'planned' && job.snapshotReplyCount === replyCount;
}

export function useDevelopment(ids?: string[], awaitingAssessment = false) {
  const { user } = useAuth();
  const query = ids?.filter(id => uuid.test(id)).join(',');
  return useQuery({
    queryKey: [developmentEndpoint, user?.id, query, awaitingAssessment],
    enabled: !!user?.isAdmin && ids !== undefined,
    queryFn: () => get<Dashboard>(developmentEndpoint + (query ? '?ids=' + query : '')),
    staleTime: 0, gcTime: 0,
    refetchInterval: ({ state: { data } }) => !data?.owner ? false :
      Object.values(data.items).some(item => running(item.latest)) ? 5_000 : 30_000,
  });
}

export function DevelopmentStatus({ job }: { job: Job }) {
  const [label, tone] = statusLabels[job.status];
  return <StatusBadge tone={tone} density="compact" testId="development-status">{label}</StatusBadge>;
}

const actions = {
  create: { label: 'New request', title: 'New request', confirm: 'Save request',
    description: 'Save an idea for review. This won’t start a build.' },
  plan: { label: 'Request plan', title: 'Request a plan', confirm: 'Request plan',
    description: 'Codex will review this conversation and suggest a plan. You decide whether to build it.' },
  build: { label: 'Approve & build', title: 'Approve this build?', confirm: 'Approve & build',
    description: 'Codex will use this conversation to build and test the change. Passing changes can go live automatically.' },
  decline: { label: 'Decline', title: 'Decline this request?', confirm: 'Decline request',
    description: 'Mark this request reviewed and close it without starting work. The sender won’t receive a reply.' },
};

type Message = { authorName: string; message: string };
type Preview = Message & { app: string; replyCount: number; plan?: string; question?: string };

type FormProps =
  | { action: 'create' }
  | { action: Decision; id: string; revision: string; ready: boolean; disabled: boolean; savedPlan: boolean; preview?: Preview };

function RequestDialog(props: FormProps) {
  const { action } = props;
  const { label, title, confirm, description } = actions[action];
  const cache = useQueryClient();
  const [, navigate] = useLocation();
  const [open, setOpen] = useState(false);
  const [revision, setRevision] = useState('');
  // The inbox has the original message. Load replies only for the selected request.
  const preview = props.action === 'build' ? props.preview : undefined;
  const thread = open && props.action === 'build' && preview?.replyCount ? '/api/feedback/' + props.id : null;
  const replies = useQuery({
    queryKey: [thread ?? 'inactive-feedback-preview'], enabled: !!thread,
    queryFn: () => get<{ replies: Message[] }>(thread!),
    gcTime: 0, staleTime: 0, retry: false,
  });
  const [app, setApp] = useState('');
  const [text, setText] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  const attempt = useRef<{ key: string; clientId: string } | null>(null);
  const refresh = () => {
    void cache.invalidateQueries({ queryKey: [developmentEndpoint] });
    void cache.invalidateQueries({ queryKey: ['/api/admin/feedback'] });
    if (props.action !== 'create') void cache.invalidateQueries({ queryKey: ['/api/feedback/' + props.id] });
  };
  const save = useMutation({
    networkMode: 'always', retry: false,
    mutationFn: () => {
      const body = props.action === 'create'
        ? { action, app: app.trim() || 'ProTech OS', message: text.trim() }
        : { action, feedbackId: props.id, revision, instructions: text.trim() };
      // A lost response must never create a second request or job.
      const key = JSON.stringify(body);
      if (attempt.current?.key !== key) attempt.current = { key, clientId: crypto.randomUUID() };
      return post<{ feedbackId: string }>(developmentEndpoint, { ...body, clientId: attempt.current.clientId });
    },
    onSuccess: ({ feedbackId }) => {
      attempt.current = null;
      setOpen(false);
      refresh();
      if (action === 'create') {
        void cache.invalidateQueries({ queryKey: ['/api/feedback'] });
        navigate('/feedback/' + feedbackId);
      }
    },
    onError: error => { if (error instanceof ApiError && error.status === 409) refresh(); },
  });
  const replyMismatch = !!thread && !!replies.data && replies.data.replies.length !== preview?.replyCount;
  const changed = props.action !== 'create' && (revision !== props.revision || !props.ready || replyMismatch);
  const unavailable = props.action !== 'create' && (changed || props.disabled || (!!thread && !replies.isSuccess));
  const rejected = save.error instanceof ApiError && save.error.status < 500;
  const alert = changed ? 'The conversation or status changed. Close this window and review the latest version.'
    : rejected ? save.error?.message : save.isError ? 'Couldn’t confirm that this was saved. Try again.' : null;
  const invalid = action === 'create' && (!text.trim() || /[\r\n?#/\\]/.test(app));

  return <OverlayLayersProvider layers={{ fitVisualViewport: true }}>
    <Dialog open={open} onOpenChange={next => {
      if (save.isPending) return;
      if (next) {
        save.reset();
        setApp('');
        if (props.action !== 'create') setRevision(props.revision);
        setText('');
        attempt.current = null;
      }
      if (!next && changed) refresh();
      setOpen(next);
    }}>
      <DialogTrigger asChild>
        <Button type="button" size="sm" inset="compact" data-testid={'development-' + action}
          disabled={props.action !== 'create' && props.disabled}
          variant={action === 'decline' ? 'destructive' : action === 'create' ? 'ghost' : action === 'plan' ? 'outline' : preview ? 'secondary' : 'default'}
          tone={action === 'create' ? 'brand' : undefined}>
          {action === 'create' && <Plus aria-hidden />}{label}
        </Button>
      </DialogTrigger>
      <DialogContent viewport="dynamic" inset="compact" className="gap-3" onOpenAutoFocus={event => {
        if (window.matchMedia('(max-width: 639px)').matches) {
          event.preventDefault();
          heading.current?.focus();
        }
      }}>
        <DialogHeader>
          <DialogTitle ref={heading} tabIndex={-1}>{title}</DialogTitle>
          <DialogDescription>{description}{props.action === 'build' && props.savedPlan && ' The latest plan is included.'}</DialogDescription>
        </DialogHeader>
        {preview && <LayoutStack space="related" className="max-h-[30dvh] overflow-y-auto overscroll-contain text-small [overflow-wrap:anywhere]">
          <p className="font-semibold">{preview.app} · {preview.authorName}</p>
          <p className="whitespace-pre-wrap">{preview.message}</p>
          {thread && (replies.isError ? <LoadError label="replies" error={replies.error} retry={replies.refetch} />
            : !replies.data ? <p role="status">Loading replies…</p>
            : replies.data.replies.map((reply, i) => <p key={i} className="whitespace-pre-wrap">
                <strong>{reply.authorName}</strong> · {reply.message}
              </p>))}
          {preview.plan && <><strong>Plan</strong><p className="whitespace-pre-wrap">{preview.plan}</p></>}
          {preview.question && <><strong>Needs input</strong><p className="whitespace-pre-wrap">{preview.question}</p></>}
        </LayoutStack>}
        {action === 'create' && <FieldStack>
          <Label htmlFor="feature-app">App (optional)</Label>
          <Input id="feature-app" placeholder="ProTech OS" maxLength={80} value={app}
            readOnly={save.isPending} onChange={e => setApp(e.target.value)} />
          {/[\r\n?#/\\]/.test(app) && <p className="text-small text-danger">Enter an app name without a link.</p>}
        </FieldStack>}
        <FieldStack>
          <Label htmlFor={'development-input-' + action}>
            {action === 'create' ? 'What should change?' : action === 'decline' ? 'Private reason (optional)' : 'Instructions for Codex (optional)'}
          </Label>
          <Textarea id={'development-input-' + action} rows={3} maxLength={action === 'create' ? 2000 : 4000}
            placeholder={action === 'create' ? 'Type or dictate a feature…' : undefined} readOnly={save.isPending}
            value={text} onChange={e => setText(e.target.value)} />
          {action !== 'decline' && <p className="text-small text-ink-muted">Leave out passwords and private client details.</p>}
        </FieldStack>
        {alert && <p role="alert" className="text-small text-danger">{alert}</p>}
        <DialogFooter layout="compact">
          <Button type="button" variant="outline" disabled={save.isPending} onClick={() => { if (changed) refresh(); setOpen(false); }}>Cancel</Button>
          <Button type="button" variant={action === 'decline' ? 'destructive' : 'default'} data-testid="development-confirm"
            disabled={save.isPending || invalid || unavailable} onClick={() => save.mutate()}>
            {save.isPending ? 'Saving…' : confirm}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </OverlayLayersProvider>;
}

export function InboxBuild({ note, entry, connected }: {
  note: Message & { id: string; app: string; replyCount: number }; entry: Entry; connected: boolean;
}) {
  const ready = note.replyCount === entry.replyCount;
  const savedPlan = hasCurrentPlan(entry.latest, note.replyCount);
  return <RequestDialog action="build" id={note.id} revision={entry.revision} savedPlan={savedPlan}
    ready={ready} disabled={!ready || !connected} preview={{
      ...note, plan: savedPlan ? entry.latest?.summary : undefined,
      question: entry.latest?.status === 'blocked' ? entry.latest.summary : undefined,
    }} />;
}

export function CreateFeature() {
  return <RequestDialog action="create" />;
}

function ThreadLink({ id }: { id: string }) {
  const [manual, setManual] = useState(false);
  const { toast } = useToast();
  if (!uuid.test(id)) return null;
  const link = 'codex://threads/' + id;
  const copyOnly = isIPhoneApp();
  return <LayoutRow space="tight">
    {!copyOnly && <Button asChild variant="link" size="inline"><a href={link}>Open in Codex <ExternalLink aria-hidden /></a></Button>}
    <Button type="button" variant="ghost" tone="brand" iconOnly={copyOnly ? undefined : 'always'} size="sm" inset="flush"
      aria-label="Copy Codex link"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(link);
          toast({ title: 'Codex link copied', description: 'Open it on the Mac running this job.' });
        } catch { setManual(true); }
      }}><Copy aria-hidden />{copyOnly && 'Copy Codex link'}</Button>
    <TextActionDialog open={manual} onOpenChange={setManual} title="Copy Codex link" label="Open on the Mac running this job" initialValue={link} readOnly />
  </LayoutRow>;
}

function RevisionLink({ sha, label }: { sha: string | null; label: string }) {
  return sha && /^[a-f0-9]{40}$/.test(sha)
    ? <Button asChild variant="link" size="inline">
        <a href={'https://github.com/protechaudiovideo/ProTech-os/commit/' + sha} target="_blank" rel="noreferrer">{label}<ExternalLink aria-hidden /></a>
      </Button> : null;
}

function JobDetails({ job }: { job: Job }) {
  return <LayoutStack space="tight" className="[overflow-wrap:anywhere]">
    <LayoutRow className="text-small text-ink-muted">
      <DevelopmentStatus job={job} />
      <time dateTime={job.updatedAt}>{new Date(job.updatedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</time>
    </LayoutRow>
    {job.status === 'queued' && <p className="text-small text-ink-muted">
      {job.kind === 'plan' ? 'Plan' : 'Build'} queued. Codex will pick it up when the Mac is available.
    </p>}
    {job.status === 'live' && job.demoSha && job.productionSha ? <>
      <p className="text-body">Release checks passed. Verified in production.</p>
      {job.summary && <details>
        <DisclosureSummary>Codex notes before testing</DisclosureSummary>
        <p className="whitespace-pre-wrap text-small">{job.summary}</p>
      </details>}
    </> : job.summary && <p className="whitespace-pre-wrap text-body">{job.summary}</p>}
    {job.instructions && <details>
      <DisclosureSummary>{job.kind === 'decline' ? 'Private reason' : 'Your instructions'}</DisclosureSummary>
      <p className="whitespace-pre-wrap text-small">{job.instructions}</p>
    </details>}
    {(job.threadId || job.demoSha || job.productionSha) && <LayoutRow>
      {job.threadId && <ThreadLink id={job.threadId} />}
      <RevisionLink sha={job.demoSha} label="Demo commit" />
      <RevisionLink sha={job.productionSha} label="Production commit" />
    </LayoutRow>}
  </LayoutStack>;
}

export function DevelopmentPanel({ id, replyCount, refreshThread, awaitingAssessment = false }: {
  awaitingAssessment?: boolean;
  id: string; replyCount: number; refreshThread: () => void;
}) {
  const { data, error, refetch } = useDevelopment([id], awaitingAssessment);
  if (error) return <LoadError label="development status" error={error} retry={refetch} />;
  const entry = data?.items[id];
  if (!data?.owner || !entry) return null;
  const { latest, revision, history } = entry;
  const ready = replyCount === entry.replyCount;
  const eligible = canDecide(latest);
  const savedPlan = hasCurrentPlan(latest, replyCount);
  return <GroupSection title="Development" bodyClassName={rowPad} testId="development-panel">
    <LayoutStack space="related">
      {latest && <JobDetails job={latest} />}
      {latest?.status === 'planned' && !savedPlan && <p className="text-small text-warn">
        This plan predates the latest reply. Request a new plan or build from the updated conversation.
      </p>}
      {!ready && <LayoutRow>
        <p className="text-small text-warn">Review the latest replies before deciding.</p>
        <Button type="button" variant="link" size="inline" onClick={() => { refreshThread(); void refetch(); }}>Refresh</Button>
      </LayoutRow>}
      {!data.connected && eligible && <p className="text-small text-warn">Connect the owner’s Codex account to plan or build.</p>}
      {eligible && <LayoutRow space="tight">
        {(['decline', 'plan', 'build'] as const).map(action =>
          <RequestDialog key={action} action={action} id={id} revision={revision} savedPlan={savedPlan}
            ready={ready} disabled={!ready || (action !== 'decline' && (!data.connected || awaitingAssessment))} />
        )}
      </LayoutRow>}
      {history.length > 1 && <details>
        <DisclosureSummary>Previous decisions ({history.length - 1})</DisclosureSummary>
        <LayoutStack>{history.slice(1).map(job => <JobDetails key={job.id} job={job} />)}</LayoutStack>
      </details>}
    </LayoutStack>
  </GroupSection>;
}
