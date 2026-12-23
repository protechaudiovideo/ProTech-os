import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'wouter';
import { CheckCircle2, ChevronDown, ChevronRight, FileText, Plus } from 'lucide-react';
import { phaseName, type FieldBoard, type FieldCheck, type VisitEvidence, type VisitView } from '@shared/field-visits';
import { StatusBadge } from '@/components/ds';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from './light-card';
import { PlanVisit, RecordEvidence } from './visit-dialogs';

const dateLabel = (date: string) =>
  new Date(date.length === 10 ? date + 'T12:00:00' : date).toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });
const headings = { prepare: 'Before dispatch', field: 'On site', quality: 'Quality review' };
type DialogState =
  | { type: 'plan'; visit?: VisitView }
  | { type: 'record' | 'cancel' | 'move'; visit: VisitView; check?: FieldCheck };

function VisitStatus({ visit: v }: { visit: VisitView }) {
  if (v.cancelled) return <StatusBadge>Cancelled</StatusBadge>;
  if (v.changed) return <StatusBadge tone="warn">Plan changed</StatusBadge>;
  if (v.done) return <StatusBadge tone="ok">Complete</StatusBadge>;
  if (v.checks.some((c) => c.proof && !c.passed)) return <StatusBadge tone="warn">Follow up</StatusBadge>;
  if (v.dispatched) return <StatusBadge tone="ok">Released</StatusBadge>;
  if (v.canDispatch) return <StatusBadge tone="info">Ready to release</StatusBadge>;
  return <StatusBadge tone="warn">On hold</StatusBadge>;
}

function Proof({ entry: e }: { entry: VisitEvidence }) {
  return (
    <div className="min-w-0 space-y-1 text-small text-ink-muted">
      <p>
        {e.author}
        {e.via === 'token' ? ' via assistant' : ''} · {dateLabel(e.at)}
        {e.signer ? ' · Signed by ' + e.signer : ''}
      </p>
      <p className="whitespace-pre-wrap">{e.note}</p>
      {e.owner && e.dueDate && (
        <p className="font-medium text-ink">
          Due {dateLabel(e.dueDate)} · {e.owner.name}
        </p>
      )}
      {e.photos.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {e.photos.map((id, i) => (
            <a
              key={id}
              href={'/api/photos/' + id + '/image/original'}
              target="_blank"
              rel="noreferrer"
              aria-label={'Open evidence ' + (i + 1)}
            >
              <img
                src={'/api/photos/' + id + '/image/thumb'}
                className="size-14 rounded-lg object-cover"
                alt={'Evidence ' + (i + 1)}
                loading="lazy"
              />
            </a>
          ))}
        </div>
      )}
    </div>
  );
}

function VisitDetails({
  visit: v,
  board,
  show,
}: {
  visit: VisitView;
  board: FieldBoard;
  show: (s: DialogState) => void;
}) {
  const plan = v.plan;
  return (
    <div className="space-y-4 px-4 pb-4 text-sm" data-testid="visit-details">
      <div className="space-y-2">
        <p className="font-medium">{plan.goal}</p>
        <dl className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-x-3 gap-y-1.5 text-small">
          {(
            [
              ['Before leaving', plan.leaveWhen],
              ['Address', board.address],
              ['Contact', plan.contact],
              ['Crew', v.crew.map((c) => c.name).join(', ') || 'Assign the crew'],
              ['Project manager', v.manager?.name],
              ['Skills', plan.skills],
              ['Trade', plan.trade],
              ['Materials', plan.noMaterialsReason],
            ] as const
          ).map(
            ([label, value]) =>
              value && (
                <div className="contents" key={label}>
                  <dt className="text-ink-muted">{label}</dt>
                  <dd>{value}</dd>
                </div>
              ),
          )}
        </dl>
        {v.blockers.length > 0 && !v.cancelled && (
          <div className="rounded-lg bg-warn-soft p-3 text-small">
            <p className="font-semibold">Before this visit can go ahead</p>
            <ul className="ml-4 list-disc">
              {v.blockers.map((b) => (
                <li key={b}>{b}</li>
              ))}
            </ul>
          </div>
        )}
        {board.canPlan && !v.cancelled && (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              className="min-h-11"
              onClick={() => show({ type: 'plan', visit: v })}
              data-testid="visit-edit"
            >
              {v.changed ? 'Review new plan' : 'Edit visit'}
            </Button>
            <Button variant="ghost" className="min-h-11" asChild>
              <Link href={'/projects/' + board.jobId + '?tab=kickoff'}>Open kickoff</Link>
            </Button>
          </div>
        )}
      </div>
      {v.instructions.length + v.drawings.length + v.promises.length > 0 && (
        <section className="space-y-2">
          <h4 className="font-semibold">Crew instructions</h4>
          {v.instructions.map((text, i) => (
            <p key={i}>{text}</p>
          ))}
          {v.promises.length > 0 && (
            <div>
              <h5 className="text-small text-ink-muted">What the client expects</h5>
              <ul className="ml-4 list-disc">
                {v.promises.map((text) => (
                  <li key={text}>{text}</li>
                ))}
              </ul>
            </div>
          )}
          {v.drawings.map((d, i) => (
            <a key={i} href={d.href} className="flex min-h-11 items-center gap-2 text-brand">
              <FileText className="size-4 shrink-0" />
              {d.name}
            </a>
          ))}
        </section>
      )}
      {v.materials.length > 0 && (
        <section>
          <h4 className="font-semibold">Gear for this visit</h4>
          <ul className="divide-y divide-line">
            {v.materials.map((line) => (
              <li className="space-y-1 py-2 text-small" key={line.id}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm font-medium">
                    {line.name} × {line.needed}
                  </span>
                  {line.hold ? (
                    <StatusBadge tone="warn">Waiting</StatusBadge>
                  ) : line.installed >= line.needed ? (
                    <StatusBadge tone="ok">Installed</StatusBadge>
                  ) : (
                    <StatusBadge tone="info">{line.onSite ? 'Checked out' : 'Staged'}</StatusBadge>
                  )}
                </div>
                <p className="text-ink-muted">
                  {line.reserved} reserved · {line.received} received · {line.usable} usable · {line.staged} staged ·{' '}
                  {line.loaded} loaded · {line.installed} installed
                </p>
                {(line.damaged > 0 || line.pendingTest > 0 || line.benchPassed > 0) && (
                  <p>
                    {line.damaged} damaged · {line.pendingTest} waiting for test · {line.benchPassed} bench tested
                  </p>
                )}
                {line.hold && (
                  <p className="text-warn">
                    {line.hold} {!line.courier && line.eta && 'Due ' + dateLabel(line.eta)}
                  </p>
                )}
                {line.courier && Math.max(line.received, line.installed) < line.needed && (
                  <div className="space-y-0.5">
                    <p className="font-medium">Courier due on site {dateLabel(line.courier.eta)}</p>
                    <p>Receiver · {line.courier.receiver}</p>
                    <p>Backup · {line.courier.fallback}</p>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      {!v.cancelled &&
        (['prepare', 'field', 'quality'] as const).map((group) => {
          const checks = v.checks.filter((c) => c.group === group);
          if (!checks.length) return null;
          return (
            <section key={group}>
              <h4 className="font-semibold">{headings[group]}</h4>
              <ul className="divide-y divide-line">
                {checks.map((c) => (
                  <li key={c.id} className="space-y-1 py-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 space-y-1">
                        <p className="font-medium">{c.label}</p>
                        {c.passed ? (
                          <span className="flex items-center gap-1 text-small text-ok">
                            <CheckCircle2 className="size-4" />
                            Verified
                          </span>
                        ) : c.proof ? (
                          <StatusBadge tone={c.proof.outcome === 'failed' ? 'danger' : 'warn'}>
                            {c.proof.outcome === 'failed' ? 'Failed' : 'Return needed'}
                          </StatusBadge>
                        ) : (
                          <p className="text-small text-ink-muted">
                            {c.kind === 'pm'
                              ? (v.manager?.name ?? 'Project manager')
                              : c.kind === 'manager'
                                ? 'Project manager'
                                : c.kind === 'ack' && !c.canRecord
                                  ? 'Available when the project manager releases this visit'
                                  : 'Waiting for evidence'}
                          </p>
                        )}
                      </div>
                      {c.canRecord && !(c.kind === 'ack' && c.passed) && (
                        <Button
                          variant={c.passed ? 'ghost' : 'outline'}
                          size="sm"
                          className="min-h-11 shrink-0"
                          onClick={() => show({ type: 'record', visit: v, check: c })}
                          data-testid={'visit-check-' + c.id}
                        >
                          {c.passed
                            ? 'Recheck'
                            : c.kind === 'ack'
                              ? 'Acknowledge'
                              : c.id === 'dispatch'
                                ? 'Review'
                                : 'Record'}
                        </Button>
                      )}
                    </div>
                    {c.proof && <Proof entry={c.proof} />}
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
      {v.history.length > 0 && (
        <details>
          <summary className="min-h-11 cursor-pointer py-3 font-medium text-brand">
            History · {v.history.length}
          </summary>
          <ol className="divide-y divide-line">
            {v.history.map((entry) => (
              <li key={entry.id} className="space-y-1 py-2">
                <p className="font-medium">
                  {entry.label} · {entry.outcome}
                </p>
                {entry.revision !== v.revision && <p className="text-small text-ink-muted">Previous plan</p>}
                <Proof entry={entry} />
              </li>
            ))}
          </ol>
        </details>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {v.canReport && !v.changed && (
          <Button
            variant="outline"
            className="min-h-11 whitespace-normal"
            onClick={() => show({ type: 'move', visit: v })}
          >
            Report location change
          </Button>
        )}
        {board.canPlan && !v.cancelled && (
          <Button
            variant="ghost"
            className="min-h-11"
            data-testid="visit-cancel"
            onClick={() => show({ type: 'cancel', visit: v })}
          >
            Cancel visit
          </Button>
        )}
        {board.canPlan && (v.approved || v.checks.some((c) => c.id === 'work' && c.passed)) && (
          <Button variant="ghost" className="min-h-11" asChild>
            <Link href={'/projects/' + board.jobId + '?tab=closeout'}>Review closeout</Link>
          </Button>
        )}
      </div>
    </div>
  );
}

// The same crew brief and checks appear under Readiness and on My Day.
// Each open dialog keeps the version it actually showed, even on refetch.
export function FieldVisits({ jobId, date }: { jobId: string; date?: string }) {
  const query = useQuery<FieldBoard>({
    queryKey: ['/api/lifecycle/jobs/' + jobId + '/visits'],
    refetchOnMount: 'always',
    refetchOnWindowFocus: 'always',
  });
  const board = query.data;
  const [expanded, setExpanded] = useState<string | null>(() =>
    new URLSearchParams(window.location.search).get('visit'),
  );
  const [dialog, show] = useState<DialogState | null>(null);
  const [all, setAll] = useState(false);
  if (query.isError)
    return (
      <Card>
        <CardContent className="space-y-2 pt-3 text-sm">
          <p>Visit readiness is unavailable. Verify the work before dispatch.</p>
          <Button variant="outline" onClick={() => void query.refetch()}>
            Try again
          </Button>
        </CardContent>
      </Card>
    );
  if (!board) return <p className="text-small text-ink-muted">Checking room visits…</p>;
  const visits = board.visits.filter((v) => (!v.cancelled || (!date && all)) && (!date || v.visitDate === date));
  if (date && !visits.length) return null;
  const props = {
    board,
    close: () => show(null),
    saved: (id: string) => {
      setExpanded(id);
      show(null);
    },
  };
  return (
    <Card className="min-w-0 [overflow-wrap:anywhere]" data-testid="field-visits">
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0">
        <CardTitle>{date ? 'Today’s work' : 'Room visits'}</CardTitle>
        {board.canPlan && !date && (
          <Button size="sm" className="min-h-11" data-testid="visit-add" onClick={() => show({ type: 'plan' })}>
            <Plus />
            Plan visit
          </Button>
        )}
      </CardHeader>
      {!visits.length && (
        <CardContent className="text-small text-ink-muted">
          {board.canPlan
            ? 'Choose a room and the work the crew can do there. Check the site, gear and crew before releasing a visit.'
            : 'Assigned visits will appear here with the instructions and checks for each room.'}
        </CardContent>
      )}
      <ul className="divide-y divide-line">
        {visits.map((v) => {
          const open = v.id === expanded;
          return (
            <li key={v.id}>
              <button
                className="flex min-h-11 w-full items-center gap-2 px-4 py-3 text-left hover:bg-surface-sunk"
                type="button"
                onClick={() => setExpanded(open ? null : v.id)}
                aria-expanded={open}
                data-testid={'visit-row-' + v.id}
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-1">
                    <span className="text-body-strong">{v.room}</span>
                    <VisitStatus visit={v} />
                  </div>
                  <div className="text-small text-ink-muted">
                    {dateLabel(v.visitDate)} · {phaseName[v.phase]}
                  </div>
                  {v.next && (
                    <div className="text-small">
                      {v.next.action}{' '}
                      {v.next.owner && (
                        <span className="text-ink-muted">
                          · {v.next.owner.name}
                          {v.next.dueDate !== v.visitDate && ' · Due ' + dateLabel(v.next.dueDate)}
                        </span>
                      )}
                    </div>
                  )}
                </div>
                {open ? (
                  <ChevronDown className="size-4 shrink-0 text-ink-muted" />
                ) : (
                  <ChevronRight className="size-4 shrink-0 text-ink-muted" />
                )}
              </button>
              {open && <VisitDetails visit={v} board={board} show={show} />}
            </li>
          );
        })}
      </ul>
      {!date && board.visits.some((v) => v.cancelled) && (
        <Button className="mx-2 min-h-11" variant="ghost" onClick={() => setAll(!all)}>
          {all ? 'Hide cancelled visits' : 'Show cancelled visits'}
        </Button>
      )}
      {dialog?.type === 'plan' ? (
        <PlanVisit {...props} existing={dialog.visit} />
      ) : (
        dialog && (
          <RecordEvidence {...props} visit={dialog.visit} check={dialog.check} cancel={dialog.type === 'cancel'} />
        )
      )}
    </Card>
  );
}
