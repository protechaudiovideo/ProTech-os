// One step (ONB-010..ONB-025): lessons with a checklist that autosaves, quizzes and scenario sets graded on the server
// (explanations shown after sending), the practice day, the ProTech Academy check, policies, outside paperwork,
// practical submissions, and check-ins. Same flows as Launchpad, on the kit.
import { scrollPageTop } from '@/lib/scroll-page';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'wouter';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Check, CheckCircle2, ExternalLink, Info, LifeBuoy, ShieldAlert, X } from 'lucide-react';
import { PageHeader } from '@/components/page-chrome';
import { StatusBadge } from '@/components/ds';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { FieldStack } from '@/components/ui/field-stack';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { moveRadioChoice, RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/hooks/use-toast';
import { post } from '@/lib/api';
import { cn } from '@/lib/utils';
import { KIND_LABEL, type OnbTaskView } from '@shared/onboarding';
import type { OnbContentBlock, OnbRubricItem } from '@shared/schema';
import { errorText, Loading, Md, newKey, OnbPage, Problem, StepBadge } from './common';

import { trainingLabel, type TrainingReview } from './handbook';

interface StepData {
  step: OnbTaskView | null;
  content: null | TrainingReview & {
    id: string; version: number; title: string; summary: string | null; whyItMatters: string | null; estimatedMinutes: number; blocks: OnbContentBlock[];
    steps: Array<{ id: string; title: string; md: string; trainingData?: Record<string, string>; question?: { prompt: string; options: { id: string; text: string }[] }; freeText?: { label: string; minLength: number } }>;
    rubric: OnbRubricItem[]; passMark: number;
  };
  questions: Array<{ id: string; kind: string; scenario: string | null; prompt: string; options: { id: string; text: string }[]; critical: boolean; multi: boolean }>;
  attempts: Array<{ id: string; score: number; passed: boolean; at: string }>;
  progress: { data: Record<string, unknown>; version: number };
  policy: null | { title: string; body: string | null; version: number; placeholder: boolean };
  guide: { url: string | null; chapters: { title: string; url: string }[] };
}

const CALLOUT = {
  info: { icon: Info, cls: 'bg-brand-soft text-brand-ink' },
  training: { icon: Info, cls: 'bg-brand-soft text-brand-ink' },
  warning: { icon: AlertTriangle, cls: 'bg-warn-soft text-ink' },
  safety: { icon: ShieldAlert, cls: 'bg-danger-soft text-ink' },
} as const;

export function Blocks({ blocks, checked, onToggle, readOnly }: { blocks: OnbContentBlock[]; checked?: Set<string>; onToggle?: (id: string) => void; readOnly?: boolean }) {
  return (
    <div className="space-y-4">
      {blocks.map((b, i) => {
        if (b.type === 'text') return <Md key={i}>{b.md}</Md>;
        if (b.type === 'callout') {
          const c = CALLOUT[b.tone];
          return (
            <div key={i} className={cn('flex gap-2.5 rounded-xl px-3.5 py-3', c.cls)}>
              <c.icon aria-hidden className="mt-0.5 size-4 shrink-0" />
              <Md className="text-[14px] leading-[20px] text-inherit">{b.md}</Md>
            </div>
          );
        }
        if (b.type === 'checklist') {
          return (
            <ul key={i} className="divide-y divide-line overflow-hidden rounded-xl bg-surface shadow-card" data-testid="list-checklist">
              {b.items.map((it) => (
                <li key={it.id}>
                  <label className="flex min-h-11 cursor-pointer items-start gap-3 px-4 py-2.5">
                    <Checkbox checked={checked?.has(it.id) ?? false} disabled={readOnly || !onToggle} onCheckedChange={() => onToggle?.(it.id)} className="mt-0.5" data-testid={`check-${it.id}`} />
                    <span className="text-body text-ink">{it.text}</span>
                  </label>
                </li>
              ))}
            </ul>
          );
        }
        if (b.type === 'steps') {
          return (
            <ol key={i} className="space-y-3">
              {b.items.map((s, si) => (
                <li key={si} className="flex gap-3">
                  <span aria-hidden className="flex size-6 shrink-0 items-center justify-center rounded-full bg-surface-sunk text-label text-ink-muted">{si + 1}</span>
                  <div className="min-w-0"><p className="text-body-strong text-ink">{s.title}</p><Md className="text-small text-ink-muted">{s.md}</Md></div>
                </li>
              ))}
            </ol>
          );
        }
        if (b.type === 'link') {
          return (
            <a key={i} href={b.url} target="_blank" rel="noreferrer" className="flex min-h-11 items-center gap-3 rounded-xl bg-surface px-4 py-2.5 text-brand shadow-card hover:bg-surface-sunk/60" data-testid="link-block">
              <ExternalLink aria-hidden className="size-4 shrink-0" /><span className="min-w-0 break-words text-[15px] font-medium">{b.label}</span>
            </a>
          );
        }
        if (b.type === 'video') return <video key={i} controls preload="none" className="w-full rounded-xl" src={b.url} title={b.title} />;
        if (b.type === 'image') return <figure key={i}><img src={b.url} alt={b.alt} className="w-full rounded-xl" />{b.caption && <figcaption className="mt-1 text-small text-ink-muted">{b.caption}</figcaption>}</figure>;
        return null;
      })}
    </div>
  );
}

export function StepPage({ id }: { id: string }) {
  const url = `/api/onboarding/steps/${id}`;
  const { data, isLoading, error } = useQuery<StepData>({ queryKey: [url] });
  if (isLoading) return <OnbPage><Loading /></OnbPage>;
  if (error || !data?.step) return <OnbPage><Problem error={error ?? new Error('Step not found.')} /></OnbPage>;
  const v = data.step;
  const c = data.content;
  return (
    <OnbPage>
      <PageHeader
        title={v.title}
        description={[KIND_LABEL[v.kind], (c?.estimatedMinutes ?? v.estimatedMinutes) ? `${c?.estimatedMinutes ?? v.estimatedMinutes} min` : null, v.helperLabel].filter(Boolean).join(' · ')}
        actions={<StepBadge v={v} />}
      />
      {c && !c.ownerApproved && <p className="-mt-3 mb-4 text-small text-ink-muted" data-testid="text-proposed">{trainingLabel(c)} · Training only.</p>}
      {v.waitingOn && !v.done && v.waitingOn !== 'mentor' && (
        <div className="mb-4 rounded-xl bg-warn-soft px-4 py-3 text-small text-ink" data-testid="text-waiting">{v.waitingReason}</div>
      )}
      {v.status === 'not_applicable' && <div className="mb-4 rounded-xl bg-surface-sunk px-4 py-3 text-small">Not needed: {v.notApplicableReason}</div>}
      {c?.summary && <p className="mb-2 text-body text-ink">{c.summary}</p>}
      {c?.whyItMatters && <p className="mb-4 text-small text-ink-muted"><span className="font-semibold text-ink">Why it matters: </span>{c.whyItMatters}</p>}
      {v.description && !c && <Md className="mb-4">{v.description}</Md>}
      <StepBody data={data} url={url} />
      <div className="mt-8 flex justify-center">
        <Button variant="outline" size="sm" asChild><Link href={`/onboarding/help/new?step=${v.id}`} data-testid="link-step-help"><LifeBuoy /> Need a hand with this?</Link></Button>
      </div>
    </OnbPage>
  );
}

function useRefresh(url: string) {
  const qc = useQueryClient();
  return () => Promise.all([qc.invalidateQueries({ queryKey: [url] }), qc.invalidateQueries({ queryKey: ['/api/onboarding/me'] })]);
}

function StepBody({ data, url }: { data: StepData; url: string }) {
  const v = data.step!;
  switch (v.kind) {
    case 'lesson': return <Lesson data={data} url={url} />;
    case 'quiz': case 'scenario': case 'guide': return <Quiz data={data} url={url} />;
    case 'simulation': return <PracticeDay data={data} url={url} />;
    case 'practical': return <Practical data={data} url={url} />;
    case 'acknowledgment': return <Policy data={data} url={url} />;
    case 'external_doc': return <Paperwork data={data} url={url} />;
    case 'app_access': return <Button variant="secondary" asChild><Link href="/onboarding/tools" data-testid="link-to-tools">Open Tools</Link></Button>;
    default: return data.content ? <Blocks blocks={data.content.blocks} readOnly /> : <p className="text-small text-ink-muted">{v.done ? 'Done.' : 'Your manager records this with you.'}</p>;
  }
}

function Lesson({ data, url }: { data: StepData; url: string }) {
  const v = data.step!;
  const { toast } = useToast();
  const refresh = useRefresh(url);
  const [checked, setChecked] = useState<Set<string>>(() => new Set(((data.progress.data.checked as string[] | undefined) ?? [])));
  const version = useRef(data.progress.version);
  const [saving, setSaving] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const blocks = data.content?.blocks ?? [];
  const required = useMemo(() => blocks.flatMap((b) => (b.type === 'checklist' ? b.items.map((i) => i.id) : [])), [blocks]);
  const allTicked = required.every((id) => checked.has(id));
  const toggle = async (id: string) => {
    const next = new Set(checked);
    if (next.has(id)) next.delete(id); else next.add(id);
    setChecked(next);
    setSaving('saving');
    try {
      const r = await post<{ version: number }>(`${url}/progress`, { data: { checked: [...next] }, version: version.current });
      version.current = r.version;
      setSaving('saved');
    } catch (err) {
      setSaving('error');
      toast({ title: 'Not saved', description: errorText(err), variant: 'destructive' });
    }
  };
  const done = useMutation({
    mutationFn: () => post(`${url}/complete-lesson`),
    onSuccess: async () => { await refresh(); toast({ title: 'Lesson done' }); },
    onError: (err) => toast({ title: 'Not yet', description: errorText(err), variant: 'destructive' }),
  });
  return (
    <>
      {!!required.length && !v.done && <p className="my-2 text-small text-ink-muted" role="status">
        {required.filter(id => checked.has(id)).length} of {required.length} complete · {allTicked ? 'Review your work before marking the lesson done.' : 'Check each item as you finish it.'}
      </p>}
      <Blocks blocks={blocks} checked={checked} onToggle={v.done || !v.actionable ? undefined : toggle} readOnly={v.done} />
      {!v.done && v.actionable && (
        <div className="mt-5 flex items-center gap-3">
          <Button onClick={() => done.mutate()} disabled={!allTicked || done.isPending} data-testid="button-complete-lesson"><Check /> Mark lesson done</Button>
          <span className="text-small text-ink-muted" aria-live="polite">{saving === 'saving' ? 'Saving…' : saving === 'saved' ? 'Saved' : saving === 'error' ? 'Not saved' : required.length && !allTicked ? 'Tick each item first' : ''}</span>
        </div>
      )}
    </>
  );
}

type Grade = { scorePercent: number; passed: boolean; criticalMissed: boolean; passMark: number; feedback: Array<{ questionId: string; correct: boolean; correctOptionIds: string[]; explanation: string; critical: boolean }> };

function Quiz({ data, url }: { data: StepData; url: string }) {
  const v = data.step!;
  const { toast } = useToast();
  const refresh = useRefresh(url);
  const [answers, setAnswers] = useState<Record<string, string[]>>({});
  const [read, setRead] = useState(false);
  const [result, setResult] = useState<Grade | null>(null);
  const key = useRef(newKey());
  const send = useMutation({
    mutationFn: () => post<Grade>(`${url}/quiz`, { answers, idempotencyKey: key.current, guideAcknowledged: v.kind === 'guide' ? read : undefined }),
    onSuccess: async (r) => { setResult(r); key.current = newKey(); await refresh(); scrollPageTop('smooth'); },
    onError: (err) => toast({ title: 'Not sent', description: errorText(err), variant: 'destructive' }),
  });
  const fb = new Map(result?.feedback.map((f) => [f.questionId, f]) ?? []);
  const canAnswer = !v.done && v.actionable && !result?.passed;
  const allAnswered = data.questions.every((q) => (answers[q.id] ?? []).length > 0);
  return (
    <>
      {data.content && data.content.blocks.length > 0 && <div className="mb-5"><Blocks blocks={data.content.blocks} readOnly /></div>}
      {v.kind === 'guide' && data.guide.chapters.length > 0 && (
        <details className="mb-5 rounded-xl bg-surface shadow-card">
          <summary className="flex min-h-11 cursor-pointer items-center px-4 text-body-strong">All ProTech Academy modules</summary>
          <ul className="divide-y divide-line border-t border-line">{data.guide.chapters.map((ch) => <li key={ch.url}><a href={ch.url} target="_blank" rel="noreferrer" className="flex min-h-11 items-center gap-2 px-4 text-[15px] text-brand"><ExternalLink className="size-4 shrink-0" />{ch.title}</a></li>)}</ul>
        </details>
      )}
      {result && (
        <div className={cn('mb-5 rounded-xl px-4 py-3', result.passed ? 'bg-ok-soft' : 'bg-warn-soft')} data-testid="quiz-result" role="status">
          <p className="text-body-strong text-ink">{result.passed ? `Passed: ${result.scorePercent}%` : `${result.scorePercent}%. You need ${result.passMark}%${result.criticalMissed ? ' and every safety-critical question right' : ''}.`}</p>
          <p className="text-small text-ink-muted">{result.passed ? 'Nice work. The explanations are below.' : 'Read the explanations below, then try again.'}</p>
        </div>
      )}
      {v.done && !result && <p className="mb-4 text-small text-ink-muted">Passed{data.attempts.find((a) => a.passed) ? ` with ${data.attempts.find((a) => a.passed)!.score}%` : ''}.</p>}
      <ol className="space-y-5">
        {data.questions.map((q, qi) => {
          const f = fb.get(q.id);
          const picked = answers[q.id] ?? [];
          return (
            <li key={q.id} className="rounded-xl bg-surface p-4 shadow-card" data-testid={`question-${qi}`}>
              {q.scenario && <p className="mb-2 rounded-lg bg-surface-sunk px-3 py-2 text-small text-ink">{q.scenario}</p>}
              <p className="text-body-strong text-ink">{qi + 1}. {q.prompt}{q.critical && <StatusBadge tone="danger" className="ml-2 align-middle" dot={false}>Safety-critical</StatusBadge>}</p>
              {q.multi && <p className="text-small text-ink-muted">Choose every answer that applies.</p>}
              <div className="mt-2 space-y-1.5" role={q.multi ? 'group' : 'radiogroup'} aria-label={`Question ${qi + 1}`}
                onKeyDown={q.multi ? undefined : moveRadioChoice}>
                {q.options.map((o) => {
                  const on = picked.includes(o.id);
                  const right = f?.correctOptionIds.includes(o.id);
                  const feedback = right ? 'Correct answer' : f && on ? 'Incorrect answer' : undefined;
                  const row = cn('flex min-h-11 w-full items-start gap-2.5 rounded-lg px-3 py-2 text-left text-sm font-normal leading-5 transition-colors',
                    f ? (right ? 'bg-ok-soft text-ink' : on ? 'bg-danger-soft text-ink' : 'bg-surface-sunk/60 text-ink-muted') : on ? 'bg-brand-soft text-brand-ink' : 'bg-surface-sunk/60 text-ink hover:bg-surface-sunk');
                  if (q.multi) return (
                    <Label key={o.id} className={cn(row, canAnswer && 'cursor-pointer')}>
                      <Checkbox className="mt-0.5" checked={on} disabled={!canAnswer} aria-description={feedback}
                        onCheckedChange={checked => setAnswers(a => ({ ...a, [q.id]: checked ? [...picked, o.id] : picked.filter(x => x !== o.id) }))}
                        data-testid={`option-${qi}-${o.id}`} />
                      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{o.text}</span>
                      {right ? <Check aria-hidden className="mt-0.5 size-4 shrink-0 text-ok" /> : f && on && <X aria-hidden className="mt-0.5 size-4 shrink-0 text-danger" />}
                    </Label>
                  );
                  // Keep the full scored radio row. A check marks the correct
                  // answer even when the trainee chose a different option.
                  return (
                    <button
                      key={o.id}
                      type="button"
                      role="radio"
                      aria-checked={on}
                      aria-description={feedback}
                      tabIndex={canAnswer && (picked[0] ?? q.options[0]?.id) === o.id ? 0 : -1}
                      disabled={!canAnswer}
                      onClick={() => setAnswers(a => ({ ...a, [q.id]: [o.id] }))}
                      className={row}
                      data-testid={`option-${qi}-${o.id}`}
                    >
                      <span aria-hidden className={cn('mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border', on ? 'border-current' : 'border-control-border')}>
                        {f ? (right ? <Check className="size-3.5" /> : on ? <X className="size-3.5" /> : null) : on && <span className="size-2.5 rounded-full bg-current" />}
                      </span>
                      <span className="min-w-0 [overflow-wrap:anywhere]">{o.text}</span>
                    </button>
                  );
                })}
              </div>
              {f && <p className="mt-2 text-small text-ink-muted" data-testid={`explanation-${qi}`}><span className="font-semibold text-ink">{f.correct ? 'Right. ' : 'Not quite. '}</span>{f.explanation}</p>}
            </li>
          );
        })}
      </ol>
      {!v.done && v.actionable && !result?.passed && (
        <div className="mt-5 space-y-3">
          {v.kind === 'guide' && (
            <label className="flex items-start gap-3 rounded-xl bg-surface px-4 py-3 shadow-card">
              <Checkbox checked={read} onCheckedChange={(x) => setRead(!!x)} className="mt-0.5" data-testid="check-guide-read" />
              <span className="text-body">I’ve read the ProTech Academy modules this step asks for.</span>
            </label>
          )}
          <div className="flex flex-wrap gap-2">
            {result && !result.passed && <Button variant="outline" onClick={() => { setResult(null); setAnswers({}); }} data-testid="button-retry">Try again</Button>}
            {!result && <Button onClick={() => send.mutate()} disabled={!allAnswered || send.isPending || (v.kind === 'guide' && !read)} data-testid="button-submit-quiz">Check my answers</Button>}
          </div>
        </div>
      )}
    </>
  );
}

function PracticeDay({ data, url }: { data: StepData; url: string }) {
  const v = data.step!;
  const { toast } = useToast();
  const refresh = useRefresh(url);
  const steps = data.content?.steps ?? [];
  const saved = data.progress.data as { answers?: Record<string, string>; notes?: Record<string, string> };
  const [i, setI] = useState(0);
  const [answers, setAnswers] = useState<Record<string, string>>(saved.answers ?? {});
  const [notes, setNotes] = useState<Record<string, string>>(saved.notes ?? {});
  const [result, setResult] = useState<null | { passed: boolean; scorePercent: number; passMark: number; feedback: Array<{ stepId: string; correct: boolean | null; explanation: string | null; problem?: string }> }>(null);
  useEffect(() => { scrollPageTop(); }, [i]);
  const send = useMutation({
    mutationFn: () => post<NonNullable<typeof result>>(`${url}/simulation`, { answers, notes }),
    onSuccess: async (r) => { setResult(r); await refresh(); },
    onError: (err) => toast({ title: 'Not sent', description: errorText(err), variant: 'destructive' }),
  });
  if (!steps.length) return null;
  const s = steps[i]!;
  const f = result?.feedback.find((x) => x.stepId === s.id);
  const last = i === steps.length - 1;
  const locked = v.done || !v.actionable;
  return (
    <>
      <div className="mb-4 rounded-xl bg-brand-soft px-4 py-2.5 text-small text-brand-ink">Practice only: the Training Residence is made up. Nothing here reaches a real job, client or app.</div>
      {result && (
        <div className={cn('mb-4 rounded-xl px-4 py-3', result.passed ? 'bg-ok-soft' : 'bg-warn-soft')} role="status" data-testid="sim-result">
          <p className="text-body-strong">{result.passed ? `Practice day passed: ${result.scorePercent}%` : `${result.scorePercent}%. You need ${result.passMark}% and every written step filled in.`}</p>
        </div>
      )}
      <p className="text-small text-ink-muted">Step {i + 1} of {steps.length}</p>
      <h2 className="mb-2 break-words text-title text-ink">{s.title}</h2>
      <Md>{s.md}</Md>
      {s.trainingData && (
        <dl className="mt-3 divide-y divide-line overflow-hidden rounded-xl bg-surface text-small shadow-card">
          {Object.entries(s.trainingData).map(([k, val]) => <div key={k} className="flex gap-3 px-4 py-2"><dt className="w-32 shrink-0 text-ink-muted">{k}</dt><dd className="min-w-0 break-words text-ink">{val}</dd></div>)}
        </dl>
      )}
      {s.question && (
        <div className="mt-4">
          <p className="mb-2 text-body-strong">{s.question.prompt}</p>
          <RadioGroup key={s.id} aria-label={s.question.prompt} disabled={locked} value={answers[s.id] ?? ''}
            onValueChange={value => setAnswers(a => ({ ...a, [s.id]: value }))} className="gap-1.5">
            {s.question.options.map((o) => (
              <Label key={o.id} className={cn('flex min-h-11 min-w-0 items-center gap-2 rounded-lg px-3 py-2 font-normal leading-5',
                !locked && 'cursor-pointer', answers[s.id] === o.id ? 'bg-brand-soft text-brand-ink' : 'bg-surface-sunk/60 hover:bg-surface-sunk')}>
                <RadioGroupItem value={o.id} data-testid={`sim-option-${s.id}-${o.id}`} />
                <span className="min-w-0 [overflow-wrap:anywhere]">{o.text}</span>
              </Label>
            ))}
          </RadioGroup>
        </div>
      )}
      {s.freeText && (
        <div className="mt-4">
          <FieldStack>
            <label className="block text-body-strong" htmlFor={`note-${s.id}`}>{s.freeText.label}</label>
            <Textarea id={`note-${s.id}`} value={notes[s.id] ?? ''} disabled={locked} onChange={(e) => setNotes((n) => ({ ...n, [s.id]: e.target.value }))} rows={4} data-testid={`sim-note-${s.id}`} />
          </FieldStack>
          <p className="mt-1 text-small text-ink-muted">At least {s.freeText.minLength} characters ({(notes[s.id] ?? '').trim().length} so far).</p>
        </div>
      )}
      {f && (f.explanation || f.problem) && <p className={cn('mt-3 text-small', f.correct ? 'text-ink-muted' : 'text-danger')}>{f.problem ?? f.explanation}</p>}
      <div className="mt-5 flex flex-wrap gap-2">
        {i > 0 && <Button variant="outline" onClick={() => setI(i - 1)} data-testid="button-sim-back">Back</Button>}
        {!last && <Button onClick={() => setI(i + 1)} data-testid="button-sim-next">Next</Button>}
        {last && !locked && <Button onClick={() => send.mutate()} disabled={send.isPending} data-testid="button-sim-submit">Finish the day</Button>}
      </div>
    </>
  );
}

function Practical({ data, url }: { data: StepData; url: string }) {
  const v = data.step!;
  const { toast } = useToast();
  const refresh = useRefresh(url);
  const [body, setBody] = useState('');
  const [link, setLink] = useState('');
  const key = useRef(newKey());
  const send = useMutation({
    mutationFn: () => post(`${url}/practical`, { body, evidenceUrl: link.trim() || null, idempotencyKey: key.current }),
    onSuccess: async () => { key.current = newKey(); setBody(''); setLink(''); await refresh(); toast({ title: 'Sent to your mentor' }); },
    onError: (err) => toast({ title: 'Not sent', description: errorText(err), variant: 'destructive' }),
  });
  return (
    <>
      {data.content && <Blocks blocks={data.content.blocks} readOnly />}
      {data.content && data.content.rubric.length > 0 && (
        <div className="mt-4">
          <h2 className="mb-1.5 px-1 text-small font-semibold text-ink-muted">What your mentor looks for</h2>
          <ul className="divide-y divide-line overflow-hidden rounded-xl bg-surface shadow-card">
            {data.content.rubric.map((r) => <li key={r.id} className="flex items-start gap-2 px-4 py-2.5 text-body">{r.critical ? <ShieldAlert className="mt-0.5 size-4 shrink-0 text-danger" aria-label="Critical" /> : <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-ink-muted" aria-hidden />}<span>{r.text}</span></li>)}
          </ul>
        </div>
      )}
      <p className="mt-4 text-small text-ink-muted">Sending this never signs it off by itself: your mentor observes you and records the result.</p>
      {!v.done && v.status !== 'submitted' && (
        <div className="mt-3 space-y-3 rounded-xl bg-surface p-4 shadow-card">
          <FieldStack>
            <label className="block text-body-strong" htmlFor="practical-body">What did you do?</label>
            <Textarea id="practical-body" value={body} onChange={(e) => setBody(e.target.value)} rows={4} placeholder="Where, what you did, anything you weren’t sure about" data-testid="input-practical-body" />
          </FieldStack>
          <FieldStack>
            <label className="block text-small text-ink-muted" htmlFor="practical-link">Link to Photos or Projects (optional)</label>
            <Input id="practical-link" value={link} onChange={(e) => setLink(e.target.value)} inputMode="url" placeholder="https://" data-testid="input-practical-link" />
          </FieldStack>
          <Button onClick={() => send.mutate()} disabled={body.trim().length < 20 || send.isPending} data-testid="button-send-practical">Send to my mentor</Button>
        </div>
      )}
    </>
  );
}

function Policy({ data, url }: { data: StepData; url: string }) {
  const v = data.step!;
  const { toast } = useToast();
  const refresh = useRefresh(url);
  const ack = useMutation({
    mutationFn: () => post(`${url}/acknowledge`),
    onSuccess: async () => { await refresh(); toast({ title: 'Acknowledged' }); },
    onError: (err) => toast({ title: 'Not saved', description: errorText(err), variant: 'destructive' }),
  });
  if (!data.policy) return null;
  return (
    <>
      {data.policy.body ? <div className="rounded-xl bg-surface p-4 shadow-card"><Md>{data.policy.body}</Md></div> : <p className="text-small text-ink-muted">The owner hasn’t supplied this policy yet. It opens here once they do.</p>}
      {!v.done && v.actionable && data.policy.body && (
        <Button className="mt-4" onClick={() => ack.mutate()} disabled={ack.isPending} data-testid="button-acknowledge">I’ve read and understood this</Button>
      )}
      <p className="mt-2 text-small text-ink-muted">An acknowledgment in ProTech OS, version {data.policy.version}. Not a legal e-signature.</p>
    </>
  );
}

function Paperwork({ data, url }: { data: StepData; url: string }) {
  const v = data.step!;
  const { toast } = useToast();
  const refresh = useRefresh(url);
  const done = useMutation({
    mutationFn: () => post(`${url}/report-done`),
    onSuccess: async () => { await refresh(); toast({ title: 'Your manager will confirm it' }); },
    onError: (err) => toast({ title: 'Not saved', description: errorText(err), variant: 'destructive' }),
  });
  return (
    <>
      <p className="text-small text-ink-muted">Your address, W-4 and bank details go into QuickBooks Workforce only. Never type them into ProTech OS.</p>
      {!v.done && v.actionable && <Button className="mt-4" onClick={() => done.mutate()} disabled={done.isPending} data-testid="button-report-done">I’ve finished this</Button>}
    </>
  );
}
