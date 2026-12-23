// The report day is the job's Philadelphia date. The lead answers three
// separate questions after checking the five text sections and crew notes.
import { z } from 'zod';
import { fieldPrivate } from './field-visits';

function crewText(max: number, min = 0) {
  return z.string().trim().min(min).max(max).refine(text => !fieldPrivate.test(text),
    'Keep prices, private links and credentials out of field reports.');
}

export const reportQuestions = [
  ['done', 'What did we finish?'],
  ['left', 'What is left?'],
  ['wentWell', 'What went well?'],
  ['didntGoWell', 'What gave us trouble?'],
  ['notes', 'What else should the next person know?'],
] as const;
export const reportChecks = [
  ['toOrder', 'Parts to order'],
  ['changeOrders', 'Change orders'],
  ['scopeChanges', 'Changes to scope'],
] as const;
export const taskLabels = {
  part: 'Part needed', scope: 'Change to scope', change: 'Check change order', work: 'Work left',
  trouble: 'Technical follow-up', parts_review: 'Check parts needed', scope_review: 'Check scope change',
} as const;
export type ReportIssueKind = keyof typeof taskLabels;
export type ReportCheck = typeof reportChecks[number][0];
export type ReportAnswer = 'yes' | 'none' | 'unsure';
export type ReportText = Record<typeof reportQuestions[number][0] | 'changeOrders', string>;
export type ReportDecisions = Record<ReportCheck, ReportAnswer>;
export type ReportPerson = { id: string; name: string; manager: boolean };
export type ReportNote = { id: string; authorId: string; authorName: string; text: string; createdAt: string };
export type ReportSource = {
  id: string; kind: 'photo' | 'test' | 'drawing'; label: string; href: string; visitId: string; evidenceId?: string;
};
export type ReportIssue = {
  choice?: { action:'match'|'separate'; reason:string; sources:ReportSource[] };
  id: string; jobId: string; reportId: string; jobName: string; kind: ReportIssueKind;
  description: string; quantity: number; note: string | null; ownerId: string; ownerName: string;
  dueDate: string; resolvedAt: string | null; resolutionHold: string | null; revision: number; canResolve: boolean; canAssign: boolean;
};
export type OpenReportItem = {
  id: string; version: string; createdAt: string; kind: 'part' | 'scope';
  description: string; quantity: number; canLink: boolean;
};
export const reportItemName = (v: string) => v.normalize('NFKC').toLowerCase().replace(/[^\p{Letter}\p{Number}]+/gu, ' ').trim();
export type ReportReview = {
  decisions: ReportDecisions; issueIds: string[]; noteIds: string[]; draftId?: string;
};
export type FiledReport = {
  id: string; date: string; authorId: string; authorName: string; sections: ReportText;
  toOrder: Array<{ issueId?: string; item: string; quantity: number; note?: string }>;
  scopeChanges: Array<{ issueId?: string; description: string; note?: string }>;
  submittedAt: string; updatedAt: string; review: ReportReview | null;
};
export type ReportSummary = {
  lead: ReportPerson | null; attendees: ReportPerson[]; canFile: boolean; canManage: boolean;
  filed: boolean; noteCount: number; unreviewedCount: number; revision: number;
};
export type ReportDay = ReportSummary & {
  jobId: string; jobName: string; date: string; people: ReportPerson[]; scheduled: string[];
  notes: ReportNote[]; engineering: string[]; report: FiledReport | null;
  issues: ReportIssue[]; openItems: OpenReportItem[]; draft: DictatedDraft | null; pendingKey?: string;
};
export type DictatedDraft = {
  id: string; jobId: string; date: string; sections: ReportText;
  toOrder: Array<{ item: string; quantity: number }>; scopeChanges: Array<{ description: string }>;
};
export const reportDate = z.iso.date();
const revision = z.int().min(0).max(2147483646);
const user = z.string().uuid();
export const attendanceSchema = z.strictObject({
  date: reportDate, revision, leadId: user, attendeeIds: z.array(user).min(1).max(100),
});
export const crewNoteSchema = z.strictObject({
  date: reportDate, requestId: z.string().uuid(), text: crewText(5000, 1),
});
export const issueUpdateSchema = z.strictObject({
  issueId: user, revision, resolved: z.boolean().optional(), ownerId: user.optional(), dueDate: reportDate.optional(),
});

const longText = crewText(5000).default('');
const assignment = { ownerId: user.optional(), dueDate: reportDate.optional() };
const line = {
  issueId: user.optional(), separate: z.boolean().optional(),
  reviewReason: crewText(240,3).optional(),
  sourceIds: z.array(z.string().regex(/^[0-9a-f]{64}$/)).max(8).optional(),
  match: z.strictObject({ id: user, version: z.string().length(64) }).optional(), ...assignment,
};
const work = z.strictObject(assignment).optional();
const check = z.enum(['yes', 'none', 'unsure']);
export const dailyReportSchema = z.strictObject({
  date: reportDate, revision, confirmed: z.literal(true), draftId: user.optional(),
  done: longText, left: longText, wentWell: longText, didntGoWell: longText, notes: longText, changeOrders: longText,
  decisions: z.strictObject({ toOrder: check, changeOrders: check, scopeChanges: check }),
  followUp: z.strictObject({
    work, trouble: work, change: work, parts_review: work, scope_review: work,
  }).optional(),
  toOrder: z.array(z.strictObject({
    ...line, item: crewText(300, 1), quantity: z.int().positive().max(10000).default(1),
    note: crewText(500).optional(),
  })).max(50).default([]),
  scopeChanges: z.array(z.strictObject({
    ...line, description: crewText(500, 1), note: crewText(1000).optional(),
  })).max(50).default([]),
  withdrawIssueIds: z.array(user).max(100).default([]),
});
export type DailyReportInput = z.infer<typeof dailyReportSchema>;
export const dictationSchema = z.strictObject({
  date: reportDate, jobIds: z.array(user).min(1).max(6),
  transcript: crewText(6000, 1), consent: z.literal(true),
});
export function needsFollowUp(value: string) {
  return !!value.trim() && !/^(?:none|no|nothing(?: left)?|n\/?a|all done|complete|no (?:issues|trouble))[.!\s]*$/i.test(value.trim());
}
