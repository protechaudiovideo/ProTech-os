import { and, eq } from 'drizzle-orm';
import { connectAudits, connectMembers, type ConnectSession } from '@shared/schema';
import { loadPrincipal } from '../access/permissions';
import { normEmail } from '../crm/matching';
import type { Db } from '../db';
import type { FirefliesTranscript } from '../integrations/fireflies';
import { eligible, findSite, sameSite } from './access';
import { parseZoomLink } from './zoom-link';

type Transcript = FirefliesTranscript;
export const sourceOwner = (t: Transcript) => normEmail(t.user?.email);
export const occurrence = (value?: string | null) => value?.trim().replace(/@google\.com$/i, '') || null;

export function references(t: Transcript) {
  const room = t.meeting_link ? parseZoomLink(t.meeting_link)?.roomId : null;
  // Unsupported participant parameters or a start URL may signal sensitive
  // material. A number found this way can only block publication.
  const hint = t.meeting_link?.match(/\/(?:j|s|w)\/(\d{9,11})(?:[/?#]|$)/i)?.[1];
  return { room, hint, instance: occurrence(t.cal_id), series: occurrence(t.calendar_id) };
}

export function attendees(t: Transcript) {
  const ids = new Set<string>();
  let unknown = false;
  for (const attendee of t.meeting_attendees ?? []) {
    const email = normEmail(attendee.email);
    if (email) ids.add(email);
    else unknown = true;
  }
  for (const value of t.participants ?? []) {
    for (const token of value.split(/[,;]/)) {
      const email = normEmail(token);
      if (email) ids.add(email);
    }
  }
  return { ids, unknown };
}

// Dashboard only. Never return an invite, an externally shared guest URL, a
// URL with a secret, a different transcript or a temporary download address.
export function playbackUrl(t: Transcript) {
  if (!t.transcript_url || !/^[\w-]{1,200}$/.test(t.id)) return null;
  try {
    const u = new URL(t.transcript_url);
    if (u.origin !== 'https://app.fireflies.ai' || u.username || u.password || u.hash || u.search) return null;
    const id = /^\/view\/(?:[^/]+::)?([\w-]+)\/?$/.exec(u.pathname)?.[1];
    return id === t.id ? 'https://app.fireflies.ai/view/' + t.id : null;
  } catch { return null; }
}

export function privateViewer(t: Transcript, email: string) {
  const viewer = normEmail(email);
  if (!viewer) return false;
  if (sourceOwner(t) === viewer) return true;
  if (!t.participants?.some(id => normEmail(id) === viewer)) return false;
  return t.privacy === 'participants' ||
    (t.privacy === 'participatingteammates' && !!t.workspace_users?.some(id => normEmail(id) === viewer));
}

export function expired(s: ConnectSession) {
  return !s.retentionDays || !s.recordingAt ||
    s.recordingAt.getTime() + s.retentionDays * 86_400_000 <= Date.now();
}

export async function siteCurrent(db: Db, s: ConnectSession) {
  return sameSite(s, await findSite(db, s.jobId));
}

export function sourceConflict(t: Transcript, s: ConnectSession, allowMissing = false) {
  const { room, instance } = references(t);
  if (sourceOwner(t) !== s.ownerEmail || normEmail(t.organizer_email) !== s.ownerEmail) {
    return 'Check the recording owner and organizer in Fireflies.';
  }
  if (!s.roomId || (t.meeting_link && room !== s.roomId)) return 'Check the Zoom room.';
  const expected = occurrence(s.occurrenceId);
  if (expected && instance && instance !== expected) return 'Check the calendar occurrence.';
  // A calendar_id names a series. Only cal_id can prove an occurrence.
  if (room === s.roomId || (expected && instance === expected)) return null;
  if (allowMissing && s.recordingAt) {
    const started = typeof t.date === 'number' ? t.date : Date.parse(String(t.date));
    if (started >= s.recordingAt.getTime() - 300_000 && started <= s.recordingAt.getTime() + 300_000) return null;
  }
  return 'Verify the room or exact calendar occurrence.';
}

// Reuse this check on delivery, manual repair and every source read. A provider
// account having a transcript is not proof that the rest of the session may see it.
export async function scopeConflict(db: Db, t: Transcript, s: ConnectSession) {
  if (s.method !== 'fireflies' || s.scope === 'off' || !s.recordingAt ||
      !['recording','stopped'].includes(s.capture) || s.call === 'cancelled') {
    return 'The host has not confirmed an agreed Fireflies recording.';
  }
  if (expired(s)) return 'The recording retention period has expired.';
  // A retired room can outlive this call at Zoom. Do not associate a later
  // meeting in the same room. Use the source date, never the delivery time.
  const date = typeof t.date === 'number' ? t.date : Date.parse(String(t.date));
  const until = s.endedAt ?? s.stoppedAt ?? new Date();
  if (!Number.isFinite(date) || date < s.createdAt.getTime() - 300_000 || date > until.getTime() + 300_000) {
    return 'Check when the recording took place.';
  }
  if (!['owner','participants','participatingteammates'].includes(t.privacy ?? '') ||
      !Array.isArray(t.shared_with) || t.shared_with.length) {
    return 'Check the recording privacy and external shares in Fireflies.';
  }
  if (!(await siteCurrent(db, s))) return 'Check the current job and property.';
  const [additional] = await db.select({id:connectAudits.id}).from(connectAudits)
    .where(and(eq(connectAudits.sessionId, s.id), eq(connectAudits.action, 'recorder.additional'))).limit(1);
  if (additional) return 'More than one recorder was detected.';
  const members = await db.select().from(connectMembers).where(eq(connectMembers.sessionId, s.id));
  const { ids, unknown } = attendees(t);
  if (unknown || members.length < 2 || !members.some(m => m.userId === s.ownerId && m.email === s.ownerEmail)) {
    return 'Verify the attendee list.';
  }
  const names = new Set<string>();
  // On an existing calendar invitation the confirmed bot may appear as
  // a guest. Its display name alone never authenticates it.
  const fred = 'fred@fireflies.ai';
  if (s.botAt && ids.has(fred)) {
    if ((t.meeting_attendees ?? []).filter(a => normEmail(a.email) === fred).length > 1) {
      return 'Check for more than one recorder.';
    }
    ids.delete(fred);
    names.add(fred);
  }
  for (const m of members) {
    if (m.revokedAt || !m.consentAt || m.consentAt > s.recordingAt || m.consent !== s.scope) return 'Check access and recording consent.';
    const p = await loadPrincipal(db, m.userId);
    if (!eligible(p) || normEmail(p.email) !== m.email) {
      return 'Check the participants’ current job access.';
    }
    if (m.userId !== s.ownerId && !ids.has(m.email)) return 'Check for a missing participant.';
    names.add(p.name.toLowerCase().trim());
    names.add(m.email);
    ids.delete(m.email);
  }
  for (const attendee of t.meeting_attendees ?? []) {
    if (attendee.name) names.add(attendee.name.trim().toLowerCase());
    if (attendee.displayName) names.add(attendee.displayName.trim().toLowerCase());
  }
  if (ids.size || t.meeting_attendance?.some(a => !a.name || !names.has(a.name.trim().toLowerCase()))) {
    return 'Check for unexpected participants.';
  }
  return null;
}
