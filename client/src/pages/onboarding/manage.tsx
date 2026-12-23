// Managers' screens (ONB-090..ONB-095): content (preview as a technician sees it, mark reviewed, a text revision with
// optional reassignment, retire), policies (publishing the approved text opens the acknowledgment steps) and the
// append-only audit trail.
import { useState } from 'react';
import { Link, useLocation } from 'wouter';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, BookOpen, CheckCircle2, ClipboardCheck, FileText, ScrollText, Shield } from 'lucide-react';
import { PageHeader } from '@/components/page-chrome';
import { BottomSheet, Segmented, StatusBadge } from '@/components/ds';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/hooks/use-toast';
import { post } from '@/lib/api';
import type { OnbContentBlock } from '@shared/schema';
import { errorText, Group, Loading, Md, OnbPage, Problem, Row, shortDate, when } from './common';
import { Blocks } from './step';
import { HandbookButton, trainingLabel, type TrainingReview } from './handbook';

type ContentRow = TrainingReview & { id: string; key: string; kind: string; topic: string | null; title: string; version: number | null; published: boolean };

export function ContentPage() {
  const { data, isLoading, error } = useQuery<ContentRow[]>({ queryKey: ['/api/onboarding/content'] });
  const [show, setShow] = useState<'review' | 'all' | 'retired'>('review');
  const rows = (data ?? []).filter((c) => show === 'all' || (show === 'retired' ? !c.published : c.published && !c.ownerApproved));
  const topics = [...new Set(rows.map((r) => r.topic ?? 'Other'))];
  const pending = (data ?? []).filter((c) => c.published && !c.ownerApproved).length;
  return (
    <OnbPage>
      <PageHeader title="Content" description="Managers review each training version. Only the owner can approve it." actions={<HandbookButton manage />} stats={data ? [{ value: pending, label: 'Needs approval', tone: pending ? 'warn' : 'ok' }, { value: data.length, label: 'Items' }] : undefined} />
      <Segmented aria-label="Show" value={show} onChange={setShow} options={[{ value: 'review', label: 'Needs approval' }, { value: 'all', label: 'All', testId: 'seg-content-all' }, { value: 'retired', label: 'Retired' }]} />
      {isLoading && <Loading />}
      {error && <Problem error={error} />}
      {data && !rows.length && <p className="py-8 text-center text-small text-ink-muted">{data.length ? <>{show === 'retired' ? 'Nothing retired.' : 'The owner has approved all published training.'} <button type="button" onClick={() => setShow('all')} className="min-h-10 px-2 font-medium text-brand-ink">View all items</button></> : 'No training content yet.'}</p>}
      {topics.map((t) => (
        <Group key={t} title={t}>
          {rows.filter((r) => (r.topic ?? 'Other') === t).map((c) => (
            <Row key={c.id} icon={c.kind === 'lesson' ? BookOpen : ClipboardCheck} tone={!c.published ? 'neutral' : c.ownerApproved ? 'ok' : 'warn'} title={c.title}
              meta={`${c.kind}${c.version ? ` · version ${c.version}` : ''}`}
              badge={<StatusBadge className="max-w-full whitespace-normal" tone={!c.published ? 'neutral' : c.ownerApproved ? 'ok' : 'warn'}>{!c.published ? 'Retired' : trainingLabel(c)}</StatusBadge>}
              href={`/onboarding/content/${c.id}`} testId={`row-content-${c.key}`} />
          ))}
        </Group>
      ))}
    </OnbPage>
  );
}

type Evidence = TrainingReview & { reviewedByName: string | null; ownerApprovedByName: string | null };

function decisionHistory(v: Evidence, includeLegacy = false) {
  return [
    v.reviewedAt ? `Reviewed${v.reviewedByName ? ' by ' + v.reviewedByName : ''} · ${when(v.reviewedAt)}` : null,
    v.ownerApprovedAt ? `Approved by ${v.ownerApprovedByName} · ${when(v.ownerApprovedAt)}` : null,
    includeLegacy && v.legacyUnverified ? 'Earlier approval unverified' : null,
  ].filter(Boolean).join(' · ');
}

type Preview = {
  canApprove: boolean;
  item: { id: string; key: string; kind: string; topic: string | null };
  version: Evidence & { id: string; title: string; summary: string | null; whyItMatters: string | null; estimatedMinutes: number; blocks: OnbContentBlock[]; status: string; version: number; rubric: Array<{ id: string; text: string; critical?: boolean }>; steps: Array<{ id: string; title: string }> };
  questions: Array<{ id: string; scenario: string | null; prompt: string; options: { id: string; text: string }[]; correctOptionIds: string[]; explanation: string; critical: boolean }>;
  history: Array<Evidence & { id: string; version: number; status: string; publishedAt: string | null; changeNote: string | null }>;
};

export function ContentItemPage({ id }: { id: string }) {
  const url = `/api/onboarding/content/${id}`;
  const { data, isLoading, error } = useQuery<Preview>({ queryKey: [url] });
  const qc = useQueryClient();
  const { toast } = useToast();
  const [editing, setEditing] = useState<Preview | null>(null);
  const [approving, setApproving] = useState<Preview['version'] | null>(null);
  const [, go] = useLocation();
  const done = async () => {
    await qc.invalidateQueries({ predicate: q => typeof q.queryKey[0] === 'string' && /^\/api\/onboarding\/(content|library|steps)\b/.test(q.queryKey[0]) });
  };
  const decision = useMutation({
    mutationFn: ({ action, versionId }: { action: 'approve' | 'review'; versionId: string }) => post(`${url}/${action}`, { versionId }),
    onSuccess: (_, { action }) => { toast({ title: action === 'approve' ? 'Training approved' : 'Reviewed · Awaiting owner approval' }); },
    onError: e => toast({ title: 'Decision not saved', description: errorText(e), variant: 'destructive' }),
    onSettled: async () => { setApproving(null); await done(); },
  });
  const retire = useMutation({ mutationFn: () => post(`${url}/retire`), onSuccess: async () => { await done(); go('/onboarding/content'); }, onError: (e) => toast({ title: 'Not retired', description: errorText(e), variant: 'destructive' }) });
  if (isLoading) return <OnbPage><Loading /></OnbPage>;
  if (error || !data) return <OnbPage><Problem error={error} /></OnbPage>;
  const v = data.version;
  return (
    <OnbPage>
      <Link href="/onboarding/content" className="mb-2 inline-flex min-h-9 items-center gap-1 text-small text-brand"><ArrowLeft className="size-4" /> Content</Link>
      <PageHeader title={v.title} description={`${data.item.kind} · version ${v.version} · ${v.estimatedMinutes} min`}
        actions={<>
          {v.status === 'published' && !v.reviewedAt && <Button className="min-h-11" onClick={() => decision.mutate({ action: 'review', versionId: v.id })} disabled={decision.isPending} data-testid="button-mark-reviewed"><CheckCircle2 /> Mark reviewed</Button>}
          {v.status === 'published' && v.reviewedAt && !v.ownerApproved && data.canApprove && <Button className="min-h-11" onClick={() => setApproving(v)} disabled={decision.isPending} data-testid="button-owner-approve">Approve training</Button>}
          {v.status === 'published' && <Button className="min-h-11" variant="outline" onClick={() => setEditing(data)} disabled={decision.isPending} data-testid="button-edit-content">Edit text</Button>}
        </>} />
      <div className="mb-4 flex flex-wrap items-center gap-2" aria-live="polite" data-testid="review-status">
        <StatusBadge className="max-w-full whitespace-normal" tone={v.ownerApproved ? 'ok' : 'warn'}>{trainingLabel(v)}</StatusBadge>
        {decisionHistory(v) && <span className="text-small text-ink-muted">{decisionHistory(v)}</span>}
      </div>
      {approving && <BottomSheet open onOpenChange={o => !o && setApproving(null)} title={`Approve training version ${approving.version}?`}
        description={approving.title} footer={<>
          <Button variant="outline" disabled={decision.isPending} onClick={() => setApproving(null)}>Cancel</Button>
          <Button onClick={() => decision.mutate({ action: 'approve', versionId: approving.id })} disabled={decision.isPending} data-testid="confirm-owner-approval">Approve this version</Button>
        </>}>
        <p className="text-body">This records your approval of the training. The team handbook in Notion has a separate review.</p>
      </BottomSheet>}
      {v.summary && <p className="mb-2 text-body">{v.summary}</p>}
      {v.whyItMatters && <p className="mb-4 text-small text-ink-muted"><span className="font-semibold text-ink">Why it matters: </span>{v.whyItMatters}</p>}
      <h2 className="mb-2 text-sm font-semibold text-ink-muted">Training preview · read only</h2>
      <Blocks blocks={v.blocks} readOnly />
      {data.questions.length > 0 && (
        <Group title={`Questions and answer key (${data.questions.length})`}>
          {data.questions.map((q, i) => (
            <li key={q.id} className="px-4 py-3">
              {q.scenario && <p className="mb-1 text-small text-ink-muted">{q.scenario}</p>}
              <p className="text-body-strong">{i + 1}. {q.prompt}{q.critical ? ' (safety-critical)' : ''}</p>
              <ul className="mt-1 space-y-0.5 text-small">{q.options.map((o) => <li key={o.id} className={q.correctOptionIds.includes(o.id) ? 'font-semibold text-ok' : 'text-ink-muted'}>{q.correctOptionIds.includes(o.id) ? '✓ ' : '· '}{o.text}</li>)}</ul>
              <p className="mt-1 text-small text-ink-muted">{q.explanation}</p>
            </li>
          ))}
        </Group>
      )}
      {v.rubric.length > 0 && <Group title="Rubric">{v.rubric.map((r) => <Row key={r.id} title={r.text} meta={r.critical ? 'Critical' : undefined} />)}</Group>}
      {v.steps.length > 0 && <Group title={`Practice day steps (${v.steps.length})`}>{v.steps.map((s) => <Row key={s.id} title={s.title} />)}</Group>}
      <Group title="Versions">{data.history.map((h) => <Row key={h.id} title={`Version ${h.version} · ${h.status}`} meta={[h.publishedAt ? shortDate(h.publishedAt) : null, h.changeNote, decisionHistory(h, true)].filter(Boolean).join(' · ')} />)}</Group>
      {v.status === 'published' && (
        <details className="mt-5 rounded-xl border p-3">
          <summary className="cursor-pointer py-1 text-sm font-semibold">Other actions</summary>
          <p className="my-3 text-small text-ink-muted">Retiring removes this item from the library. Assigned steps keep their copy.</p>
          <Button variant="outline" className="text-destructive" onClick={() => retire.mutate()} disabled={retire.isPending}>Retire this item</Button>
        </details>
      )}
      {editing && <EditSheet preview={editing} url={url} onClose={() => setEditing(null)} onDone={done} />}
    </OnbPage>
  );
}

function EditSheet({ preview, url, onClose, onDone }: { preview: Preview; url: string; onClose: () => void; onDone: () => Promise<void> }) {
  const v = preview.version;
  const [title, setTitle] = useState(v.title);
  const [summary, setSummary] = useState(v.summary ?? '');
  const [blocks, setBlocks] = useState<OnbContentBlock[]>(v.blocks);
  const [note, setNote] = useState('');
  const [reassign, setReassign] = useState(false);
  const [confirmSensitive, setConfirm] = useState(false);
  const { toast } = useToast();
  const save = useMutation({
    mutationFn: () => post<{ reassigned: number }>(`${url}/revision`, { title, summary: summary || null, whyItMatters: v.whyItMatters, estimatedMinutes: v.estimatedMinutes, blocks, changeNote: note, reassign, confirmSensitive, versionId: v.id }),
    onSuccess: async (r) => { await onDone(); toast({ title: 'Published', description: r.reassigned ? `${r.reassigned} people get the new version.` : 'New assignments get this version.' }); onClose(); },
    onError: (e) => toast({ title: 'Not published', description: errorText(e), variant: 'destructive' }),
  });
  const setMd = (i: number, md: string) => setBlocks((bs) => bs.map((b, j) => (j === i && (b.type === 'text' || b.type === 'callout') ? { ...b, md } : b)));
  const setList = (i: number, text: string) => setBlocks((bs) => bs.map((b, j) => (j === i && b.type === 'checklist' ? { ...b, items: text.split('\n').filter((l) => l.trim()).map((l, k) => ({ id: b.items[k]?.id ?? `${preview.item.key}-${k + 1}`, text: l.trim() })) } : b)));
  return (
    <BottomSheet open onOpenChange={(o) => !o && onClose()} title={<span className="flex items-center justify-between">Edit text<button type="button" onClick={onClose} className="min-h-10 px-2 text-sm text-brand md:hidden">Close</button></span>} description="Publishing creates a new training version that needs a fresh review and owner approval. Questions and rubric stay the same."  testId="sheet-edit-content"
      footer={<Button className="w-full sm:w-auto" disabled={note.trim().length < 3 || save.isPending} onClick={() => save.mutate()} data-testid="button-publish-revision">Publish</Button>}>
      <div className="space-y-3">
        <div><label htmlFor="ed-title" className="mb-1 block text-small font-medium">Title</label><Input id="ed-title" value={title} onChange={(e) => setTitle(e.target.value)} className="h-10 text-base md:text-sm" /></div>
        <div><label htmlFor="ed-summary" className="mb-1 block text-small font-medium">Summary</label><Textarea id="ed-summary" rows={2} value={summary} onChange={(e) => setSummary(e.target.value)} className="text-base md:text-sm" /></div>
        {blocks.map((b, i) => (b.type === 'text' || b.type === 'callout') ? (
          <div key={i}><label htmlFor={`ed-b${i}`} className="mb-1 block text-small font-medium">{b.type === 'callout' ? `Note (${b.tone})` : 'Text'}</label><Textarea id={`ed-b${i}`} rows={5} value={b.md} onChange={(e) => setMd(i, e.target.value)} className="text-base md:text-sm" /></div>
        ) : b.type === 'checklist' ? (
          <div key={i}><label htmlFor={`ed-b${i}`} className="mb-1 block text-small font-medium">Checklist (one per line)</label><Textarea id={`ed-b${i}`} rows={4} value={b.items.map((x) => x.text).join('\n')} onChange={(e) => setList(i, e.target.value)} className="text-base md:text-sm" /></div>
        ) : null)}
        <div><label htmlFor="ed-note" className="mb-1 block text-small font-medium">What changed</label><Input id="ed-note" value={note} onChange={(e) => setNote(e.target.value)} className="h-10 text-base md:text-sm" data-testid="input-change-note" /></div>
        <label className="flex min-h-12 cursor-pointer items-start gap-3 rounded-xl bg-surface-sunk p-3 text-body"><Checkbox checked={reassign} onCheckedChange={(x) => setReassign(!!x)} className="mt-0.5" /><span>Give everyone who has this step the new version (their earlier completion is kept on record)</span></label>
        <label className="flex min-h-12 cursor-pointer items-start gap-3 rounded-xl bg-surface-sunk p-3 text-body"><Checkbox checked={confirmSensitive} onCheckedChange={(x) => setConfirm(!!x)} className="mt-0.5" /><span>If it mentions costs, pay or bank terms: I confirm it was written for technicians</span></label>
      </div>
    </BottomSheet>
  );
}

type PolicyRow = { id: string; key: string; title: string; appliesTo: string; version: number | null; placeholder: boolean; body: string | null; publishedByName: string | null; publishedAt: string | null };

export function PoliciesPage() {
  const { data, isLoading, error } = useQuery<PolicyRow[]>({ queryKey: ['/api/onboarding/policies'] });
  const [open, setOpen] = useState<PolicyRow | null>(null);
  return (
    <OnbPage>
      <PageHeader title="Policies" description="Acknowledgment steps stay closed until the approved text is published here." />
      {isLoading && <Loading />}
      {error && <Problem error={error} />}
      {data && (
        <Group>
          {data.map((p) => (
            <Row key={p.id} icon={Shield} tone={p.placeholder ? 'warn' : 'ok'} title={p.title}
              meta={<>{p.appliesTo === 'all' ? 'Everyone' : p.appliesTo === 'contractor' ? 'Contractors' : 'Employees'}{p.version != null && ' · Version ' + p.version}
                {p.publishedAt && <span className="block">Updated {shortDate(p.publishedAt)}{p.publishedByName && ' by ' + p.publishedByName}</span>}</>}
              end={<StatusBadge tone={p.placeholder ? 'warn' : 'ok'}>{p.placeholder ? 'Text needed' : 'Published'}</StatusBadge>} onClick={() => setOpen(p)} testId={`row-policy-${p.key}`} />
          ))}
        </Group>
      )}
      {open && <PolicySheet p={open} onClose={() => setOpen(null)} />}
    </OnbPage>
  );
}

function PolicySheet({ p, onClose }: { p: PolicyRow; onClose: () => void }) {
  const [view, setView] = useState<'edit' | 'preview'>('edit');
  const [body, setBody] = useState(p.body ?? '');
  const qc = useQueryClient();
  const { toast } = useToast();
  const save = useMutation({
    mutationFn: () => post(`/api/onboarding/policies/${p.id}`, { body }),
    onSuccess: async () => { await qc.invalidateQueries({ queryKey: ['/api/onboarding/policies'] }); toast({ title: 'Policy published' }); onClose(); },
    onError: (e) => toast({ title: 'Not published', description: errorText(e), variant: 'destructive' }),
  });
  return (
    <BottomSheet open onOpenChange={(o) => !o && onClose()} title={p.title} description={'New version ' + ((p.version ?? 0) + 1) + ' · Earlier acknowledgments stay on their version.'} testId="sheet-policy"
      footer={<Button className="w-full sm:w-auto" disabled={body.trim().length < 40 || save.isPending} onClick={() => save.mutate()} data-testid="button-publish-policy">Publish</Button>}>
      <Segmented aria-label="Policy view" value={view} onChange={setView} fill options={[{ value: 'edit', label: 'Edit' }, { value: 'preview', label: 'Preview' }]} />
      {view === 'edit' ? <Textarea rows={12} value={body} onChange={(e) => setBody(e.target.value)} aria-label="Policy text" className="mt-3 text-base md:text-sm" data-testid="input-policy-body" />
        : <div className="mt-3">{body ? <Md>{body}</Md> : 'No text yet.'}</div>}
      {body.trim().length < 40 && <p className="mt-2 text-small text-ink-muted">Enter at least 40 characters to publish.</p>}
    </BottomSheet>
  );
}

type AuditRow = { id: string; action: string; actorName: string; subject: string | null; reason: string | null; entityType: string; createdAt: string };

export function AuditPage() {
  const { data, isLoading, error } = useQuery<AuditRow[]>({ queryKey: ['/api/onboarding/audit'] });
  return (
    <OnbPage>
      <PageHeader title="Audit trail" description="Every approval, sign-off and change. It can’t be edited or deleted, even in the database." />
      {isLoading && <Loading />}
      {error && <Problem error={error} />}
      {data && (
        <Group>
          {data.length ? data.map((a) => (
            <Row key={a.id} icon={a.entityType === 'readiness_decision' ? Shield : a.action.startsWith('content') ? FileText : ScrollText} tone="neutral"
              title={`${a.action.replace(/[._-]/g, ' ').replace(/^./, c => c.toUpperCase())}${a.subject ? `: ${a.subject}` : ''}`} meta={`${when(a.createdAt)} · ${a.actorName}${a.reason ? ` · ${a.reason}` : ''}`} />
          )) : <li className="px-4 py-3 text-small text-ink-muted">Nothing yet.</li>}
        </Group>
      )}
    </OnbPage>
  );
}
