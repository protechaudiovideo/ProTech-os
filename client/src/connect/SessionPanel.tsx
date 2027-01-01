import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Check, Copy, FileText, PanelsTopLeft, Video } from 'lucide-react';
import type { SessionCard, SessionIndex } from '@shared/connect';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DisclosureSummary } from '@/components/ui/disclosure';
import { Input } from '@/components/ui/input';
import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';
import { ApiError, get, post } from '@/lib/api';
import { sessionPath } from './links';
import { callStatus, recordingStatus, issue, pathFor, recapLabel, shortDate, type Command, type Controls } from './session';
import { Recording, StopNotice } from './Recording';
import { Recap, Repair } from './Recap';

const ReviewSpace = lazy(() => import('./ReviewSpace'));

type Props = {
  index: SessionIndex; id: string; jobId: string; phone: boolean;
  onBack: () => void; onChange: () => void;
};

// Reserve a new tab in the gesture. Provider URLs come only from a successful
// live authorization and never enter the query cache, DOM or copied job link.
async function launch<T extends { url?: string }>(kind: 'zoom'|'fireflies', simulated: boolean, request: () => Promise<T>) {
  if (simulated) return request();
  const target = window.open('about:blank', '_blank');
  if (!target) throw new Error('popup');
  target.opener = null;
  const meta = target.document.createElement('meta');
  meta.name = 'referrer';
  meta.content = 'no-referrer';
  target.document.head.append(meta);
  target.document.title = 'Checking access…';
  try {
    const result = await request();
    const url = new URL(result.url ?? '');
    const valid = kind === 'zoom'
      ? /^(?:[a-z0-9-]+\.)?zoom\.us$/.test(url.hostname) && /^\/j\/[1-9]\d{8,10}$/.test(url.pathname) &&
        (!url.search || /^\?pwd=[\w.~%-]{1,512}$/.test(url.search))
      : url.hostname === 'app.fireflies.ai' && /^\/view\/[\w-]+$/.test(url.pathname) && !url.search;
    if (!valid || url.protocol !== 'https:' || url.port || url.username || url.password || url.hash) throw new Error('invalid');
    target.location.replace(url.href);
    return result;
  } catch (err) {
    target.close();
    throw err;
  }
}

function CopyLink({ session }: { session: SessionCard }) {
  const [result, setResult] = useState<'copied'|'manual'>();
  const link = window.location.origin + sessionPath(session.jobId, session.id);
  return <>
    <Button size="sm" variant="outline" data-testid="connect-copy" onClick={async () => {
      try { await navigator.clipboard.writeText(link); setResult('copied'); }
      catch { setResult('manual'); }
    }}>{result === 'copied' ? <><Check />Copied</> : <><Copy />Copy private link</>}</Button>
    {result === 'manual' && <Input aria-label="Private session link" variant="readout" value={link} readOnly onFocus={e => e.target.select()} />}
  </>;
}

type Confirmation = {
  change: Command;
  label: string;
  message: string;
  version: number;
};

function SessionActions({ controls, confirm, review }: {
  controls: Controls; confirm: (data: Omit<Confirmation, 'version'>) => void; review: () => void;
}) {
  const { index, session: s, owner, busy, phone, run } = controls;
  const member = s.members.find(m => m.userId === index.userId);
  const closed = s.call === 'ended' || s.call === 'cancelled';
  const available = s.live && ['ready', 'launched', 'joined'].includes(s.call);
  const needsCheck = ['creating', 'uncertain'].includes(s.call);
  if (phone) return closed ? null : <p className="text-small text-ink-muted">Use a computer to join or manage this session.</p>;
  return <>
    <LayoutRow>
      {available && <Button data-testid="connect-join" variant={member?.joined ? 'outline' : 'default'}
        disabled={busy} onClick={() => void run({ kind: 'join' })}><Video />{member?.joined ? 'Rejoin' : 'Join'}</Button>}
      {available && member?.launched && !member.joined &&
        <Button data-testid="connect-joined" variant="secondary" disabled={busy}
          onClick={() => void run({ kind: 'joined' })}>I joined Zoom</Button>}
      {(available || closed || (!s.live && !needsCheck && s.call !== 'failed')) &&
        <Button data-testid="connect-review" variant={available && member?.joined ? 'default' : 'secondary'}
          onClick={review}><PanelsTopLeft />{available ? 'Review together' : 'Review copies'}</Button>}
      {available && <CopyLink session={s} />}
      {owner && needsCheck && <Button data-testid="connect-reconcile" disabled={busy || !index.enabled}
        onClick={() => void run({ kind: 'reconcile' })}>Check Zoom room</Button>}
    </LayoutRow>
    {available && <>
      <p className="text-small text-ink-muted">
        Open Zoom desktop and choose computer audio. {s.scope === 'screen' ? 'Keep cameras off.' : 'Cameras are optional.'}
        {' '}The private ProTech link requires sign-in.
      </p>
      <details>
        <DisclosureSummary>Share a window or give control</DisclosureSummary>
        <LayoutStack space="tight" className="text-small text-ink-muted">
          <p>Use a limited account. Close sensitive apps and credentials first. Share one clean window. Control can reach beyond that window. Check Screen Recording and Accessibility on a Mac.</p>
          <p>In Zoom, have the other person request control. Grant it only to that person. Never grant a bot control. Keep automatic acceptance and clipboard sharing off.</p>
          <p>Try drawing and switching back to input. Choose Stop remote control or Stop share before swapping roles, entering passwords or approving work. Check again after reconnecting. End the call if you cannot confirm control stopped.</p>
        </LayoutStack>
      </details>
    </>}
    <LayoutStack space="tight" className="border-t border-line pt-3">
      <h3 className="font-semibold">Participants</h3>
      {s.members.map(m => <LayoutRow key={m.userId} className="justify-between">
        <span>{m.name}{m.role === 'owner' && ' · Host'}{m.userId === index.userId && ' (you)'}</span>
        <LayoutRow>
          <span className="text-small text-ink-muted">{m.revoked ? 'Access removed' :
            [m.joined ? 'Joined' : m.launched ? 'Launch requested' : 'Invited', s.scope !== 'off' && (m.consent === 'off' ? 'Declined' :
              m.consent === s.scope ? 'Agreed' : s.capture === 'pending' && 'Consent pending')].filter(Boolean).join(' · ')}</span>
          {owner && !m.revoked && m.role !== 'owner' && <Button variant="link" tone="destructive" size="inline"
            disabled={busy} aria-label={'Remove ' + m.name} onClick={() => confirm({
              label: 'Remove access', change: { kind: 'revoke', userId: m.userId },
              message: 'Remove ' + m.name + ' from this private session and its history? Stop recording, remove them from Zoom and revoke any Fireflies access separately.',
            })}>Remove</Button>}
        </LayoutRow>
      </LayoutRow>)}
    </LayoutStack>
    <Recording {...controls} />
    {owner && !closed && <LayoutRow className="border-t border-line pt-3">
      {available &&
        <Button variant="destructive" size="sm" data-testid="connect-end" disabled={busy} onClick={() => confirm({
          label: 'End for everyone', change: { kind: 'end' },
          message: 'Stop remote control, sharing and every recorder in Zoom. Request that Zoom end the meeting for everyone, then verify it closed.',
        })}>End meeting</Button>}
      {['ready', 'failed'].includes(s.call) && <Button variant="outline" size="sm" disabled={busy} data-testid="connect-cancel"
        onClick={() => confirm({
          label: 'Cancel session', change: { kind: 'cancel' },
          message: s.existing || s.call === 'failed' ? 'Close this session in ProTech OS. Check Zoom separately.' :
            'Cancel this private session and its Zoom room. Check Zoom for the result.',
        })}>Cancel session</Button>}
      {s.call !== 'creating' && s.call !== 'failed' && <Button variant="link" size="sm" disabled={busy}
        data-testid="connect-manual-end" onClick={() => confirm({
          label: 'Confirm ended', change: { kind: 'confirm_end' },
          message: s.call === 'uncertain' ? 'I checked Zoom for this exact meeting. I verified there is no active room, sharing or recording. This closes the session in ProTech OS.' : 'I ended the meeting for everyone in Zoom and verified that control, sharing and all recorders are off. This only updates ProTech OS.',
        })}>{s.call === 'uncertain' ? 'I checked Zoom' : 'Already ended in Zoom'}</Button>}
    </LayoutRow>}
  </>;
}

export default function Session({ index, id, jobId, phone, onBack, onChange }: Props) {
  const path = pathFor(jobId) + '/' + id;
  const candidate = new URLSearchParams(window.location.search).get('candidate');
  const [panel, setPanel] = useState<'main'|'recap'|'repair'>(candidate ? 'recap' : 'main');
  const [review, setReview] = useState(false);
  const [confirmation, confirm] = useState<Confirmation>();
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [error, setError] = useState('');
  const client = useQueryClient();
  const queryKey = [path, index.userId];
  const valid = /^[a-f0-9-]{36}$/i.test(id);
  const query = useQuery<SessionCard>({
    queryKey, queryFn: () => get(path), enabled: valid, retry: false, gcTime: 0, staleTime: 0,
    refetchInterval: q => q.state.error ? false : q.state.data?.live ? 3000 : 12_000,
  });
  useEffect(() => {
    if (!(query.error instanceof ApiError) || ![401, 403, 404].includes(query.error.status)) return;
    // Do not leave the private session title in the picker after a revocation.
    client.setQueryData<SessionIndex>([pathFor(jobId), index.userId], current => current && ({
      ...current, sessions: current.sessions.filter(row => row.id !== id),
    }));
  }, [query.error, client, jobId, index.userId, id]);
  const s = query.error ? undefined : query.data;
  if (!s || s.id !== id || s.jobId !== jobId) {
    const denied = !valid || query.error || s;
    return <DialogHeader>
      <DialogTitle>Working session</DialogTitle>
      <DialogDescription role="status">{denied ? 'This link is unavailable. Check the job and your account.' : 'Checking access…'}</DialogDescription>
      {denied && <LayoutRow>
        <Button variant="outline" onClick={onBack}>Back to job</Button>
        {valid && <Button variant="secondary" onClick={() => void query.refetch()}>Check again</Button>}
      </LayoutRow>}
    </DialogHeader>;
  }
  const session = s;
  const owner = s.ownerId === index.userId;
  const detail = !phone && owner && panel === 'repair' ? 'repair' : panel === 'recap' ? 'recap' : 'main';
  function show(next: typeof panel) {
    setError('');
    setPanel(next);
  }
  async function run(change: Command | {kind:'playback'}) {
    if (lock.current) return false;
    lock.current = true;
    setError('');
    setBusy(true);
    try {
      const expectedVersion = session.version;
      if (change.kind === 'playback') {
        await launch('fireflies', index.simulated, () => post<{url:string}>(path + '/playback', { expectedVersion }));
      } else {
        const save = () => post<{session:SessionCard; url?:string}>(path, { ...change, expectedVersion });
        const result = change.kind === 'join' ? await launch('zoom', index.simulated, save) : await save();
        await client.cancelQueries({ queryKey });
        client.setQueryData<SessionCard>(queryKey, previous =>
          !previous || previous.version > result.session.version ? previous : result.session);
        onChange();
      }
      return true;
    } catch (e) {
      const blocked = e instanceof Error && e.message === 'popup';
      if (!blocked && (change.kind === 'playback' || change.kind === 'review')) {
        // A provider denial can precede any change to the OS session version.
        const recapKey = [path + '/recap', index.userId];
        await client.cancelQueries({ queryKey: recapKey });
        client.setQueriesData({ queryKey: recapKey }, null);
      }
      setError(blocked ? 'Allow a new tab for ProTech OS and try again.' : issue(e));
      void query.refetch();
      return false;
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  const controls: Controls = { index, session, owner, phone, busy, run };
  const canRepair = owner && !phone && s.method === 'fireflies' && s.scope !== 'off' &&
    (s.recap !== 'none' || ['recording', 'stopped'].includes(s.capture));
  return <>
    <DialogHeader>
      <DialogTitle>{detail === 'main' ? s.purpose : detail === 'repair' ? 'Review link' : 'Private recap'}</DialogTitle>
      <DialogDescription>{index.job?.name} · {index.job?.address} · {shortDate(s.createdAt)}</DialogDescription>
    </DialogHeader>
    <LayoutRow className="justify-between">
      <Button variant="link" size="inline" disabled={busy} onClick={() => detail === 'main' ? onBack() : show('main')}>
        <ArrowLeft />{detail === 'main' ? 'All sessions' : 'Back to session'}
      </Button>
      {detail === 'main' && !phone && s.live && <span className="text-small text-ink-muted">Join by {shortDate(s.expiresAt)}</span>}
    </LayoutRow>
    {s.notice && (phone || s.capture !== 'stop_required') && <p role="status" className="text-warn">{s.notice}</p>}
    {!phone && !review && <StopNotice {...controls} />}
    {error && <p role="alert" className="text-danger">{error}</p>}
    {detail === 'recap' ? <Recap {...controls} candidate={candidate} playback={() => run({ kind: 'playback' })} /> :
      detail === 'repair' ? <Repair {...controls} done={() => show('main')} /> : <>
        <dl data-testid="connect-status" aria-live="polite" className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          <div><dt className="text-small text-ink-muted">Zoom call</dt><dd className="font-semibold">{callStatus(s)}</dd></div>
          <div><dt className="text-small text-ink-muted">Recording</dt><dd className="font-semibold">{recordingStatus(s)}</dd></div>
          <div><dt className="text-small text-ink-muted">Recap</dt><dd className="font-semibold">{recapLabel[s.recap]}</dd></div>
        </dl>
        {s.sources.length > 0 && <p className="text-small text-ink-muted">{s.sources.map(source => source.label).join(' • ')}</p>}
        {(s.recap === 'ready' || canRepair) && <LayoutRow>
          {s.recap === 'ready' && <Button data-testid="connect-recap" disabled={busy} onClick={() => show('recap')}><FileText />Open recap</Button>}
          {canRepair && <Button variant="outline" data-testid="connect-repair" disabled={busy} onClick={() => show('repair')}>Review link</Button>}
        </LayoutRow>}
        <SessionActions controls={controls} review={() => setReview(true)}
          confirm={proposal => confirm({ ...proposal, version: s.version })} />
        {s.purpose === 'Kickoff' && <p className="text-small text-ink-muted">The project manager records the discussion and accepts the package separately in Kickoff.</p>}
      </>}
    {review && !phone && <Suspense fallback={<p role="status">Opening project views…</p>}>
      <ReviewSpace jobId={jobId} sessionId={s.id} userId={index.userId} simulated={index.simulated} onClose={() => setReview(false)}
        notice={<>
          <StopNotice {...controls} inReview />
          {error && <p role="alert" className="text-danger">{error}</p>}
        </>} />
    </Suspense>}
    {confirmation && <Dialog open onOpenChange={open => { if (!open && !busy) confirm(undefined); }}>
      <DialogContent closeFirst>
        <DialogHeader>
          <DialogTitle>{confirmation.label}</DialogTitle>
          <DialogDescription>{confirmation.message}</DialogDescription>
        </DialogHeader>
        {confirmation.version !== s.version && <p className="text-warn">The session changed. Go back and check it first.</p>}
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={() => confirm(undefined)}>Go back</Button>
          <Button variant="destructive" data-testid="connect-confirm" disabled={busy || confirmation.version !== s.version}
            onClick={async () => { await run(confirmation.change); confirm(undefined); }}>{confirmation.label}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>}
  </>;
}
