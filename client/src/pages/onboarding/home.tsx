// My training (ONB-002): one next step, a compact progress line, the six phases as plain rows, what waits on someone
// else, readiness, and ProTech Academy. Launchpad's charcoal "Next up" hero, phase tiles and team cards are gone.
// Managers and mentors also see what waits on them.
import { useState } from 'react';
import { Link } from 'wouter';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, BookOpen, CheckCircle2, ChevronDown, ClipboardCheck, Clock, ExternalLink, LifeBuoy, Lock, UserPlus } from 'lucide-react';
import { PageHeader } from '@/components/page-chrome';
import { EmptyState, StatusBadge } from '@/components/ds';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { KIND_LABEL, ONB_PHASES, READINESS_LABEL, type OnbMeView, type OnbTaskView } from '@shared/onboarding';
import { Group, Loading, Md, OnbPage, Problem, Progress, READINESS_TONE, Row, StepBadge, shortDate, stepTone } from './common';

const STEP_ICON = { lesson: BookOpen, quiz: ClipboardCheck, scenario: ClipboardCheck, simulation: Clock, app_access: ExternalLink, acknowledgment: CheckCircle2, practical: ClipboardCheck, guide: BookOpen, checkin: Clock, external_doc: CheckCircle2 } as const;

export function stepMeta(v: OnbTaskView) {
  return [KIND_LABEL[v.kind], v.estimatedMinutes ? `${v.estimatedMinutes} min` : null, !v.done && v.dueDate ? `Due ${shortDate(v.dueDate)}` : null, v.required ? null : 'Optional']
    .filter(Boolean).join(' · ');
}

export function StepRow({ v, href }: { v: OnbTaskView; href?: string }) {
  return (
    <Row
      title={v.title}
      meta={v.waitingOn && !v.done ? v.waitingReason : stepMeta(v)}
      icon={v.waitingOn === 'prerequisite' && !v.done ? Lock : v.done ? CheckCircle2 : STEP_ICON[v.kind]}
      tone={stepTone(v)}
      badge={<StepBadge v={v} />}
      href={href ?? `/onboarding/step/${v.id}`}
      testId={`row-step-${v.itemKey}`}
    />
  );
}

export function HomePage() {
  const { data, isLoading, error } = useQuery<OnbMeView>({ queryKey: ['/api/onboarding/me'] });
  const [open, setOpen] = useState<string | null>(null);
  if (isLoading) return <OnbPage><Loading /></OnbPage>;
  if (error || !data) return <OnbPage><Problem error={error} /></OnbPage>;
  const first = data.name.split(' ')[0];
  const next = data.tasks.find((t) => t.id === data.summary.nextId) ?? null;
  const waiting = data.tasks.filter((t) => data.summary.waitingIds.includes(t.id));
  const s = data.summary;

  return (
    <OnbPage>
      <PageHeader
        title={data.hasPath ? `Hi, ${first}` : 'Onboarding'}
        description={data.hasPath ? `${data.paths.join(' · ')}${data.mentorName ? ` · Mentor: ${data.mentorName}` : ''}` : 'Training paths, lessons, practical sign-offs and readiness.'}
      />

      {!data.hasPath && data.queue && <QueueRows q={data.queue} />}

      {!data.hasPath && (
        <div className="mt-4">
          <EmptyState
            icon={BookOpen}
            title="No training path yet"
            description={data.queue ? 'You aren’t on a path yourself. People with paths, and anyone waiting for one, are under People.' : 'Your manager assigns your path. Until then, the Library is open to you.'}
            action={<Button variant="secondary" asChild><Link href="/onboarding/library">Open the Library</Link></Button>}
          />
        </div>
      )}

      {data.hasPath && (
        <>
          {next ? (
            <section className="rounded-xl bg-surface p-4 shadow-card" data-testid="card-next-step">
              <p className="text-small text-ink-muted">Next step · {KIND_LABEL[next.kind]}{next.estimatedMinutes ? ` · ${next.estimatedMinutes} min` : ''}</p>
              <p className="mt-0.5 break-words text-title text-ink">{next.title}</p>
              {next.description && <p className="mt-1 text-small text-ink-muted">{next.description}</p>}
              <Button asChild className="mt-3" data-testid="button-start-next">
                <Link href={`/onboarding/step/${next.id}`}>Start <ArrowRight /></Link>
              </Button>
            </section>
          ) : (
            <section className="rounded-xl bg-surface p-4 shadow-card" data-testid="card-nothing-now">
              <p className="text-heading text-ink">Nothing for you to do right now</p>
              <p className="mt-1 text-small text-ink-muted">{waiting.length ? 'What’s left is waiting on someone else (below).' : 'Everything assigned is done. Keep growing in the Library.'}</p>
            </section>
          )}

          <div className="mt-4 px-1" data-testid="progress-summary">
            <div className="mb-1.5 flex items-baseline justify-between gap-3">
              <p className="text-body-strong text-ink">{s.requiredDone} of {s.requiredTotal} required steps done</p>
              <p className="text-small tabular-nums text-ink-muted">{s.percent}%</p>
            </div>
            <Progress value={s.percent} label="Required steps done" />
            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-small text-ink-muted">
              <StatusBadge tone={READINESS_TONE[data.readiness.current]} testId="badge-readiness">{READINESS_LABEL[data.readiness.current]}</StatusBadge>
              {s.pendingVerification > 0 && <span>{s.pendingVerification} waiting for sign-off</span>}
              {s.overdue > 0 && <span className="text-danger">{s.overdue} overdue</span>}
            </div>
          </div>

          {data.readiness.decisions.length > 0 && (
            <Group title="Approved for">
              {data.readiness.decisions.map((d) => (
                <Row key={d.id} icon={CheckCircle2} tone="ok" title={READINESS_LABEL[d.level as 'supervised_field_work']} meta={`${d.scope}${d.restrictions ? ` · Not: ${d.restrictions}` : ''} · ${d.decidedByName}`} />
              ))}
            </Group>
          )}

          {waiting.length > 0 && (
            <Group title="Waiting on someone else" testId="group-waiting">
              {waiting.map((v) => <StepRow key={v.id} v={v} />)}
            </Group>
          )}

          <Group title="Your path" testId="group-phases">
            {s.phases.map((ph) => {
              const steps = data.tasks.filter((t) => t.phase === ph.phase);
              const isOpen = open === ph.phase;
              const doneAll = ph.done === ph.total;
              return (
                <li key={ph.phase}>
                  <button
                    type="button"
                    onClick={() => setOpen(isOpen ? null : ph.phase)}
                    aria-expanded={isOpen}
                    className="flex min-h-11 w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-surface-sunk/60"
                    data-testid={`phase-${ph.phase}`}
                  >
                    <span aria-hidden className={cn('flex w-4 shrink-0 justify-center text-small font-semibold tabular-nums', doneAll ? 'text-ok' : 'text-ink-muted')}>
                      {doneAll ? <CheckCircle2 className="size-4" /> : ph.phase}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-[15px] font-semibold leading-[21px] text-ink">{ONB_PHASES[ph.phase as keyof typeof ONB_PHASES]?.title ?? ph.title}</span>
                      <span className="block text-small text-ink-muted">{ph.subtitle} · {ph.done} of {ph.total}</span>
                    </span>
                    <ChevronDown aria-hidden className={cn('size-4 text-ink-muted transition-transform', isOpen && 'rotate-180')} />
                  </button>
                  {isOpen && <ul className="divide-y divide-line border-t border-line bg-canvas/40">{steps.map((v) => <StepRow key={v.id} v={v} />)}</ul>}
                </li>
              );
            })}
          </Group>
        </>
      )}

      {(data.firstDayInstructions || data.scheduleNote) && (
        <Group title="Good to know">
          {data.firstDayInstructions && <li className="px-4 py-3"><p className="mb-1 text-body-strong">Your first day</p><Md>{data.firstDayInstructions}</Md></li>}
          {data.scheduleNote && (
            <li className="px-4 py-3">
              <p className="text-body-strong">How our week usually runs</p>
              <p className="mt-0.5 text-small text-ink">{data.scheduleNote.text}</p>
              <p className="mt-1 text-small text-ink-muted">As of {shortDate(data.scheduleNote.asOf)}. Your assigned calendar is what counts.</p>
            </li>
          )}
        </Group>
      )}

      {data.guide.url && (
        <Group title={data.guide.title} action={<Button variant="link" size="sm" asChild><a href={data.guide.url} target="_blank" rel="noreferrer" data-testid="link-guide">Open <ExternalLink /></a></Button>}>
          <Row icon={BookOpen} tone="info" title="The technician training guide" meta="Opens in Claude. Each lesson links the modules it uses." href="/onboarding/library" />
        </Group>
      )}

      {data.hasPath && data.queue && <QueueRows q={data.queue} />}
      <div className="mt-6 flex justify-center">
        <Button variant="outline" size="sm" asChild><Link href="/onboarding/help/new" data-testid="link-need-hand"><LifeBuoy /> Ask for help</Link></Button>
      </div>
    </OnbPage>
  );
}

function QueueRows({ q }: { q: NonNullable<OnbMeView['queue']> }) {
  const any = q.reviews + q.help + q.unassigned > 0;
  if (!any) return null;
  return (
    <details className="my-4 rounded-xl border px-3"><summary className="cursor-pointer py-3 text-body-strong">Team · {q.reviews + q.unassigned + q.help} waiting on you</summary>
    <Group testId="group-queue" className="mb-2">
      {q.unassigned > 0 && <Row icon={UserPlus} tone="info" title={`${q.unassigned} ${q.unassigned === 1 ? 'person needs' : 'people need'} a path`} href="/onboarding/people" testId="row-queue-unassigned" />}
      {q.reviews > 0 && <Row icon={ClipboardCheck} tone="warn" title={`${q.reviews} to review or sign off`} href="/onboarding/reviews" testId="row-queue-reviews" />}
      {q.help > 0 && <Row icon={LifeBuoy} tone="warn" title={`${q.help} open help ${q.help === 1 ? 'request' : 'requests'}`} href="/onboarding/help?scope=queue" testId="row-queue-help" />}
    </Group>
    </details>
  );
}
