import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ExternalLink } from 'lucide-react';
import type { RecapDetail, RepairCandidate } from '@shared/connect';
import { StatusBadge } from '@/components/ds';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { ChoiceField } from '@/components/ui/choice-field';
import { DialogFooter } from '@/components/ui/dialog';
import { FieldStack } from '@/components/ui/field-stack';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';
import { get } from '@/lib/api';
import { pathFor, type Controls } from './session';

export function Recap({ index, session: s, phone, owner, run, busy, candidate, playback }: Controls & {
  candidate: string | null;
  playback: () => Promise<boolean>;
}) {
  const url = pathFor(s.jobId) + '/' + s.id + '/recap';
  const [pending, select] = useState<string>();
  const target = useRef<HTMLLIElement>(null);
  // Keep all private text out of the job cache. Each open checks current source permissions.
  const query = useQuery<RecapDetail | null>({
    queryKey: [url, index.userId, s.version], queryFn: () => get(url), enabled: s.recap === 'ready',
    staleTime: 0, gcTime: 0, retry: false, refetchOnWindowFocus: 'always', refetchInterval: 60_000,
  });
  const data = s.recap === 'ready' && !query.error ? query.data : null;
  const canReview = owner && !phone && index.enabled;
  useEffect(() => {
    if (data && candidate) target.current?.scrollIntoView({ block: 'nearest' });
  }, [candidate, !!data]);
  if (!data) return query.isFetching ? <p role="status">Checking Fireflies access…</p> : <LayoutStack>
    <p role="alert">Private recap unavailable. Check the Fireflies connection, recording permissions and retention period.</p>
    {s.recap === 'ready' && <div><Button variant="secondary" onClick={() => void query.refetch()}>Check again</Button></div>}
  </LayoutStack>;
  return <>
    {data.playback && <div><Button data-testid="connect-playback" disabled={busy} variant="secondary"
      onClick={() => void playback()}><ExternalLink />Open in Fireflies</Button></div>}
    {data.summary && <p className="whitespace-pre-line">{data.summary}</p>}
    {data.actions.length > 0 && <LayoutStack space="related" className="border-t border-line pt-3">
      <h3 className="font-semibold">Proposed actions</h3>
      <p className="text-small text-ink-muted">Check these suggestions against the discussion.{canReview &&
        ' Adding a reminder to your Inbox does not approve work or change the job.'}</p>
      <ul className="divide-y divide-line">
        {data.actions.map((a, i) => <li key={a.id} ref={candidate === a.id ? target : undefined}
          className={candidate === a.id ? 'bg-brand-soft p-2' : 'py-2'}>
          <LayoutStack space="related">
            <LayoutRow className="justify-between">
              <span className="min-w-0 flex-1">{a.text}</span>
              {a.reviewed ? <StatusBadge tone="ok">Sent for review</StatusBadge> :
                canReview && pending !== a.id && <Button size="sm" variant="outline" disabled={busy}
                  data-testid={'connect-request-' + i} onClick={() => select(a.id)}>Request review</Button>}
            </LayoutRow>
            {pending === a.id && !a.reviewed && canReview && <>
              <p>Add a private reminder for this action? Its wording stays in the recap.</p>
              <DialogFooter layout="compact">
                <Button variant="outline" disabled={busy} onClick={() => select(undefined)}>Cancel</Button>
                <Button data-testid="connect-confirm-review" disabled={busy} onClick={async () => {
                  if (await run({ kind: 'review', candidateId: a.id, confirmed: true })) select(undefined);
                }}>Add to Inbox</Button>
              </DialogFooter>
            </>}
          </LayoutStack>
        </li>)}
      </ul>
    </LayoutStack>}
    {!data.actions.length && <p className="text-small text-ink-muted">No actions were proposed.</p>}
  </>;
}

type RepairMode = 'attach'|'retry'|'relink'|'detach';
const titles: Record<RepairMode, string> = {
  retry: 'Retry verification', attach: 'Attach recap', relink: 'Correct link', detach: 'Detach recap',
};

export function Repair({ index, session: s, busy, run, done }: Controls & { done: () => void }) {
  const url = pathFor(s.jobId) + '/' + s.id + '/repair';
  const { data, error, refetch } = useQuery<RepairCandidate[]>({
    queryKey: [url, index.userId, s.version], queryFn: () => get(url), retry: false, gcTime: 0, staleTime: 0,
  });
  const [choice, setMode] = useState<RepairMode>();
  const mode = !index.enabled ? 'detach' : choice ?? (data?.length ? 'retry' : 'attach');
  const [source, setSource] = useState<string>();
  const [reason, setReason] = useState('');
  const [checked, setChecked] = useState<string>();
  const owner = s.members.find(m => m.role === 'owner');
  const manual = mode === 'attach' || mode === 'relink';
  const correction = mode === 'relink' || mode === 'detach';
  const id = (source ?? (data?.length === 1 ? data[0].meetingId : '')).trim();
  const known = data?.find(candidate => candidate.meetingId === id);
  const consent = JSON.stringify([s.version, mode, id, reason]);
  const valid = /^[\w-]{1,200}$/.test(id) && (manual || !!known) && (!correction || reason.trim().length >= 8) &&
    checked === consent && (index.enabled || mode === 'detach');
  if (error) return <LayoutRow role="alert">
    Could not load the recording links. <Button variant="link" size="inline" onClick={() => void refetch()}>Try again</Button>
  </LayoutRow>;
  if (!data) return <p role="status">Checking recording links…</p>;
  return <>
    <LayoutStack space="tight">
      <p className="font-semibold">Recording owner · {owner?.name}</p>
      <p className="text-small text-ink-muted">Verify the exact room, date, participants and property in Fireflies. Every correction is audited.</p>
      {!data.length && <p className="text-small text-warn">{index.enabled
        ? 'No matching result yet. Verify a Fireflies meeting ID to attach manually.'
        : 'Connect is paused. There is no recap to detach.'}</p>}
    </LayoutStack>
    <FieldStack>
      <Label htmlFor="connect-repair-kind">Action</Label>
      <ChoiceField id="connect-repair-kind" data-testid="connect-repair-kind" value={mode}
        onChange={e => { setMode(e.target.value as RepairMode); setChecked(undefined); }}>
        {(['retry', 'attach', 'relink', 'detach'] as const).map(k => <option key={k} value={k}
          disabled={(!index.enabled && k !== 'detach') || (!data.length && (k === 'retry' || k === 'detach'))}>{titles[k]}</option>)}
      </ChoiceField>
    </FieldStack>
    <FieldStack>
      <Label htmlFor="connect-meeting">Fireflies meeting ID</Label>
      {manual ? <Input id="connect-meeting" data-testid="connect-meeting" value={source ?? id} spellCheck={false} autoComplete="off"
        maxLength={200} onChange={e => setSource(e.target.value)} /> :
        <ChoiceField id="connect-meeting" data-testid="connect-meeting" value={id} onChange={e => setSource(e.target.value)}>
          <option value="">Choose a meeting</option>
          {data.map(c => <option key={c.meetingId}>{c.meetingId}</option>)}
        </ChoiceField>}
      {known && <p className="text-small text-ink-muted">{known.reason}</p>}
    </FieldStack>
    {correction && <FieldStack>
      <Label htmlFor="connect-reason">Reason for correction</Label>
      <Input id="connect-reason" data-testid="connect-reason" value={reason} minLength={8} maxLength={240}
        autoComplete="off" onChange={e => setReason(e.target.value)} />
      <p className="text-small text-ink-muted">Use at least eight characters. Leave out links, credentials and conversation details.</p>
    </FieldStack>}
    {mode === 'detach' && <p className="text-danger">This removes the private recap and review reminders from ProTech OS. The original stays in Fireflies.</p>}
    {mode === 'relink' && <p className="text-warn">This removes the old link and its review reminders before linking to this job. Check both jobs first.</p>}
    <label className="flex items-start gap-2">
      <Checkbox data-testid="connect-confirm-link" checked={checked === consent}
        onCheckedChange={value => setChecked(value ? consent : undefined)} />
      I verified this meeting, the owner, the job and the installation property.
    </label>
    <DialogFooter>
      <Button variant="outline" disabled={busy} onClick={done}>Cancel</Button>
      <Button data-testid="connect-save-link" disabled={!valid || busy} variant={correction ? 'destructive' : 'default'}
        onClick={async () => {
          if (await run({ kind: mode, meetingId: id, ...(correction && { reason: reason.trim() }),
            ...(manual && { confirmOwnerId: s.ownerId, confirmJobId: s.jobId, confirmPropertyId: s.propertyId }) })) done();
        }}>{busy ? 'Checking…' : titles[mode]}</Button>
    </DialogFooter>
  </>;
}
