import { Input } from '@/components/ui/input';
import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Camera, Check, ImagePlus, MessageSquareText, Send, X } from 'lucide-react';
import {
  fieldOutcomes,
  maxFieldPhotos,
  type FieldDraft,
  type FieldHistory,
  type FieldOutcome,
  type FieldTurn,
} from '@shared/engineering-field';
import { isFieldUser } from '@shared/lifecycle';
import { useAuth } from '@/hooks/use-auth';
import { ApiError, get, post } from '@/lib/api';
import { Segmented } from '@/components/ds/segmented';
import { Button } from '@/components/ui/button';
import { peerRow } from '@/components/ui/peer-row';
import { Checkbox } from '@/components/ui/checkbox';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { usePhotoAccess, usePhotoList, when } from '@/pages/photos/data';
import { Dictation } from '@/pages/photos/Dictation';
import { queuePhotos, retry, startQueue, useUploadQueue } from '@/pages/photos/queue';
import { cn } from '@/lib/utils';

type Props = { jobId: string; photoId?: string; className?: string };
const base = '/api/engineering/field/';
type Pending = FieldDraft & { uploads: string[] };
const blank = (): Pending => ({
  uploads: [],
  requestId: crypto.randomUUID(),
  parentId: null,
  question: '',
  photoIds: [],
});
const message = (e: unknown) =>
  e instanceof ApiError ? e.message : 'Connection interrupted. Check your signal and retry.';

function readDraft(key: string, photoId?: string) {
  let draft = blank();
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (
      saved &&
      Date.now() - saved.at < 7 * 86400000 &&
      Array.isArray(saved.draft?.photoIds) &&
      typeof saved.draft.question === 'string' &&
      typeof saved.draft.requestId === 'string' &&
      Array.isArray(saved.draft.uploads ?? [])
    )
      draft = { uploads: [], ...saved.draft };
  } catch {
    /* Browser storage may be unavailable. */
  }
  if (photoId && !draft.photoIds.includes(photoId) && draft.photoIds.length + draft.uploads.length < maxFieldPhotos)
    return { ...draft, requestId: crypto.randomUUID(), photoIds: [...draft.photoIds, photoId] };
  return draft;
}

export function AskEngineering({ jobId, photoId, className }: Props) {
  const [open, setOpen] = useState(false);
  const { user } = useAuth();
  const photos = usePhotoAccess();
  if (
    !user ||
    user.kind === 'device' ||
    !isFieldUser(user) ||
    !user.access.crm ||
    user.access.crm === 'none' ||
    (photoId && !photos.see)
  )
    return null;
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button
        type="button"
        variant="outline"
        className={className}
        data-testid="ask-engineering"
        onClick={() => setOpen(true)}
      >
        <MessageSquareText /> Ask Engineering
      </Button>
      {open && <Conversation key={user.id + jobId} jobId={jobId} photoId={photoId} userId={user.id} />}
    </Dialog>
  );
}

function Photos({
  jobId,
  name,
  selected,
  capacity,
  attach,
  change,
}: {
  jobId: string;
  name: string;
  selected: string[];
  capacity: number;
  attach: (ids: string[]) => void;
  change: (ids: string[]) => void;
}) {
  const { take } = usePhotoAccess();
  const query = usePhotoList({ jobId });
  const photos = query.data?.pages.flatMap((p) => p.photos).filter((p) => !p.videoType) ?? [];
  const [warning, warn] = useState('');
  const camera = useRef<HTMLInputElement>(null);
  const library = useRef<HTMLInputElement>(null);

  function enqueue(input: HTMLInputElement) {
    const files = Array.from(input.files ?? []);
    if (files.length > capacity) {
      warn('Choose up to ' + capacity + ' more photos.');
    } else if (files.length) {
      warn('');
      attach(queuePhotos(files, { jobId, customerId: null, label: name }));
    }
    input.value = '';
  }
  return (
    <section className="space-y-2 rounded-xl border p-3">
      {take && (
        <div className={cn(peerRow('fit'), 'max-w-full gap-2')}>
          <Input
            hidden
            ref={camera}
            type="file"
            accept="image/*"
            capture="environment"
            onChange={(e) => enqueue(e.currentTarget)}
          />
          <Input
            hidden
            ref={library}
            type="file"
            accept="image/*"
            multiple
            onChange={(e) => enqueue(e.currentTarget)}
          />
          <Button size="sm" disabled={!capacity} variant="outline" onClick={() => camera.current?.click()}>
            <Camera />
            Camera
          </Button>
          <Button size="sm" disabled={!capacity} variant="outline" onClick={() => library.current?.click()}>
            <ImagePlus />
            Library
          </Button>
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        Tap up to {maxFieldPhotos} job photos to attach. Saved markup is included.
      </p>
      {warning && (
        <p role="status" className="text-xs">
          {warning}
        </p>
      )}
      {query.isError ? (
        <Button type="button" variant="link" size="inline" className="underline" onClick={() => void query.refetch()}>
          Retry loading job photos
        </Button>
      ) : (
        <div className="grid max-h-48 grid-cols-4 gap-2 overflow-y-auto p-1 sm:grid-cols-6">
          {photos.map((photo) => {
            const active = selected.includes(photo.id);
            return (
              <Button surface="thumbnail"
                type="button"
                key={photo.id}
                tabIndex={0}
                aria-label={'Attach ' + (photo.caption || 'photo ' + when(photo.takenAt))}
                aria-pressed={active}
                className={cn(
                  'aspect-square disabled:opacity-40',
                  active && 'ring-2 ring-primary ring-offset-1',
                )}
                disabled={!active && !capacity}
                onClick={() => change(active ? selected.filter((id) => id !== photo.id) : [...selected, photo.id])}
              >
                <img
                  className="size-full object-cover"
                  alt=""
                  loading="lazy"
                  src={photo.urls.annotated ?? photo.urls.thumb}
                />
                {active && (
                  <Check className="absolute right-1 top-1 size-5 rounded-full bg-primary p-0.5 text-primary-foreground" />
                )}
              </Button>
            );
          })}
        </div>
      )}
      {query.hasNextPage && (
        <Button type="button" variant="link" size="inline" className="underline" onClick={() => void query.fetchNextPage()}>
          Older photos
        </Button>
      )}
    </section>
  );
}

function VoiceText({
  label,
  value,
  set,
  max,
  disabled,
  onListening,
}: {
  label: string;
  value: string;
  set: (s: string) => void;
  max: number;
  disabled: boolean;
  onListening: (s: boolean) => void;
}) {
  const [status, setStatus] = useState('');
  return (
    <>
      <div className="flex items-start gap-2">
        <Textarea
          aria-label={label}
          placeholder={label}
          value={value}
          onChange={(e) => set(e.target.value)}
          maxLength={max}
          rows={3}
          disabled={disabled}
        />
        <span className="rounded-full bg-slate-800">
          <Dictation
            value={value}
            onChange={set}
            maxLength={max}
            disabled={disabled}
            onStatus={setStatus}
            onListeningChange={onListening}
          />
        </span>
      </div>
      {status && (
        <p role="status" className="text-xs text-muted-foreground">
          {status}
        </p>
      )}
    </>
  );
}

const outcomeOptions = (Object.keys(fieldOutcomes) as FieldOutcome[]).map(value => ({
  value,
  label: fieldOutcomes[value],
}));

function Resolution({ turn, url, refresh }: { turn: FieldTurn; url: string; refresh: () => void }) {
  const [choice, choose] = useState<FieldOutcome | null>(null);
  const [report, setReport] = useState(false);
  const [fix, setFix] = useState('');
  const [pending, setPending] = useState(false);
  const [listening, setListening] = useState(false);
  const [error, setError] = useState('');
  if (turn.outcome)
    return (
      <p className="text-sm font-medium">
        {fieldOutcomes[turn.outcome]}
        {turn.fix ? ' · ' + turn.fix : ''}
        {turn.reportDate ? ' · Daily report ' + turn.reportDate : ''}
      </p>
    );
  async function save() {
    setPending(true);
    setError('');
    try {
      await post(url + '/' + turn.id + '/outcome', { outcome: choice, fix, report });
      refresh();
    } catch (e) {
      setError(message(e));
    } finally {
      setPending(false);
    }
  }
  return (
    <div className="space-y-2">
      <fieldset className="min-w-0 disabled:opacity-50" disabled={pending || listening}>
        <Segmented<FieldOutcome | ''>
          aria-label="Outcome"
          size="compact"
          options={outcomeOptions}
          value={choice ?? ''}
          onChange={(key) => choose(key && key !== choice ? key : null)}
        />
      </fieldset>
      {choice && (
        <>
          <VoiceText
            label="What happened? (optional)"
            value={fix}
            set={setFix}
            max={900}
            disabled={pending}
            onListening={setListening}
          />
          <label className="flex items-start gap-2 text-sm">
            <Checkbox className="mt-0.5" checked={report} onCheckedChange={(v) => setReport(v === true)} />
            Attach a summary to today’s daily report
          </label>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <Button size="sm" variant="outline" disabled={pending || listening} onClick={() => void save()}>
            Save outcome
          </Button>
        </>
      )}
    </div>
  );
}

function Conversation({ jobId, photoId, userId }: Props & { userId: string }) {
  const url = base + jobId;
  const storageKey = 'engineering-draft:' + userId + ':' + jobId;
  const [draft, write] = useState(() => readDraft(storageKey, photoId));
  const [picker, setPicker] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [listening, setListening] = useState(false);
  const [storageError, setStorageError] = useState(false);
  const [error, setError] = useState('');
  const [online, setOnline] = useState(navigator.onLine);
  const { see } = usePhotoAccess();
  const qc = useQueryClient();
  const history = useQuery({
    queryKey: [url, userId],
    queryFn: () => get<FieldHistory>(url),
    retry: false,
    staleTime: 0,
    refetchInterval: (q) => (q.state.data?.turns.some((t) => !t.answer && !t.error) ? 3000 : false),
  });
  const lostAccess = history.error instanceof ApiError && [401, 403, 404].includes(history.error.status);
  const entries = lostAccess ? [] : (history.data?.turns ?? []);
  const queue = useUploadQueue();
  const capacity = maxFieldPhotos - draft.photoIds.length - draft.uploads.length;
  const uploaded = draft.uploads.filter((id) => !queue.some((item) => item.id === id));
  const lookup = useQuery({
    queryKey: [url + '/uploads', userId, uploaded],
    queryFn: () => post<Record<string, string>>(url + '/uploads', { ids: uploaded }),
    enabled: see && online && uploaded.length > 0,
    retry: false,
    staleTime: 0,
  });
  useEffect(() => {
    if (see) startQueue();
  }, [see]);
  useEffect(() => {
    const map = lookup.data;
    if (!map || !Object.keys(map).length) return;
    write((prev) => {
      const found = prev.uploads.flatMap((id) => (map[id] ? [map[id]] : []));
      if (!found.length) return prev;
      return {
        ...prev,
        photoIds: [...new Set([...prev.photoIds, ...found])],
        uploads: prev.uploads.filter((id) => !map[id]),
      };
    });
  }, [lookup.data]);
  const parent = entries.find((t) => t.id === draft.parentId);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);
  useEffect(() => {
    try {
      if (draft.question || draft.uploads.length || draft.photoIds.length || draft.parentId)
        localStorage.setItem(storageKey, JSON.stringify({ draft, at: Date.now() }));
      else localStorage.removeItem(storageKey);
    } catch {
      setStorageError(true);
    }
  }, [storageKey, draft]);
  useEffect(() => {
    // A phone may have disconnected after the server accepted this exact request.
    if (!waiting && history.data?.turns.some((t) => t.requestId === draft.requestId)) {
      write(blank());
      setError('');
    }
  }, [history.data, draft.requestId, waiting]);
  function update(change: Partial<Pending>) {
    write((d) => ({ ...d, ...change, requestId: crypto.randomUUID() }));
    setError('');
  }
  function refresh() {
    void qc.invalidateQueries({ queryKey: [url, userId] });
    void qc.invalidateQueries({ queryKey: [url + '/notes'] });
    void qc.invalidateQueries({ queryKey: ['/api/lifecycle/jobs/' + jobId + '/daily-reports'] });
  }
  async function ask() {
    setWaiting(true);
    setError('');
    try {
      const { uploads, ...question } = draft;
      if (uploads.length) return;
      await post<FieldTurn>(url, question);
      write(blank());
      setPicker(false);
      refresh();
    } catch (e) {
      setError(message(e));
      void history.refetch();
    } finally {
      setWaiting(false);
    }
  }
  if (lostAccess)
    return (
      <DialogContent className="z-[155]" overlayClassName="z-[154]">
        <DialogHeader>
          <DialogTitle>Ask Engineering</DialogTitle>
          <DialogDescription>This job is no longer available.</DialogDescription>
        </DialogHeader>
      </DialogContent>
    );
  return (
    <DialogContent
      className="z-[155] block max-w-xl space-y-4 break-words"
      overlayClassName="z-[154]"
      data-testid="engineering-conversation"
      onOpenAutoFocus={(e) => e.preventDefault()}
    >
      <DialogHeader>
        <DialogTitle>Ask Engineering</DialogTitle>
        <DialogDescription>
          {history.data?.name ?? 'Job troubleshooting'} · Each question uses one review.
        </DialogDescription>
      </DialogHeader>
      <div className="space-y-3">
        {draft.parentId && (
          <div className="flex items-center justify-between gap-1 rounded-lg bg-muted p-2 text-sm">
            <span className="truncate">Following up · {parent?.question ?? 'Earlier answer'}</span>
            <Button type="button" variant="ghost" size="inline" className="shrink-0"
              disabled={waiting} aria-label="Start a new question" onClick={() => update({ parentId: null })}>
              <X className="size-4" />
            </Button>
          </div>
        )}
        <VoiceText
          label="What are you trying to connect or fix?"
          value={draft.question}
          set={(question) => update({ question })}
          max={1600}
          disabled={waiting}
          onListening={setListening}
        />
        {!see && draft.photoIds.length > 0 && (
          <Button type="button" variant="link" size="inline" className="text-left underline" onClick={() => update({ photoIds: [] })}>
            Photo access unavailable. Remove attachments
          </Button>
        )}
        {see && draft.photoIds.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {draft.photoIds.map((id, i) => (
              <Button surface="thumbnail"
                key={id}
                type="button"
                tabIndex={0}
                aria-label={'Remove photo ' + (i + 1)}

                disabled={waiting}
                onClick={() => update({ photoIds: draft.photoIds.filter((x) => x !== id) })}
              >
                <img
                  src={'/api/photos/' + id + '/image/thumb'}
                  className="size-14 rounded-lg object-cover"
                  alt={'View ' + (i + 1)}
                />
                <X className="absolute right-0 top-0 size-5 rounded-full bg-black/70 p-1 text-white" />
              </Button>
            ))}
          </div>
        )}
        {draft.uploads.map((id, index) => {
          const item = queue.find((i) => i.id === id);
          return (
            <div key={id} role="status" className="flex items-center justify-between gap-2 text-sm">
              {item?.status === 'failed' ? (
                <Button type="button" variant="link" size="inline" className="text-left underline" onClick={() => retry(id)}>
                  Retry upload · {item.error}
                </Button>
              ) : !item && !lookup.isFetching && online ? (
                <Button type="button" variant="link" size="inline" className="text-left underline" onClick={() => void lookup.refetch()}>
                  Check pending photo {index + 1}
                </Button>
              ) : (
                <span>
                  Photo {index + 1} pending · {item?.status ?? 'checking upload'}
                </span>
              )}
              <Button
                type="button"
                variant="link"
                size="inline"
                className="shrink-0 underline"
                aria-label={'Detach photo ' + (index + 1)}
                onClick={() => update({ uploads: draft.uploads.filter((x) => x !== id) })}
              >
                Detach
              </Button>
            </div>
          );
        })}
        {picker && see && !waiting && (
          <Photos
            jobId={jobId}
            name={history.data?.name ?? 'Job photos'}
            selected={draft.photoIds}
            capacity={capacity}
            attach={(ids) => update({ uploads: [...draft.uploads, ...ids] })}
            change={(photoIds) => update({ photoIds })}
          />
        )}
        <div className="flex flex-wrap items-center justify-between gap-2">
          {see && (
            <Button disabled={waiting} variant="outline" onClick={() => setPicker((v) => !v)}>
              <Camera />
              {picker ? 'Done' : 'Job photos'}
            </Button>
          )}
          <Button
            onClick={() => void ask()}
            disabled={
              !online ||
              waiting ||
              listening ||
              !!draft.uploads.length ||
              (!see && !!draft.photoIds.length) ||
              !draft.question.trim()
            }
          >
            <Send />
            {waiting ? 'Checking…' : draft.parentId ? 'Send follow-up' : 'Ask'}
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          OpenAI checks your question, selected photos and job equipment privately. Leave out client details and
          passwords. Verify guidance before acting.
        </p>
        {storageError && (
          <p role="alert" className="text-sm">
            Storage unavailable. Keep this window open.
          </p>
        )}
        {!online && (
          <p role="status" className="text-sm">
            Offline. Your question is pending. Send it once reconnected.
          </p>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </div>
      {history.isError && (
        <Button type="button" variant="link" size="inline" className="underline" onClick={() => void history.refetch()}>
          Reload recent answers
        </Button>
      )}
      {entries.map((turn) => (
        <article key={turn.id} className="space-y-3 border-t pt-4 text-sm">
          <div className="text-xs text-muted-foreground">
            {when(turn.createdAt)}
            {turn.parentId ? ' · Follow-up' : ''}
            {turn.photoIds.length ? ' · ' + turn.photoIds.length + ' attached' : ''}
          </div>
          <p className="font-semibold">{turn.question}</p>
          {turn.answer ? (
            <>
              <p className="whitespace-pre-wrap leading-relaxed">{turn.answer}</p>
              {turn.guides.map((g) => (
                <a key={g.url} href={g.url} target="_blank" rel="noopener noreferrer" className="block underline">
                  {g.title}
                </a>
              ))}
              <Button
                type="button"
                variant="link"
                size="inline"
                className="underline"
                disabled={waiting}
                onClick={(e) => {
                  update({
                    parentId: turn.id,
                    ...(draft.photoIds.length || draft.uploads.length ? {} : { photoIds: turn.photoIds }),
                  });
                  e.currentTarget.closest('[role=dialog]')?.querySelector('textarea')?.focus();
                }}
              >
                Ask a follow-up
              </Button>
              <Resolution turn={turn} url={url} refresh={refresh} />
            </>
          ) : turn.error ? (
            <div role="alert">
              {turn.error}{' '}
              <Button
                type="button"
                variant="link"
                size="inline"
                className="underline"
                disabled={waiting || !!draft.question || !!draft.photoIds.length || !!draft.uploads.length}
                onClick={(e) => {
                  update({ parentId: turn.parentId, photoIds: turn.photoIds, question: turn.question });
                  e.currentTarget.closest('[role=dialog]')?.querySelector('textarea')?.focus();
                }}
              >
                Edit and retry
              </Button>
            </div>
          ) : (
            <p role="status">Answer pending…</p>
          )}
        </article>
      ))}
    </DialogContent>
  );
}
