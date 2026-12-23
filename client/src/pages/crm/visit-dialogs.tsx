import { useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Check } from 'lucide-react';
import {
  phases,
  phaseName,
  type FieldBoard,
  type VisitView,
  type FieldCheck,
  type VisitPhase,
} from '@shared/field-visits';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/hooks/use-toast';
import { ApiError, post } from '@/lib/api';
import { cn } from '@/lib/utils';
import { usePhotoList, usePhotoAccess } from '../photos/data';
import { CameraButton, PendingUploads } from '../photos/components';

type Props = { board: FieldBoard; close: () => void; saved: (id: string) => void };
const fieldClass = 'min-w-0 max-w-full space-y-1 text-sm font-medium';
const selectClass =
  'w-full min-w-0 max-w-full rounded-lg border border-control-border bg-surface px-3 text-base min-h-11 sm:text-sm';
const lines = (text: string) =>
  text
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
const toggle = (ids: string[], id: string) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]);

function Choice({ value, label, onChange }: { value: boolean; label: string; onChange: () => void }) {
  return (
    <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm">
      <Checkbox checked={value} onCheckedChange={onChange} />
      {label}
    </label>
  );
}

function useSave({ board, saved }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const attempt = useRef({ requestId: '', payload: '' });
  const query = useQueryClient();
  const { toast } = useToast();
  const path = '/api/lifecycle/jobs/' + board.jobId;
  async function submit(action: 'plan' | 'cancel' | 'check', body: object, title: string) {
    if (busy) return;
    setBusy(true);
    setError('');
    const payload = JSON.stringify(body);
    if (attempt.current.payload !== payload) attempt.current = { payload, requestId: crypto.randomUUID() };
    try {
      const result = await post<{ visitId: string }>(path + '/visits/' + action, {
        requestId: attempt.current.requestId,
        ...body,
      });
      await query.invalidateQueries({
        predicate: (q) => {
          const key = String(q.queryKey[0]);
          return (
            key.startsWith(path) ||
            key.startsWith('/api/lifecycle/my-day') ||
            key.startsWith('/api/today') ||
            key.startsWith('/api/money/jobs/' + board.jobId) ||
            key.startsWith('/api/purchasing/')
          );
        },
      });
      toast({ title });
      saved(result.visitId);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not confirm the save. Retry the same entry to check it.');
      if (err instanceof ApiError && err.status === 409) void query.invalidateQueries({ queryKey: [path + '/visits'] });
    } finally {
      setBusy(false);
    }
  }
  return { submit, busy, error };
}

function Editor({
  title,
  description,
  children,
  close,
  busy,
  error,
  action,
  confirm,
  disabled,
  danger = false,
}: {
  title: string;
  description: string;
  children: ReactNode;
  close: () => void;
  busy: boolean;
  error: string;
  action: string;
  confirm: () => void;
  disabled?: boolean;
  danger?: boolean;
}) {
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && close()}>
      <DialogContent className="max-h-[90dvh] grid-cols-[minmax(0,1fr)] overflow-y-auto [overflow-wrap:anywhere]">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3">{children}</div>
        {error && (
          <div role="alert" className="rounded-lg bg-danger-soft p-3 text-small text-danger">
            {error}
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={close} disabled={busy}>
            {danger ? 'Keep visit' : 'Cancel'}
          </Button>
          <Button
            variant={danger ? 'destructive' : 'default'}
            onClick={confirm}
            disabled={busy || disabled}
            data-testid="visit-submit"
          >
            {busy ? 'Saving…' : action}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function PlanVisit(props: Props & { existing?: VisitView }) {
  const { board, existing: v } = props;
  const save = useSave(props);
  const [roomKey, setRoom] = useState(v?.roomKey ?? board.rooms[0]?.key ?? '');
  const [phase, setPhase] = useState<VisitPhase>(v?.phase ?? 'install');
  const [date, setDate] = useState(v?.visitDate ?? board.today);
  const [crew, setCrew] = useState(v?.crew.map((c) => c.id) ?? []);
  const [goal, setGoal] = useState(v?.plan.goal ?? '');
  const [leave, setLeave] = useState(v?.plan.leaveWhen ?? '');
  const [skills, setSkills] = useState(v?.plan.skills ?? '');
  const [trade, setTrade] = useState(v?.plan.trade ?? '');
  const [contact, setContact] = useState(v?.plan.contact ?? '');
  const [needed, setNeeded] = useState<Record<string, number>>(() =>
    Object.fromEntries(v?.plan.materials.map((m) => [m.itemId, m.quantity]) ?? []),
  );
  const [reason, setReason] = useState(v?.plan.noMaterialsReason ?? '');
  const [points, setPoints] = useState(v?.plan.points.join('\n') ?? '');
  const [tests, setTests] = useState(v?.plan.extraTests.join('\n') ?? '');
  const [walls, setWalls] = useState(v?.plan.openWalls ?? false);
  const [network, setNetwork] = useState(v?.plan.network ?? false);
  const [commission, setCommission] = useState(v?.plan.commission ?? false);
  const [prior, setPrior] = useState(v?.plan.priorVisitId ?? '');
  const room = board.rooms.find((r) => r.key === roomKey);
  const materials =
    room?.items.filter((i) => needed[i.id] !== undefined).map((i) => ({ itemId: i.id, quantity: needed[i.id]! })) ?? [];
  const combined = ['install', 'programming'].includes(phase);
  const featureTests = phase === 'commissioning' || (combined && commission);
  const prewire = board.visits.filter(
    (p) => !p.cancelled && p.roomKey === roomKey && p.phase === 'prewire' && p.plan.openWalls,
  );
  function submit() {
    void save.submit(
      'plan',
      {
        visitId: v?.id,
        expectedVersion: v?.version,
        roomKey,
        fingerprint: room?.fingerprint,
        phase,
        visitDate: date,
        crewUserIds: crew,
        goal,
        leaveWhen: leave,
        skills,
        trade,
        contact,
        materials,
        noMaterialsReason: !materials.length ? reason : '',
        points: lines(points),
        extraTests: lines(tests),
        openWalls: phase === 'prewire' && walls,
        network,
        commission: combined && commission,
        priorVisitId: phase === 'pre_drywall' ? prior || undefined : undefined,
      },
      v ? 'Visit updated' : 'Visit planned',
    );
  }
  return (
    <Editor
      title={v ? 'Edit visit' : 'Plan a visit'}
      description="The project manager releases the crew separately."
      {...save}
      close={props.close}
      action={v ? 'Save changes' : 'Save visit'}
      disabled={!room || !date || goal.trim().length < 3 || leave.trim().length < 3}
      confirm={submit}
    >
      <div className="grid min-w-0 gap-3 sm:grid-cols-2">
        <label className={fieldClass}>
          Room
          <select
            value={roomKey}
            disabled={!!v}
            onChange={(e) => {
              setRoom(e.target.value);
              setNeeded({});
              setPrior('');
            }}
            className={selectClass}
            data-testid="visit-room"
          >
            {board.rooms.map((r) => (
              <option key={r.key} value={r.key}>
                {r.room}
              </option>
            ))}
          </select>
        </label>
        <label className={fieldClass}>
          Work
          <select
            value={phase}
            disabled={!!v}
            onChange={(e) => {
              setPhase(e.target.value as VisitPhase);
              if (e.target.value === 'programming') setNetwork(true);
            }}
            className={selectClass}
            data-testid="visit-phase"
          >
            {phases.map((p) => (
              <option key={p} value={p}>
                {phaseName[p]}
              </option>
            ))}
          </select>
        </label>
      </div>
      {!room && (
        <p role="alert" className="text-small text-warn">
          This room left the package. Check kickoff before planning new work.
        </p>
      )}
      {room && (!room.accepted || !!room.blockers.length) && (
        <div className="rounded-lg bg-warn-soft p-3 text-small text-warn">
          Tentative only. {room.blockers[0] ?? 'Review this room at kickoff.'}
        </div>
      )}
      {v && (
        <p className="text-small text-ink-muted">
          Changing the date or crew reopens dispatch. A revised plan needs new field proof.
        </p>
      )}
      <label className={fieldClass}>
        Visit date
        <Input
          type="date"
          className="min-h-11 min-w-0 max-w-full"
          value={date}
          onChange={(e) => setDate(e.target.value)}
          data-testid="visit-date"
        />
      </label>
      {phase === 'pre_drywall' && (
        <label className={fieldClass}>
          Prewire inspection
          <select className={selectClass} value={prior} onChange={(e) => setPrior(e.target.value)}>
            <option value="">Choose a prewire visit</option>
            {prewire.map((item) => (
              <option key={item.id} value={item.id}>
                {item.visitDate} · {item.plan.goal}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className={fieldClass}>
        Goal
        <Input
          className="min-h-11"
          value={goal}
          onChange={(e) => setGoal(e.target.value)}
          maxLength={1000}
          data-testid="visit-goal"
          placeholder="What can the crew finish?"
        />
      </label>
      <label className={fieldClass}>
        Before leaving
        <Textarea
          value={leave}
          onChange={(e) => setLeave(e.target.value)}
          maxLength={1000}
          data-testid="visit-leave"
          placeholder="What must work or be documented?"
        />
      </label>
      <fieldset className="min-w-0">
        <legend className="text-sm font-medium">Crew</legend>
        <div className="grid max-h-44 grid-cols-1 gap-x-3 overflow-y-auto rounded-lg border border-line px-3 sm:grid-cols-2">
          {board.people.map((c) => (
            <Choice
              key={c.id}
              value={crew.includes(c.id)}
              label={c.name}
              onChange={() => setCrew(toggle(crew, c.id))}
            />
          ))}
        </div>
      </fieldset>
      <label className={fieldClass}>
        Skills needed
        <Input value={skills} onChange={(e) => setSkills(e.target.value)} className="min-h-11" maxLength={400} />
      </label>
      <label className={fieldClass}>
        Site contact
        <Input value={contact} onChange={(e) => setContact(e.target.value)} className="min-h-11" maxLength={250} />
      </label>
      <label className={fieldClass}>
        Trade dependency
        <Input
          value={trade}
          onChange={(e) => setTrade(e.target.value)}
          className="min-h-11"
          maxLength={500}
          placeholder="Leave blank if none"
        />
      </label>
      <fieldset className="min-w-0">
        <legend className="text-sm font-medium">Materials for this visit</legend>
        <p className="text-small text-ink-muted">
          {featureTests ? 'Feature tests also need the room’s installed gear.' : 'Select only what this step needs.'}
        </p>
        <div className="max-h-64 divide-y divide-line overflow-y-auto">
          {room?.items.map((item) => (
            <div key={item.id} className="flex items-center justify-between gap-2">
              <Choice
                label={item.name + ' × ' + item.quantity}
                value={needed[item.id] !== undefined}
                onChange={() => {
                  const next = { ...needed };
                  if (next[item.id] !== undefined) delete next[item.id];
                  else next[item.id] = item.quantity;
                  setNeeded(next);
                }}
              />
              {needed[item.id] !== undefined && item.quantity > 1 && (
                <Input
                  className="min-h-11 w-20 shrink-0"
                  type="number"
                  min={1}
                  max={item.quantity}
                  value={needed[item.id]}
                  onChange={(e) => setNeeded({ ...needed, [item.id]: Number(e.target.value) })}
                  aria-label={'Quantity of ' + item.name}
                />
              )}
            </div>
          ))}
        </div>
        {!materials.length && phase === 'install' && (
          <p className="mt-1 text-small text-warn">Select the equipment to install.</p>
        )}
        {!materials.length && !['commissioning', 'install'].includes(phase) && (
          <label className={fieldClass}>
            Why no materials are needed
            <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} />
          </label>
        )}
      </fieldset>
      {phase === 'prewire' && (
        <Choice value={walls} label="Open walls need client placement review" onChange={() => setWalls(!walls)} />
      )}
      {(['prewire', 'trim', 'install'].includes(phase) || !!points) && (
        <label className={fieldClass}>
          Drops, routes and concealed locations
          <Textarea
            value={points}
            onChange={(e) => setPoints(e.target.value)}
            placeholder="One location per line"
            data-testid="visit-points"
          />
          <span className="text-small font-normal text-ink-muted">
            Capture a wide photo, detail, labels and route video for each.
          </span>
        </label>
      )}
      <Choice value={network} label="Verify live network first" onChange={() => setNetwork(!network)} />
      {combined && (
        <Choice
          value={commission}
          label="Test promised features on this visit"
          onChange={() => setCommission(!commission)}
        />
      )}
      {featureTests && !!room?.tests.length && (
        <div className="text-small">
          <p className="font-medium">Tests from kickoff</p>
          <ul className="ml-4 list-disc text-ink-muted">
            {room.tests.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
        </div>
      )}
      <label className={fieldClass}>
        Additional checks
        <Textarea value={tests} onChange={(e) => setTests(e.target.value)} placeholder="One expected result per line" />
      </label>
      <p className="text-small text-ink-muted">Keep prices, passwords and private links out of crew instructions.</p>
    </Editor>
  );
}

function Attachments({
  board,
  visit,
  selected,
  change,
}: {
  board: FieldBoard;
  visit: VisitView;
  selected: string[];
  change: (ids: string[]) => void;
}) {
  const access = usePhotoAccess();
  const list = usePhotoList({ jobId: board.jobId, from: visit.visitDate, to: visit.visitDate });
  const media = list.data?.pages.flatMap((page) => page.photos) ?? [];
  return (
    <div className="min-w-0 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm font-medium">Visit photos and video</span>
        {access.take && (
          <CameraButton
            target={{ jobId: board.jobId, customerId: board.customerId, label: board.jobName }}
            onAdded={() => void list.refetch()}
          />
        )}
      </div>
      <PendingUploads jobId={board.jobId} />
      {list.isLoading ? (
        <p className="text-small">Loading media…</p>
      ) : list.isError ? (
        <Button variant="outline" onClick={() => void list.refetch()}>
          Retry loading photos
        </Button>
      ) : !media.length ? (
        <p className="text-small text-ink-muted">No photos filed for this job on {visit.visitDate}.</p>
      ) : (
        <div className="grid max-h-60 grid-cols-3 gap-2 overflow-y-auto sm:grid-cols-4">
          {media.map((photo, i) => (
            <button
              key={photo.id}
              type="button"
              aria-label={'Select ' + (photo.videoType ? 'video' : 'photo') + ' ' + (i + 1)}
              aria-pressed={selected.includes(photo.id)}
              onClick={() => change(toggle(selected, photo.id))}
              className={cn(
                'relative min-h-11 overflow-hidden rounded-lg border-2',
                selected.includes(photo.id) ? 'border-brand' : 'border-transparent',
              )}
            >
              <img src={photo.urls.thumb} alt="" loading="lazy" className="aspect-square w-full object-cover" />
              {photo.videoType && <span className="absolute inset-x-0 bottom-0 bg-surface text-label">Video</span>}
              {selected.includes(photo.id) && (
                <Check className="absolute right-1 top-1 size-5 rounded bg-brand text-primary-foreground" />
              )}
            </button>
          ))}
        </div>
      )}
      {list.hasNextPage && (
        <Button variant="outline" onClick={() => void list.fetchNextPage()}>
          More media
        </Button>
      )}
    </div>
  );
}

export function RecordEvidence(props: Props & { visit: VisitView; check?: FieldCheck; cancel?: boolean }) {
  const { visit: v, board, check, cancel, close } = props;
  const save = useSave(props);
  const move = !check && !cancel;
  const acknowledgment = check?.kind === 'ack';
  const [outcome, setOutcome] = useState(move ? 'pending' : acknowledgment ? 'passed' : '');
  const [note, setNote] = useState(acknowledgment ? 'I read the instructions for this visit.' : '');
  const [signer, setSigner] = useState('');
  const [attached, setAttached] = useState<string[]>([]);
  const [owner, setOwner] = useState(check?.proof?.owner?.id ?? v.manager?.id ?? '');
  const [date, setDate] = useState(check?.proof?.dueDate ?? (v.visitDate > board.today ? v.visitDate : board.today));
  const followup = !!outcome && outcome !== 'passed';
  const people = board.people.filter((p) => p.id === v.manager?.id || v.crew.some((c) => c.id === p.id));
  const requiresMedia = outcome === 'passed' && !!check?.needs;
  const signed = outcome === 'passed' && check?.needs === 'placement';
  const submit = () => {
    const revision = { visitId: v.id, expectedVersion: v.version };
    if (cancel) void save.submit('cancel', { ...revision, reason: note }, 'Visit cancelled');
    else
      void save.submit(
        'check',
        {
          ...revision,
          checkId: check?.id ?? 'location',
          outcome,
          note,
          photos: attached,
          ...(followup ? { ownerId: owner, dueDate: date } : {}),
          ...(signed ? { signer } : {}),
        },
        followup ? 'Return work assigned' : 'Check recorded',
      );
  };
  return (
    <Editor
      {...save}
      close={close}
      title={cancel ? 'Cancel this visit?' : move ? 'Report a location change' : check!.label}
      description={v.room + ' · ' + phaseName[v.phase] + ' · ' + v.visitDate}
      action={cancel ? 'Cancel visit' : move ? 'Request new drawing' : acknowledgment ? 'Acknowledge' : 'Save result'}
      danger={cancel}
      disabled={
        note.trim().length < 3 ||
        (!cancel && !outcome) ||
        (followup && (!owner || !date)) ||
        (requiresMedia && !attached.length) ||
        (signed && signer.trim().length < 3)
      }
      confirm={submit}
    >
      {cancel && <p className="text-sm">This removes the visit from My Day. Prior results stay in history.</p>}
      {move && (
        <p className="rounded-lg bg-warn-soft p-3 text-small text-warn">
          Work in this room stays on hold until the drawing is revised and the project manager reviews the new plan.
        </p>
      )}
      {acknowledgment && (
        <p className="text-sm">
          {v.plan.goal} · {v.plan.leaveWhen}
        </p>
      )}
      {check && !acknowledgment && (
        <>
          {check.blockers.length > 0 && (
            <p className="rounded-lg bg-warn-soft p-3 text-small text-warn">
              {check.blockers[0]} You can still record an issue.
            </p>
          )}
          {check.id === 'conceal' && (
            <p className="text-small text-ink-muted">
              This records an internal decision. No message goes to the builder.
            </p>
          )}
          <label className={fieldClass}>
            Result
            <select
              className={selectClass}
              value={outcome}
              onChange={(e) => setOutcome(e.target.value)}
              data-testid="visit-outcome"
            >
              <option value="">Choose a result</option>
              <option value="passed" disabled={!!check.blockers.length}>
                {check.id === 'dispatch' ? 'Release visit' : check.kind === 'pm' ? 'Approve' : 'Passed'}
              </option>
              <option value="pending">Needs follow-up</option>
              <option value="failed">Failed</option>
            </select>
          </label>
        </>
      )}
      {!acknowledgment && (
        <label className={fieldClass}>
          {cancel ? 'Reason' : move ? 'What moved?' : 'What did you verify or find?'}
          <Textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={cancel ? 500 : 1500}
            data-testid="visit-note"
          />
        </label>
      )}
      {followup && (
        <div className="grid min-w-0 gap-3 sm:grid-cols-2">
          <label className={fieldClass}>
            Owner
            <select
              className={selectClass}
              value={owner}
              disabled={(move || check?.kind === 'pm') && !!v.manager}
              onChange={(e) => setOwner(e.target.value)}
              data-testid="visit-owner"
            >
              <option value="">Choose a person</option>
              {people.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
          <label className={fieldClass}>
            Due date
            <Input
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              className="min-h-11"
              data-testid="visit-due"
            />
          </label>
        </div>
      )}
      {signed && (
        <label className={fieldClass}>
          Who signed the placement plan?
          <Input className="min-h-11" value={signer} onChange={(e) => setSigner(e.target.value)} maxLength={150} />
        </label>
      )}
      {requiresMedia && (
        <p className="text-small text-ink-muted">
          {signed
            ? 'Attach a photo of the signed placement record.'
            : check?.needs === 'video'
              ? 'Select the route video.'
              : 'Select a photo of this check.'}
        </p>
      )}
      {!cancel && !acknowledgment && board.canSeePhotos && (
        <details open={requiresMedia}>
          <summary className="min-h-11 cursor-pointer py-3 text-sm font-medium text-brand">
            {attached.length ? attached.length + ' selected' : 'Attach job media'}
          </summary>
          <Attachments board={board} visit={v} selected={attached} change={setAttached} />
        </details>
      )}
    </Editor>
  );
}
