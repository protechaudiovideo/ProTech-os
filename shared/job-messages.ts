import { z } from 'zod';

// A message can explain the private form. It must never collect secrets or contain its token.
export function unsafeJobMessage(value: string) {
  const text = value.normalize('NFKC').replace(/[\u200b-\u200f\ufeff]/gu, '');
  return /pass[\s_-]*(?:words?|phrases?|codes?|keys?)|\b(?:pwd|pin|otp|2fa|credentials?|log[ -]?ins?|api[ -]?key|secret|tokens?|verification code|access code|gate code|door code|alarm code|security code|network key)\b|(?:wi[ -]?fi|wireless|account)\s+(?:security\s+)?(?:key|code|details)|\/(?:job-access|portal|sign|pay|i)[/#?]|(?:\d[ -]?){13,19}/iu.test(text);
}

export const DRAFT_TYPES = [
  { key: 'introduction', label: 'Project introduction', subject: 'Your project team', body: 'I’m helping coordinate {job_name}. Our next step is to confirm the plan and timing with you. Who should we include in scheduling updates?' },
  { key: 'scheduling', label: 'Scheduling', subject: 'A visit for {job_name}', body: 'We are planning a visit for {install_date}. Can you confirm the timing and who can give us access?' },
  { key: 'construction', label: 'Construction readiness', subject: 'Getting the site ready', body: 'Which rooms will be accessible for this visit? Please confirm the expected insulation and wall-close dates for each area and let us know which other trades will be there.' },
  { key: 'reminder', label: 'Visit reminder', subject: 'A reminder about our visit', body: 'Is {install_date} still a good time for our visit? Please let us know if site access or timing has changed.' },
  { key: 'progress', label: 'Progress update', subject: 'Update on {job_name}', body: 'Here is the latest on {job_name}.\n\nWe finished [add confirmed work]. Next, we’ll [add next step and timing].' },
  { key: 'decision', label: 'Outstanding decision', subject: 'A question about {job_name}', body: 'We need your input on [add the decision] before we can [add the next step]. Could you let us know by [add the date]?' },
] as const;
export const draftKindSchema = z.enum(['introduction', 'scheduling', 'construction', 'reminder', 'progress', 'decision']);
export const isManualDraft = (kind: string) => DRAFT_TYPES.some(entry => entry.key === kind);
export const jobDraftSchema = z.object({
  requestId: z.string().uuid(),
  kind: draftKindSchema,
  contactId: z.string().uuid().nullable(),
  contextVersion: z.string().length(64),
  dueAt: z.iso.datetime(),
  subject: z.string().trim().min(1).max(200),
  body: z.string().trim().min(1).max(3000),
}).strict();
export type JobDraft = z.infer<typeof jobDraftSchema>;
export const commReviewSchema = z.object({ version: z.string().length(64), resendOf: z.uuid().optional() }).strict();
