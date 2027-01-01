import type { ConnectCall, ConnectCapture, ConnectMethod, ConnectRecapState, ConnectScope, SessionAction, SessionCard, SessionIndex } from '@shared/connect';
import { ApiError } from '@/lib/api';

// Remove only the version. Preserve the discriminated union for consent and review.
type Change<T> = T extends SessionAction ? Omit<T, 'expectedVersion'> : never;
export type Command = Change<SessionAction>;
export type Controls = {
  index: SessionIndex;
  session: SessionCard;
  owner: boolean;
  phone: boolean;
  busy: boolean;
  run: (change: Command) => Promise<boolean>;
};
const callLabel: Record<ConnectCall, string> = {
  creating: 'Creating room', uncertain: 'Check room', failed: 'Room unavailable', ready: 'Ready to join',
  launched: 'Launch requested', joined: 'Joined', ending: 'Check call ended', ended: 'Ended',
  cancelling: 'Check cancellation', cancelled: 'Cancelled',
};
const captureLabel: Record<ConnectCapture, string> = {
  off: 'Off', pending: 'Awaiting consent', declined: 'Declined', inviting: 'Requesting Fireflies',
  requested: 'Fireflies requested', unknown: 'Check Fireflies', present: 'Fireflies present',
  recording: 'Recording confirmed', stop_required: 'Stop recording now', stopped: 'Stopped',
};
export const recapLabel: Record<ConnectRecapState, string> = {
  none: 'None', processing: 'Processing', review: 'Review required', failed: 'Unavailable', ready: 'Ready',
};
export const methodLabel: Record<ConnectMethod, string> = {
  fireflies: 'Fireflies', zoom_computer: 'Zoom computer recording', zoom_cloud: 'Zoom cloud recording',
};
export const scopeLabel: Record<ConnectScope, string> = {
  off: 'No recording', audio: 'Voices only', screen: 'Voices and shared screen', camera: 'Voices, shared screen and optional cameras',
};
export const shortDate = (date: string) => new Date(date).toLocaleString('en-US', {
  month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
});
export const issue = (error: unknown) => error instanceof ApiError ? error.message
  : 'Could not confirm the result. Check the session before trying again.';
export const pathFor = (jobId: string) => '/api/jobs/' + jobId + '/working-sessions';

export function callStatus(session: SessionCard) {
  if (!session.live && ['ready', 'launched', 'joined'].includes(session.call)) return 'Live access closed';
  if (session.call === 'joined') {
    const people = session.members.filter(m => !m.revoked);
    return people.filter(m => m.joined).length + ' of ' + people.length + ' joined';
  }
  return callLabel[session.call];
}

export function recordingStatus(session: SessionCard) {
  if (session.capture === 'pending' && session.allAgreed) return 'Consent given';
  return captureLabel[session.capture];
}

export function status(session: SessionCard) {
  if (session.capture === 'stop_required') return captureLabel.stop_required;
  if (session.recap !== 'none') return 'Recap · ' + recapLabel[session.recap];
  return callStatus(session);
}
