import { useState } from 'react';
import type { KickoffAction, KickoffView } from '@shared/kickoff';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { ApiError, post } from '@/lib/api';

export type KickoffDialogState = {
  kind: KickoffAction['action'];
  room?: string;
  questionId?: string;
  draft?: string;
};

const labels = {
  site: ['Match the installation property', 'Confirm property'],
  assign: ['Assign a project manager', 'Assign manager'],
  return: ['Return a question', 'Return to owner'],
  reply: ['Record a reply', 'Save for review'],
  resolve: ['Record the decision', 'Save decision'],
  instruction: ['Crew instructions', 'Save instructions'],
  review: ['Review the package', 'Finish review'],
  meeting: ['Record the kickoff meeting', 'Save meeting'],
  accept: ['Accept this package', 'Accept package'],
};

// Keep the exact package the person saw when they opened the dialog. A query
// refresh in another tab must never silently retarget a pending confirmation.
export function KickoffDialog({ value, dialog, close, saved }: {
  value: KickoffView; dialog: KickoffDialogState; close: () => void; saved: (next: KickoffView) => void;
}) {
  const [v] = useState(value);
  const { kind, questionId } = dialog;
  const [key, setKey] = useState(dialog.room ?? '');
  const room = v.rooms.find(r => r.key === key);
  const [person, setPerson] = useState('');
  const [waitingOn, setWaitingOn] = useState('');
  const [date, setDate] = useState(kind === 'meeting' ? v.today : '');
  const [note, setNote] = useState(kind === 'instruction' ? room?.note?.instruction ?? '' : dialog.draft ?? '');
  const [test, setTest] = useState(room?.note?.test ?? '');
  const [addresses, setAddresses] = useState(room?.note?.ipAssignments?.map(a => a.device + ' = ' + a.address).join('\n') ?? '');
  const [seen, setSeen] = useState<string[]>([]);
  const [checked, setChecked] = useState(false);
  const [operationId] = useState(() => crypto.randomUUID());
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  const choices = v.people.filter(p => kind === 'assign' ? p.pm && p.id !== v.pmUserId
    : kind === 'meeting' ? v.meetingRequirement?.attendeeIds.includes(p.id) : true);
  const noteOk = note.trim().length >= 3;
  const title = labels[kind][0];
  const statement = {
    site: 'Choose the verified installation address. This keeps the address on the accepted proposal unchanged.',
    assign: v.pmUserId ? 'A transfer requires a fresh review and meeting with the new manager.' : 'The assigned manager reviews and accepts this job in person.',
    return: 'Assign one question. Today will show it when due or when a reply is recorded.',
    reply: v.decisions.find(d => d.id === questionId)?.issue,
    resolve: v.decisions.find(d => d.id === questionId)?.issue,
    instruction: (room?.room ?? '') + ' · Record how to deliver the agreed scope. Use a change order for new work.',
    review: v.number + ' · ' + (v.lastAccepted ? 'Confirm what changed since the last acceptance.' : 'Confirm the scope and work for each room.'),
    meeting: v.meetingRequirement?.role === 'project_manager'
      ? 'You manage this job as the company owner. Record the meeting you held with a separate project manager after your review.'
      : 'Record the meeting you held with the company owner after reviewing this package.',
    accept: v.number + ' · ' + (v.lastAccepted ? 'Accept the reviewed changes and retain the original kickoff.' : 'Take responsibility for the reviewed scope after kickoff.'),
  }[kind];

  function action(): KickoffAction | null {
    switch (kind) {
      case 'site': return person && noteOk ? { action: kind, propertyId: person, evidence: note } : null;
      case 'assign': return person ? { action: kind, pmUserId: person } : null;
      case 'return': return person && date && noteOk ? { action: kind, issue: note, roomKey: key || null, ownerId: person, dueDate: date,
        ...(waitingOn.trim() && { waitingOn: waitingOn.trim() }) } : null;
      case 'reply': return questionId && noteOk ? { action: kind, issueId: questionId, summary: note } : null;
      case 'resolve': return questionId && noteOk ? { action: kind, issueId: questionId, evidence: note } : null;
      case 'instruction': return key && noteOk && test.trim().length >= 3 ? {
        action: kind, roomKey: key, instruction: note, test,
        ipAssignments: addresses.split(/\r?\n/).filter(s => s.trim()).map(s => {
          const [device, ...rest] = s.split('=');
          return {device: device.trim(), address: rest.join('=').trim()};
        }),
      } : null;
      case 'review': return checked && seen.length === v.changedRooms.length && (noteOk || v.racks.length)
        ? { action: kind, rooms: seen, checkedPlans: true, ...(!v.racks.length && { noRackReason: note }) } : null;
      case 'meeting': return v.meetingRequirement?.attendeeIds.includes(person) && date && noteOk
        ? { action: kind, attendeeId: person, summary: note, heldOn: date } : null;
      case 'accept': return v.review && v.meeting ? { action: kind, reviewId: v.review.id } : null;
    }
  }
  async function submit() {
    const change = action();
    if (!change || working) return;
    setWorking(true);
    setError('');
    try {
      saved(await post<KickoffView>('/api/lifecycle/jobs/' + v.jobId + '/pm-package', { operationId, version: v.version, change }));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not confirm the save. Check your connection and try again.');
      setWorking(false);
    }
  }
  const noteLabel = {
    site: 'How did you verify the installation property?', assign: '', return: 'What needs a decision?', resolve: 'What was confirmed and how?', meeting: 'What was agreed?',
    reply: 'Who replied and what did they say?',
    instruction: 'Installation or programming steps', review: v.racks.length ? '' : 'Why is no rack required?', accept: '',
  }[kind];
  return <Dialog open onOpenChange={open => { if (!open && !working) close(); }}>
    <DialogContent data-glass-off="" className="min-w-0 [overflow-wrap:anywhere]" onInteractOutside={event => event.preventDefault()}>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{statement}</DialogDescription>
      </DialogHeader>
      {kind === 'site' && <div className="min-w-0 space-y-1.5">
        {v.signedSite && <p className="text-small text-ink-muted">Proposal address · {v.signedSite}</p>}
        <Label htmlFor="ko-site">Installation property</Label>
        <select id="ko-site" className="min-h-11 w-full min-w-0" value={person} onChange={e => setPerson(e.target.value)}>
          <option value="">Choose a property</option>
          {v.sites.map(site => <option key={site.id} value={site.id}>
            {[site.label, site.address].filter(Boolean).join(' · ')}
          </option>)}
        </select>
        {person && <p className="text-sm">{v.sites.find(site => site.id === person)?.address}</p>}
      </div>}
      {kind === 'return' && <div className="min-w-0 space-y-1.5">
        <Label htmlFor="ko-area">Affected area</Label>
        <select id="ko-area" className="min-h-11 w-full min-w-0" value={key} onChange={event => setKey(event.target.value)}>
          <option value="">Entire job</option>
          {v.rooms.map(r => <option key={r.key} value={r.key}>{r.room}</option>)}
        </select>
      </div>}
      {['assign','return','meeting'].includes(kind) && <div className="min-w-0 space-y-1.5">
        <Label htmlFor="ko-person">{kind === 'assign' ? 'Project manager' : kind === 'meeting' ? 'Reviewed with' : 'Decision owner'}</Label>
        <select id="ko-person" className="min-h-11 w-full min-w-0" value={person} onChange={event => setPerson(event.target.value)}>
          <option value="">Choose a person</option>
          {choices.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        {!choices.length && <p className="text-small text-ink-muted">{kind === 'meeting' && v.meetingRequirement?.issue ||
          'No eligible person is available. Check account access with the office.'}</p>}
      </div>}
      {(kind === 'meeting' || kind === 'return') && <div className="min-w-0 space-y-1.5">
        <Label htmlFor="ko-date">{kind === 'meeting' ? 'Meeting date' : 'Decision due'}</Label>
        <Input id="ko-date" type="date" className="min-h-11 w-full min-w-0" value={date}
          max={kind === 'meeting' ? v.today : undefined} onChange={e => setDate(e.target.value)} />
      </div>}
      {kind === 'return' && <div className="min-w-0 space-y-1.5">
        <Label htmlFor="ko-waiting">Waiting on (optional)</Label>
        <Input id="ko-waiting" className="min-h-11" maxLength={100} value={waitingOn}
          placeholder="Name or role, such as builder" onChange={e => setWaitingOn(e.target.value)}/>
      </div>}
      {kind === 'review' && <div className="min-w-0 divide-y divide-line">
        {v.rooms.filter(r => v.changedRooms.includes(r.key)).map(r =>
          <label key={r.key} className="flex min-h-11 items-center gap-3 py-2 text-sm">
            <Checkbox checked={seen.includes(r.key)} onCheckedChange={ok => setSeen(items => ok ? [...items,r.key] : items.filter(k => k !== r.key))}/>
            {r.room}
          </label>)}
        <label className="flex min-h-11 items-center gap-3 py-2 text-sm">
          <Checkbox checked={checked} onCheckedChange={ok => setChecked(!!ok)}/>
          I checked the scope, applicable drawings and open tests.
        </label>
      </div>}
      {noteLabel && <div className="min-w-0 space-y-1.5">
        <Label htmlFor="ko-note">{noteLabel}</Label>
        <Textarea id="ko-note" rows={3} maxLength={1500} value={note} onChange={e => setNote(e.target.value)} />
      </div>}
      {kind === 'reply' && <p className="text-small text-ink-muted">Use a brief summary without contact details. This brings the question to Today for review. The hold stays in place.</p>}
      {kind === 'instruction' && <div className="min-w-0 space-y-1.5">
        <Label htmlFor="ko-test">Feature test and expected result</Label>
        <Textarea id="ko-test" rows={3} maxLength={1500} value={test} onChange={e => setTest(e.target.value)} />
      </div>}
      {kind === 'instruction' && <div className="min-w-0 space-y-1.5">
        <Label htmlFor="ko-addresses">Private IP assignments (optional)</Label>
        <Textarea id="ko-addresses" rows={2} maxLength={12000} value={addresses} onChange={e => setAddresses(e.target.value)}
          placeholder="Patio controller = 192.168.1.20" aria-describedby="ko-address-tip"/>
        <p id="ko-address-tip" className="text-small text-ink-muted">One confirmed device and address per line. Leave out passwords.</p>
      </div>}
      {kind === 'accept' && <p className="text-sm">The site, materials, Engineering tests and purchasing still need their own checks.</p>}
      {!!error && <p role="alert" className="text-sm text-danger">{error}</p>}
      <DialogFooter>
        <Button className="min-h-11" variant="outline" disabled={working} onClick={close}>Cancel</Button>
        <Button className="min-h-11" data-testid="kickoff-confirm" disabled={working || !action()} onClick={submit}>
          {working ? 'Saving…' : labels[kind][1]}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
