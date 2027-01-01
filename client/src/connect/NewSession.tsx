import { useState } from 'react';
import { Minus, Plus } from 'lucide-react';
import type { ConnectMethod, ConnectScope, CreateSession, SessionCard, SessionIndex } from '@shared/connect';
import type { ViewSource } from '@shared/connect-views';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { ChoiceField } from '@/components/ui/choice-field';
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { FieldStack } from '@/components/ui/field-stack';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { post } from '@/lib/api';
import { issue, methodLabel, pathFor, scopeLabel } from './session';

const keyOf = (s: ViewSource) => [s.kind, s.id, s.version].join('/');
type Props = { index: SessionIndex; kickoff: boolean; onCancel: () => void; onCreated: (id: string) => void };

export default function NewSession({ index, kickoff, onCancel, onCreated }: Props) {
  const [purpose, setPurpose] = useState(kickoff ? 'Kickoff' : 'Proposal review');
  const [people, setPeople] = useState(['']);
  const [documents, setDocuments] = useState(() => index.sources.map(keyOf));
  const [existing, setExisting] = useState(false);
  const [joinUrl, setJoinUrl] = useState('');
  const [occurrenceId, setOccurrenceId] = useState('');
  const [scope, setScope] = useState<ConnectScope>('off');
  const [method, setMethod] = useState<ConnectMethod>('fireflies');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [requestId] = useState(() => crypto.randomUUID());
  const [site] = useState(index.job?.propertyId);
  const sources = index.sources.filter(source => documents.includes(keyOf(source)));
  const stale = documents.length !== sources.length;
  const invalid = site !== index.job?.propertyId || !site || stale || sources.length > 100 || !index.canCreate ||
    people.some(id => !index.staff.some(person => person.userId === id)) ||
    (existing && !joinUrl.trim()) || (scope !== 'off' && !index.retentionDays) ||
    (method === 'fireflies' && scope !== 'off' && !index.recording) || (scope === 'audio' && !index.audioOnly);

  async function submit() {
    if (!site || !index.job || invalid || busy) return;
    setBusy(true);
    setError('');
    const body: CreateSession = {
      requestId, propertyId: site, purpose, participantIds: people, scope, method,
      sources: sources.map(({ kind, id, version }) => ({ kind, id, version })),
      ...(existing && { joinUrl: joinUrl.trim(), ...(occurrenceId.trim() && { occurrenceId: occurrenceId.trim() }) }),
    };
    try {
      const result = await post<SessionCard>(pathFor(index.job.id), body);
      onCreated(result.id);
    } catch (e) {
      setError(issue(e));
      setBusy(false);
    }
  }

  return <>
    <DialogHeader>
      <DialogTitle>Start working session</DialogTitle>
      <DialogDescription>{index.job?.name} · {index.job?.address}</DialogDescription>
    </DialogHeader>
    <fieldset disabled={busy} className="min-w-0">
      <LayoutStack>
        <div className="grid grid-cols-2 gap-3">
          <FieldStack>
            <Label htmlFor="connect-purpose">Purpose</Label>
            <ChoiceField id="connect-purpose" data-testid="connect-purpose" value={purpose} onChange={e => setPurpose(e.target.value)}>
              <option>Proposal review</option><option>Floor plan check</option><option>Kickoff</option>
            </ChoiceField>
          </FieldStack>
          <LayoutStack space="related">
            {people.map((id, i) => <FieldStack key={i}>
              <Label htmlFor={'connect-person-' + i}>{i === 0 ? 'Work with' : 'Additional participant'}</Label>
              <LayoutRow wrap={false}>
                <ChoiceField id={'connect-person-' + i} data-testid={i === 0 ? 'connect-person' : 'connect-person-' + i}
                  className="flex-1" value={id} onChange={e => setPeople(people.map((v, n) => i === n ? e.target.value : v))}>
                  <option value="">Choose staff</option>
                  {index.staff.map(person => <option key={person.userId} value={person.userId}
                    disabled={person.userId !== id && people.includes(person.userId)}>{person.name}</option>)}
                </ChoiceField>
                {i > 0 && <Button variant="outline" size="icon" aria-label="Remove participant"
                  onClick={() => setPeople(people.filter((_, n) => n !== i))}><Minus /></Button>}
              </LayoutRow>
            </FieldStack>)}
            {people.length < Math.min(8, index.staff.length) && <div>
              <Button variant="link" size="inline" onClick={() => setPeople([...people, ''])}><Plus />Add participant</Button>
            </div>}
          </LayoutStack>
        </div>
        {!index.staff.length && <p className="text-warn">No other authorized staff are available.</p>}
        <LayoutStack space="related">
          <h3 className="font-semibold">Review together</h3>
          {index.sources.map(s => <label key={keyOf(s)} className="flex items-center gap-2">
            <Checkbox checked={documents.includes(keyOf(s))} onCheckedChange={yes => setDocuments(current =>
              yes ? [...current, keyOf(s)] : current.filter(k => k !== keyOf(s)))} />
            {s.kind === 'proposal' ? 'Proposal · ' + s.name : 'Floor plan'} · {s.label}
          </label>)}
          {stale ? <p role="alert" className="text-warn">A revision changed. <Button variant="link" size="inline"
            onClick={() => setDocuments([])}>Clear selection and choose again</Button></p> :
            <p className="text-small text-ink-muted">{sources.length ? 'Read-only. Each person needs their own access.' :
              'No plan or proposal selected. You can still meet in Zoom.'}</p>}
          {sources.length > 100 && <p role="alert" className="text-warn">Select up to 100 revisions.</p>}
        </LayoutStack>
        <LayoutStack space="related" className="border-t border-line pt-3">
          <h3 className="font-semibold">Zoom room</h3>
          <RadioGroup aria-label="Zoom room" value={existing ? 'existing' : 'new'} onValueChange={v => setExisting(v === 'existing')}>
            <LayoutRow space="section">
              <label className="flex items-center gap-2"><RadioGroupItem value="new" />New unique room</label>
              <label className="flex items-center gap-2"><RadioGroupItem value="existing" data-testid="connect-existing" />Existing invitation</label>
            </LayoutRow>
          </RadioGroup>
          {existing && <>
            <FieldStack>
              <Label htmlFor="connect-zoom-link">Original Zoom participant link</Label>
              <Input id="connect-zoom-link" data-testid="connect-zoom-link" type="url" autoComplete="off" spellCheck={false}
                placeholder="https://zoom.us/j/…" value={joinUrl} maxLength={1024} onChange={e => setJoinUrl(e.target.value)} />
              <p className="text-small text-ink-muted">Use a unique room you host. Personal rooms and host links are blocked.</p>
            </FieldStack>
            <FieldStack>
              <Label htmlFor="connect-occurrence">Google Calendar event ID, if scheduled</Label>
              <Input id="connect-occurrence" data-testid="connect-occurrence" value={occurrenceId} autoComplete="off" maxLength={256}
                onChange={e => setOccurrenceId(e.target.value)} />
              <p className="text-small text-ink-muted">Use the exact occurrence ID. Connect checks the original invitation.</p>
            </FieldStack>
          </>}
        </LayoutStack>
        <LayoutStack space="related" className="border-t border-line pt-3">
          <h3 className="font-semibold">Recording</h3>
          <RadioGroup aria-label="Recording method" value={scope === 'off' ? 'off' : method}
            onValueChange={v => { setScope(v === 'off' ? 'off' : 'screen'); setMethod(v === 'off' ? 'fireflies' : v as ConnectMethod); }}>
            <label className="flex items-center gap-2"><RadioGroupItem value="off" />No recording</label>
            <label className="flex items-center gap-2">
              <RadioGroupItem value="fireflies" data-testid="connect-record" disabled={!index.recording || !index.retentionDays} />
              Request recording with Fireflies
            </label>
            {(['zoom_computer', 'zoom_cloud'] as const).map(key => <label key={key} className="flex items-center gap-2">
              <RadioGroupItem value={key} disabled={!index.retentionDays} />{methodLabel[key]}
            </label>)}
          </RadioGroup>
          {(!index.recording || !index.retentionDays) && <p role="status" className="text-warn">
            {!index.retentionDays ? 'Recording needs a retention policy.' : 'Fireflies recording is unavailable.'}
          </p>}
          {scope !== 'off' && <>
            <FieldStack>
              <Label htmlFor="connect-scope">What everyone must agree to</Label>
              <ChoiceField id="connect-scope" data-testid="connect-scope" value={scope} onChange={e => setScope(e.target.value as ConnectScope)}>
                <option value="audio" disabled={!index.audioOnly || method !== 'fireflies'}>
                  {index.audioOnly && method === 'fireflies' ? scopeLabel.audio : 'Voices only · Unavailable'}
                </option>
                <option value="screen">{scopeLabel.screen}</option>
                <option value="camera">{scopeLabel.camera}</option>
              </ChoiceField>
            </FieldStack>
            <p className="text-small text-ink-muted">
              {method === 'fireflies' ? 'Check recap privacy and email recipients before admitting one bot.' :
                'Use one eligible Zoom layout with everyone’s agreement. No automatic uploads or Fireflies recap.'}
              {' '}If visuals are private, leave recording off. Turning cameras off can still capture a shared screen.
            </p>
          </>}
        </LayoutStack>
      </LayoutStack>
    </fieldset>
    <p className="text-small text-ink-muted">This appears on the job. No messages or calendar invitations are sent.</p>
    {site !== index.job?.propertyId && <p role="alert" className="text-danger">The property changed. Close and reopen this form.</p>}
    {error && <p role="alert" className="text-danger">{error}</p>}
    <DialogFooter>
      <Button variant="outline" disabled={busy} onClick={onCancel}>Cancel</Button>
      <Button data-testid="connect-create" disabled={busy || invalid} onClick={submit}>
        {busy ? 'Checking Zoom…' : existing ? 'Verify and attach room' : 'Create session'}
      </Button>
    </DialogFooter>
  </>;
}
