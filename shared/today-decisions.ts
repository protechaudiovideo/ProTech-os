import { z } from 'zod';

export const actions = ['reviewed', 'booked', 'missed', 'contacted', 'replied', 'stop'] as const;
export type Action = (typeof actions)[number];
export const conversationInput = z.strictObject({
  quoteId: z.string().min(1).max(200),
  revision: z.string().regex(/^\d+$/),
  version: z.number().int().nonnegative(),
  action: z.enum(actions),
  date: z.iso.date().optional(),
});
export type ConversationInput = z.infer<typeof conversationInput>;

export interface Conversation {
  quoteId: string;
  revision: string;
  version: number;
  client: string;
  project: string;
  number: string;
  action: Action | null;
  nextOn: string | null;
  silentSince: string | null;
  newActivity: boolean;
  expired: boolean;
  href: string;
}

export function dayAfter(day: string, count: number) {
  const d = new Date(day + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + count);
  return d.toISOString().slice(0, 10);
}

export function conversationPrompt(row: Conversation, today: string) {
  if (row.action === 'replied' || row.action === 'stop') return null;
  if (row.nextOn && row.nextOn > today) return null;
  if (row.newActivity) return { label: 'Check recent contact', reason: 'New contact activity. Confirm what happened before following up.' };
  if (row.expired) return { label: 'Review expired offer', reason: 'Check pricing and scope before reaching out.' };
  if (!row.action) return { label: 'Plan the next call', reason: 'Presented. Confirm the review and the next conversation.' };
  if (row.action === 'booked') return { label: 'Call as scheduled', reason: 'Check the appointment before calling.' };
  if (row.silentSince && today >= dayAfter(row.silentSince, 7)) return {
    label: 'Decide whether to close',
    reason: 'At least a week since the missed conversation.',
    draft: 'Would you like to keep the project open, or should I close it out for now? I’m happy to pick it back up when the timing works for you.',
  };
  if (row.silentSince) return {
    label: 'Review follow-up',
    reason: 'No reply recorded since the missed conversation.',
    draft: 'Sorry we missed each other. What questions came up as you looked through the proposal? I’m happy to talk them through whenever it’s convenient.',
  };
  return { label: 'Follow up after review', reason: 'Check for a reply or a new appointment first.' };
}

export function nextConversation(action: Action, today: string, bookedOn?: string, previousSilence?: string | null) {
  const silentSince = action === 'missed' ? today : action === 'contacted' ? previousSilence || today : null;
  const nextOn = action === 'booked' ? bookedOn : action === 'reviewed' || action === 'missed' || action === 'contacted'
    ? dayAfter(today, 2) : null;
  // Do not postpone the one-week decision when the preceding outreach fell on day six.
  const reviewOn = silentSince && dayAfter(silentSince, 7);
  return { silentSince, nextOn: reviewOn && nextOn && reviewOn < nextOn ? reviewOn : nextOn };
}

export const qualityTopics = {
  rack: 'Rack build', labels: 'Cable labels', mounting: 'TV mounting', concealment: 'Concealed wiring',
  routing: 'Cable management', network: 'Network setup', speakers: 'Speaker installation', cleanup: 'Site cleanup',
} as const;
export type QualityTopic = keyof typeof qualityTopics;
const exampleText = z.string().trim().min(3).max(1200);
export const standardInput = z.strictObject({
  topic: z.enum(qualityTopicsAsKeys()), version: z.number().int().nonnegative(),
  example: exampleText, checkFor: exampleText, rework: exampleText,
});
function qualityTopicsAsKeys() {
  return Object.keys(qualityTopics) as [QualityTopic, ...QualityTopic[]];
}
export type StandardInput = z.infer<typeof standardInput>;
export type StandardExample = StandardInput & { recordedOn: string };
