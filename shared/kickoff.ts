import { z } from 'zod';

// Technical material only. No proposal totals, private recordings, credentials,
// customer-facing links, vendor pricing or automatic release decisions.
const text = z.string().trim().min(3).max(1500);
const roomKey = z.string().regex(/^[a-f0-9]{32}$/);
const ipAssignments = z.array(z.strictObject({
  device: z.string().trim().min(1).max(100).regex(/^[^=\r\n]+$/),
  address: z.ipv4().refine(a => /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(a),
    'Use the confirmed private IPv4 address.'),
})).max(100);
const assigned = { ownerId: z.string().uuid(), dueDate: z.iso.date() };
export const kickoffReturnFields = {
  issue: text, ...assigned, roomKey: roomKey.nullable(),
  waitingOn: z.string().trim().min(1).max(100).regex(/^[^\r\n]+$/).optional()
    .describe('Optional person or role whose reply is needed. No phone number or email address.'),
};
export const kickoffOperation = {
  operationId: z.string().uuid(), version: z.string().regex(/^[a-f0-9]{64}$/),
};
export const kickoffAction = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('assign'), pmUserId: z.string().uuid() }),
  z.strictObject({ action: z.literal('site'), propertyId: z.string().uuid(), evidence: text }),
  z.strictObject({ action: z.literal('return'), ...kickoffReturnFields }),
  z.strictObject({ action: z.literal('reply'), issueId: z.string().uuid(), summary: text }),
  z.strictObject({ action: z.literal('resolve'), issueId: z.string().uuid(), evidence: text }),
  z.strictObject({ action: z.literal('instruction'), roomKey, instruction: text, test: text, ipAssignments: ipAssignments.optional() }),
  z.strictObject({
    action: z.literal('review'), rooms: z.array(roomKey), checkedPlans: z.literal(true),
    noRackReason: text.optional(),
  }),
  z.strictObject({ action: z.literal('meeting'), heldOn: z.iso.date(), attendeeId: z.string().uuid(), summary: text }),
  z.strictObject({ action: z.literal('accept'), reviewId: z.string().uuid() }),
]);
export const kickoffInput = z.strictObject({ ...kickoffOperation, change: kickoffAction });
export const kickoffAnswer = z.strictObject({ ...kickoffOperation, issueId: z.string().uuid(), evidence: text });
export type KickoffAnswer = z.infer<typeof kickoffAnswer>;
interface ReplyContext {
  waitingOn?: string;
  replies?: { by: string; at: string; summary: string }[];
}
export interface KickoffQuestion extends ReplyContext {
  issueId: string;
  room: string | null;
  by: string;
  issue: string;
  dueDate: string;
}
export type KickoffQuestions = { version: string; questions: KickoffQuestion[] };
export type KickoffAction = z.infer<typeof kickoffAction>;
export type KickoffInput = z.infer<typeof kickoffInput>;

export interface KickoffPerson {
  id: string;
  name: string;
  pm: boolean;
}
export interface KickoffDecision extends ReplyContext {
  id: string;
  roomKey: string | null;
  issue: string;
  dueDate: string;
  ownerId: string;
  owner: string;
  by: string;
  at: string;
  answer: null | { evidence: string; by: string; at: string };
}
export interface KickoffDrawing {
  name: string;
  href: string;
  revision: number;
  fingerprint: string;
  marks: string[];
  issues: string[];
  // When a plan edit is isolated to one room, other rooms retain their evidence.
  basis?: string;
}
export interface KickoffRack {
  id: string;
  name: string;
  room: string;
  revision: number;
  locked: boolean;
  summary: string;
  warnings: string[];
  connections: string[];
  fingerprint: string;
}
export interface KickoffCheck {
  label: string;
  details: string[];
  issues: string[];
}
export interface KickoffRoom {
  key: string;
  room: string;
  fingerprint: string;
  promises: string[];
  lineIds: string[];
  itemIds: string[];
  equipment: string[];
  instructions: string[];
  tests: string[];
  drawings: KickoffDrawing[];
  materials: string[];
  changes: string[];
  // These are PM-authored working directions. They never edit the contract.
  note: { instruction: string; test: string; by: string; ipAssignments?: z.infer<typeof ipAssignments> } | null;
}
export interface KickoffSnapshot {
  projectId: string;
  quoteId: string;
  number: string;
  method: string;
  acceptedAt: string;
  approver: string;
  revision: number;
  customer: string;
  site: string;
  signedSite: string;
  needsSite: boolean;
  siteDecision: null | { by: string; evidence: string };
  privateTextOmitted: boolean;
  scope: string;
  assumptions: string;
  exclusions: string;
  shared: string[];
  changes: string[];
  drawings: KickoffDrawing[];
  racks: KickoffRack[];
  checks: KickoffCheck[];
  engineering: {
    status: string;
    staleRooms: string[];
    checkedAt: string | null;
    warnings: string[];
    findings: { room: string; title: string; nextStep: string; status: string; critical: boolean; passed: boolean }[];
    bench: { title: string; owner: string | null; status: string; pending: boolean; critical: boolean; rooms: string[] }[];
  };
  rooms: KickoffRoom[];
  blockers: string[];
  materialsId: string | null;
}
export interface KickoffStamp {
  id: string; at: string; by: string; version: string;
}
export interface KickoffPackage extends KickoffSnapshot {
  jobId: string;
  version: string;
  pmUserId: string | null;
  pmName: string | null;
  decisions: KickoffDecision[];
  review: null | (KickoffStamp & { noRackReason: string | null });
  meetingRequirement: null | { role: 'owner' | 'project_manager'; attendeeIds: string[]; issue: string | null };
  meeting: null | (KickoffStamp & { heldOn: string; attendee: string; attendeeId: string; ownerId: string | null; summary: string });
  lastAccepted: KickoffStamp | null;
  accepted: boolean;
  changedRooms: string[];
  differences: { room: string; details: string[] }[];
  history: { at: string; by: string; action: string; version: string }[];
  // Operational context is live and kept distinct from the technical approval.
  visit: {
    start: string | null; end: string | null; crew: string[];
    previous: { date: string; by: string; done: string; left: string; changes: string } | null;
  };
}
export interface KickoffView extends KickoffPackage {
  customerId: string;
  people: KickoffPerson[];
  sites: Array<{ id: string; label: string; address: string; billing: boolean }>;
  canAssign: boolean;
  canReturn: boolean;
  canRecordReply: boolean;
  isPm: boolean;
  today: string;
}
export type KickoffEvent =
  | (Extract<KickoffAction, { action: 'review' }> & { snapshot: KickoffSnapshot })
  | (Extract<KickoffAction, { action: 'meeting' }> & { attendee: string; meetingOwnerId?: string })
  | (Extract<KickoffAction, { action: 'return' }> & { owner: string })
  // A receipt continues the existing return. It cannot create an assignment or resolve one.
  | { action: 'return'; replyTo: string; summary: string }
  | (Extract<KickoffAction, { action: 'site' }> & { address: string })
  | (Extract<KickoffAction, { action: 'assign' }> & { name: string; matchedPropertyId?: string })
  | Extract<KickoffAction, { action: 'instruction' | 'resolve' | 'accept' }>;

export interface KickoffProof {
  version: string;
  accepted: boolean;
  pmUserId: string | null;
  blockers: string[];
  rooms: Array<Pick<KickoffRoom, 'room' | 'key' | 'fingerprint' | 'lineIds' | 'itemIds' | 'instructions' | 'tests' | 'promises'> & {
    pmUserId: string | null;
    accepted: boolean;
    blockers: string[];
    drawings: { name: string; href: string }[];
  }>;
}
