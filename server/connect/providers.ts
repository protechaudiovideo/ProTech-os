import type { Db } from '../db';
import { env } from '../env';
import { simulatedProviders } from './access';
import { sha256 } from '../lib/crypto';
import { parseZoomLink, type Room } from './zoom-link';
import { closeZoom, createZoom, reconcileZoom, verifyZoom } from './zoom';
import { checkRecorder, inviteRecorder, pauseRecorder } from './recorder';
import { ConnectProviderError } from './zoom-fireflies';

export { parseZoomLink, type Room, ConnectProviderError };

export interface ConnectProviders {
  create(ownerEmail: string, sessionId: string): Promise<Room>;
  reconcile(ownerEmail: string, sessionId: string): Promise<Room | null>;
  verify(ownerEmail: string, joinUrl: string, occurrenceId?: string | null, participantEmails?: string[]): Promise<Room>;
  cancel(ownerEmail: string, roomId: string): Promise<void>;
  end(ownerEmail: string, roomId: string): Promise<void>;
  invite(ownerEmail: string, joinUrl: string, beforeSend?: () => Promise<void>): Promise<'requested' | 'present'>;
  check(ownerEmail: string, joinUrl: string): Promise<'absent' | 'present'>;
  pause?(ownerEmail: string, joinUrl: string): Promise<'requested' | 'absent'>;
}

let stub: ConnectProviders | null = null;
export function setConnectProviders(testDouble: ConnectProviders | null) {
  if (env().NODE_ENV !== 'test') throw new Error('Connect fixtures are unavailable.');
  stub = testDouble;
}

export function connectProviders(db: Db): ConnectProviders {
  if (env().NODE_ENV === 'test' && stub) return stub;
  if (env().CONNECT_TEST_PROVIDERS === '1') {
    if (!simulatedProviders()) {
      throw new ConnectProviderError('Connect fixtures require an isolated test environment.');
    }
    return fixture;
  }
  return {
    create: (owner, sessionId) => createZoom(db, owner, sessionId),
    reconcile: (owner, sessionId) => reconcileZoom(db, owner, sessionId),
    verify: (owner, link, occurrenceId, participants) => verifyZoom(db, owner, link, occurrenceId, participants),
    cancel: (owner, roomId) => closeZoom(db, owner, roomId, 'cancel'),
    end: (owner, roomId) => closeZoom(db, owner, roomId, 'end'),
    invite: (owner, link, beforeSend) => inviteRecorder(db, owner, link, beforeSend),
    check: (owner, link) => checkRecorder(db, owner, link),
    pause: (owner, link) => pauseRecorder(db, owner, link),
  };
}

// Browser tests intercept navigation, never launch Zoom. A fixture request does
// not manufacture bot admission, consent, a recording or a completed recap.
const fixture: ConnectProviders = {
  async create(owner, sessionId) {
    const roomId = String(80_000_000_000 + parseInt(sha256(owner + sessionId).slice(0, 12), 16) % 10_000_000_000);
    return { roomId, joinUrl: 'https://us02web.zoom.us/j/' + roomId + '?pwd=fixture', occurrenceId: null };
  },
  async reconcile() { return null; },
  async verify(_owner, link, occurrenceId = null) {
    const parsed = parseZoomLink(link);
    if (!parsed || !link.endsWith('?pwd=fixture') || (occurrenceId !== null && !/^fixture-event-\d+$/.test(occurrenceId))) {
      throw new ConnectProviderError('Use an eligible test invitation.');
    }
    return { ...parsed, occurrenceId };
  },
  async cancel() {},
  async end() {},
  async invite(_owner, _link, beforeSend) { await beforeSend?.(); return 'requested'; },
  async check() { return 'absent'; },
  async pause() { return 'absent'; },
};
