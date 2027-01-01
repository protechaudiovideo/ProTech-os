import { z } from 'zod';
import type { Db } from '../db';
import { credential } from '../integrations/credentials';
import { FIREFLIES_API } from '../integrations/fireflies';
import { integrationActive } from '../integrations/settings';
import { ConnectProviderError, requestProvider, requireProvider } from './zoom-fireflies';
import { parseZoomLink } from './zoom-link';
import { verifyZoom } from './zoom';

// https://docs.fireflies.ai/graphql-api/query/active-meetings
// https://docs.fireflies.ai/graphql-api/mutation/add-to-live
// https://docs.fireflies.ai/graphql-api/mutation/update-meeting-state
const activeQuery = `query ConnectRecorder {
  user { email }
  active_meetings { id meeting_link organizer_email state }
}`;
const inviteQuery = `mutation ConnectInvite($link: String!) {
  addToLiveMeeting(meeting_link: $link, title: "ProTech Connect") { success }
}`;
const pauseQuery = `mutation ConnectPause($input: UpdateMeetingStateInput!) {
  updateMeetingState(input: $input) { success action }
}`;
const activeResponse = z.object({
  errors: z.array(z.unknown()).max(0).optional(),
  data: z.object({
    user: z.object({ email: z.string().email() }),
    active_meetings: z.array(z.object({
      id: z.string().regex(/^[\w-]{1,200}$/),
      meeting_link: z.string().min(1),
      organizer_email: z.string().nullish(),
      state: z.enum(['active', 'paused']),
    })),
  }),
});
const sent = z.object({
  errors: z.array(z.unknown()).max(0).optional(),
  data: z.object({ addToLiveMeeting: z.object({ success: z.literal(true) }) }),
});
const paused = z.object({
  errors: z.array(z.unknown()).max(0).optional(),
  data: z.object({ updateMeetingState: z.object({ success: z.literal(true), action: z.literal('pause_recording') }) }),
});

async function inspect(db: Db, ownerEmail: string, joinUrl: string, write: boolean) {
  requireProvider(write);
  const room = parseZoomLink(joinUrl);
  if (!room) throw new ConnectProviderError('Check the original Zoom participant link.');
  const owner = ownerEmail.trim().toLowerCase();
  const key = await integrationActive(db, 'fireflies') && await credential(db, 'FIREFLIES_API_KEY');
  if (!key) throw new ConnectProviderError('Fireflies is disconnected. Verify the integration before recording.');
  const send = (operation: 'active' | 'invite' | 'pause', query: string, variables: object = {}, beforeSend?: () => Promise<void>) =>
    requestProvider(db, owner, operation, FIREFLIES_API, {
      method: 'POST', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, variables }),
    }, 200, operation !== 'active', beforeSend);

  const answer = activeResponse.safeParse(await send('active', activeQuery));
  if (!answer.success || answer.data.data.user.email.toLowerCase() !== owner) {
    throw new ConnectProviderError('Verify the Fireflies account owner and active meetings.');
  }
  // Both paused and active calls count. An ambiguous state is unsafe to resend.
  let match;
  for (const m of answer.data.data.active_meetings) {
    const link = parseZoomLink(m.meeting_link);
    if (!link && /zoom\./i.test(m.meeting_link)) {
      throw new ConnectProviderError('Check Fireflies in Zoom. An active room could not be verified.');
    }
    if (link?.roomId !== room.roomId) continue;
    if (match || m.organizer_email?.toLowerCase() !== owner) {
      throw new ConnectProviderError('Verify a single Fireflies participant and the organizer in Zoom.');
    }
    match = m;
  }
  return { match, send };
}

export async function checkRecorder(db: Db, owner: string, joinUrl: string) {
  return (await inspect(db, owner, joinUrl, false)).match ? 'present' as const : 'absent' as const;
}

export async function inviteRecorder(db: Db, owner: string, joinUrl: string, beforeSend?: () => Promise<void>) {
  requireProvider(true);
  await verifyZoom(db, owner, joinUrl, null, [], true);
  const { match, send } = await inspect(db, owner, joinUrl, true);
  if (match) return 'present' as const;
  const accepted = sent.safeParse(await send('invite', inviteQuery, { link: joinUrl }, beforeSend));
  if (!accepted.success) throw new ConnectProviderError('Check Zoom before requesting Fireflies again.', true);
  return 'requested' as const;
}

// A pause response cannot confirm removal, revocation or the state of other
// recorders. The host must still remove the bot and check the Zoom indicator.
export async function pauseRecorder(db: Db, owner: string, joinUrl: string) {
  const { match, send } = await inspect(db, owner, joinUrl, true);
  if (!match) return 'absent' as const;
  if (match.state !== 'paused') {
    const input = { meeting_id: match.id, action: 'pause_recording' };
    if (!paused.safeParse(await send('pause', pauseQuery, { input })).success) {
      throw new ConnectProviderError('Stop capture and remove Fireflies in Zoom now.', true);
    }
  }
  return 'requested' as const;
}
