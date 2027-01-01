import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';
import { peerRow } from '@/components/ui/peer-row';
import { methodLabel, scopeLabel, type Controls } from './session';

export function StopNotice({ session: s, owner, busy, run, index, inReview }: Controls & { inReview?: boolean }) {
  const canWithdraw = s.live && s.scope !== 'off' && s.members.some(m => m.userId === index.userId && m.consent === s.scope)
    && !['off', 'declined', 'stopped'].includes(s.capture);
  if (s.capture === 'stop_required') return <LayoutRow role="alert">
    <strong className="text-danger">{s.method === 'fireflies'
      ? 'Stop every recording and remove Fireflies in Zoom now.'
      : 'Stop every Zoom recording now. Remove any recording bot.'}</strong>
    {owner && <Button variant="destructive" size="sm" data-testid="connect-stopped" disabled={busy}
      onClick={() => void run({ kind: 'stopped' })}>All recorders are off</Button>}
  </LayoutRow>;
  if (!inReview || !canWithdraw) return null;
  return <LayoutRow>
    <span className="text-small">{s.capture === 'recording' ? 'Recording confirmed' : 'Recording permitted by you'}</span>
    <Button size="sm" variant="link" tone="destructive" disabled={busy}
      onClick={() => void run({ kind: 'withdraw' })}>Withdraw consent</Button>
  </LayoutRow>;
}

export function Recording({ index, session: s, owner, busy, run }: Controls) {
  const [roster, setRoster] = useState<number>();
  const [indicator, setIndicator] = useState<number>();
  const mine = s.members.find(m => m.userId === index.userId);
  if (!s.live || !mine || s.scope === 'off' || ['off', 'stopped', 'stop_required', 'declined'].includes(s.capture)) return null;
  const bot = s.method === 'fireflies';
  const agreed = mine.consent === s.scope;
  const ready = s.allAgreed && s.members.every(m => m.joined && !m.revoked);
  const invite = bot && !s.existing && s.capture === 'pending';
  const confirmed = s.capture === 'recording';
  const check = bot && (['requested', 'unknown', 'inviting'].includes(s.capture) || (s.existing && s.capture === 'pending'));
  return <LayoutStack space="related" className="border-t border-line pt-3">
    <h3 className="font-semibold">{methodLabel[s.method]} · {scopeLabel[s.scope]}</h3>
    {!confirmed && <p className="text-small text-ink-muted">
      {bot ? 'Fireflies processes and stores the recording. ProTech OS keeps the recap for ' + s.retentionDays +
        ' days. Only these participants with Fireflies access may review it here.' :
        'Use one recording for the listed participants, stored ' +
        (s.method === 'zoom_cloud' ? 'in the host’s Zoom cloud.' : 'on the host’s computer. A local file alone does not give shared playback.') +
        ' Retain for ' + s.retentionDays + ' days. No automatic uploads.'}
      {' '}Check access, email recipients and deletion of each copy separately.
    </p>}
    {!agreed && s.capture === 'pending' && <>
      <p>You can still join if you decline. Keep every recorder out until everyone agrees.</p>
      <div className={peerRow('fit') + ' gap-2'}>
        <Button size="sm" variant="outline" disabled={busy} data-testid="connect-decline"
          onClick={() => void run({ kind: 'decline' })}>Decline</Button>
        <Button size="sm" variant="secondary" disabled={busy} data-testid="connect-agree"
          onClick={() => void run({ kind: 'agree', scope: s.scope, method: s.method })}>I agree</Button>
      </div>
    </>}
    {owner && !confirmed && <>
      {!ready && <p className="text-small text-warn">Everyone must join Zoom, confirm they joined here and agree before recording.</p>}
      {ready && invite && <label className="flex items-start gap-2">
        <Checkbox data-testid="connect-roster" checked={roster === s.version}
          onCheckedChange={checked => setRoster(checked ? s.version : undefined)} />
        I verified the Zoom participants, waiting room, recap privacy and email recipients. There is no recorder yet.
      </label>}
      {invite && <div>
        <Button size="sm" variant="secondary" disabled={busy || !ready || roster !== s.version || !index.recording}
          data-testid="connect-invite" onClick={() => void run({ kind: 'invite', rosterChecked: true })}>Invite Fireflies</Button>
      </div>}
      {check && ready && <LayoutRow>
        <Button size="sm" variant="outline" disabled={busy} data-testid="connect-check" onClick={() => void run({ kind: 'check' })}>Check Fireflies</Button>
        <span className="text-small text-ink-muted">Admit just one verified bot. Check the recording indicator.</span>
      </LayoutRow>}
      {ready && !invite && s.capture !== 'inviting' && <>
        <label className="flex items-start gap-2">
          <Checkbox data-testid="connect-recording-check" checked={indicator === s.version}
            onCheckedChange={checked => setIndicator(checked ? s.version : undefined)} />
          {bot ? 'I verified everyone present, private recap access, email recipients, one Fireflies bot and an active recording indicator in Zoom.' :
            'I verified everyone present and started only the agreed Zoom recording. The recording indicator is on.'}
        </label>
        <div><Button size="sm" variant="secondary" data-testid="connect-confirm-recording"
          disabled={busy || indicator !== s.version} onClick={() => void run({ kind: 'recording', rosterChecked: true })}>
          Confirm recording
        </Button></div>
      </>}
      <p className="text-small text-ink-muted">Keep room safeguards on. If recording fails, continue unrecorded. Get fresh consent in a new session for a different recorder.</p>
    </>}
    {confirmed && <p className="text-small text-ink-muted">{s.scope === 'audio' ? 'Check both voices in playback.' :
      'Present one view. Check speech, camera framing, screen detail and drawings in playback.'} Save important marks in a private review copy.</p>}
    <LayoutRow>
      {agreed && <Button size="sm" variant="link" tone="destructive" inset="flush" data-testid="connect-withdraw"
        disabled={busy} onClick={() => void run({ kind: 'withdraw' })}>Withdraw consent</Button>}
      <Button size="sm" variant="link" inset="flush" disabled={busy} data-testid="connect-unexpected"
        onClick={() => void run({ kind: 'unexpected_guest' })}>Unexpected attendee</Button>
      {owner && (confirmed || (check && ready) || s.capture === 'present') && <Button size="sm" variant="outline" disabled={busy} data-testid="connect-stopped"
        onClick={() => void run({ kind: 'stopped' })}>All recorders are off</Button>}
    </LayoutRow>
  </LayoutStack>;
}
