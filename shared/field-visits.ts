import { z } from 'zod';

export const phases = [
  'initial',
  'prewire',
  'pre_drywall',
  'trim',
  'install',
  'programming',
  'commissioning',
  'service',
] as const;
export type VisitPhase = (typeof phases)[number];
export const phaseName: Record<VisitPhase, string> = {
  initial: 'Initial walkthrough',
  prewire: 'Prewire',
  pre_drywall: 'Pre-drywall walkthrough',
  trim: 'Trim',
  install: 'Equipment installation',
  programming: 'Programming',
  commissioning: 'Feature testing',
  service: 'Service',
};

export const fieldPrivate =
  /[$£€]|\b(?:usd|cents?|dollars?|margin|wages?|payroll|unit cost|supplier cost|password|passcode|credential|secret|api[ _-]?key|access token|bearer)\b|(?:https?:\/\/|www\.)/i;
const plain = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .refine((v) => !fieldPrivate.test(v), 'Keep prices, private links and credentials out of crew notes.');
const required = (max: number) => plain(max).refine((v) => v.length >= 3, 'Add a short description.');
const id = z.string().uuid();
const itemId = z.string().trim().min(1).max(255);
const labels = z.array(required(500)).max(100);
export const visitPlanInput = {
  requestId: id.describe('A fresh UUID per change. Reuse it only when retrying that same request.'),
  visitId: id.optional(),
  expectedVersion: id.optional(),
  roomKey: z.string().min(1).max(500),
  fingerprint: z.string().min(1).max(200),
  phase: z.enum(phases),
  visitDate: z.iso.date(),
  crewUserIds: z.array(id).max(30),
  goal: required(1000),
  leaveWhen: required(1000),
  skills: plain(400).default(''),
  trade: plain(500).default(''),
  contact: plain(250).default(''),
  materials: z.array(z.strictObject({ itemId, quantity: z.number().int().positive().max(1_000_000) })).max(500),
  noMaterialsReason: plain(300).default(''),
  points: labels.default([]).describe('One location per wire drop, route or concealed area.'),
  extraTests: labels.default([]),
  network: z.boolean().default(false),
  openWalls: z.boolean().default(false),
  commission: z.boolean().default(false),
  priorVisitId: id.optional().describe('Required for a separate pre-drywall visit. Use its original prewire visit.'),
};
export const visitPlanSchema = z.strictObject(visitPlanInput);
export type VisitPlanInput = z.infer<typeof visitPlanSchema>;
export type VisitPlan = Omit<
  VisitPlanInput,
  'requestId' | 'visitId' | 'expectedVersion' | 'roomKey' | 'fingerprint' | 'phase' | 'visitDate' | 'crewUserIds'
>;
export const editVisitInput = { requestId: id, visitId: id, expectedVersion: id };
export const cancelVisitSchema = z.strictObject({ ...editVisitInput, reason: required(500) });
export type CancelVisit = z.infer<typeof cancelVisitSchema>;
export const issueInput = {
  ...editVisitInput,
  checkId: z.string().min(1).max(100),
  note: required(1500),
  photos: z.array(id).max(20).default([]),
  ownerId: id,
  dueDate: z.iso.date(),
  outcome: z.enum(['failed', 'pending']),
};
export const evidenceSchema = z.strictObject({
  ...issueInput,
  outcome: z.enum(['passed', 'failed', 'pending']),
  ownerId: id.optional(),
  dueDate: z.iso.date().optional(),
  signer: required(150).optional(),
});
export type EvidenceInput = z.infer<typeof evidenceSchema>;
export type FieldPerson = { id: string; name: string };
export type FieldRoom = {
  key: string;
  room: string;
  fingerprint: string;
  accepted: boolean;
  blockers: string[];
  pmUserId: string | null;
  items: { id: string; name: string; quantity: number }[];
  instructions: string[];
  drawings: { name: string; href: string }[];
  promises: string[];
  tests: string[];
};
export type MaterialProof = {
  id: string;
  name: string;
  needed: number;
  reserved: number;
  received: number;
  usable: number;
  staged: number;
  loaded: number;
  installed: number;
  damaged: number;
  pendingTest: number;
  benchPassed: number;
  status: string | null;
  eta: string | null;
  courier: { receiver: string; fallback: string; eta: string } | null;
  hold: string | null;
  onSite: boolean;
};
export type VisitEvidence = {
  id: string;
  checkId: string;
  label: string;
  outcome: 'passed' | 'failed' | 'pending' | 'planned' | 'cancelled';
  note: string;
  author: string;
  at: string;
  photos: string[];
  dueDate: string | null;
  owner: FieldPerson | null;
  current: boolean;
  revision: string;
  via: string;
  signer: string | null;
};
export type FieldCheck = {
  id: string;
  label: string;
  kind: 'pm' | 'crew' | 'manager' | 'ack';
  group: 'prepare' | 'field' | 'quality';
  needs: 'photo' | 'video' | 'placement' | null;
  proof: VisitEvidence | null;
  passed: boolean;
  canRecord: boolean;
  blockers: string[];
};
export type VisitView = {
  id: string;
  version: string;
  roomKey: string;
  room: string;
  phase: VisitPhase;
  visitDate: string;
  revision: string;
  fingerprint: string;
  plan: VisitPlan;
  crew: FieldPerson[];
  manager: FieldPerson | null;
  cancelled: boolean;
  changed: boolean;
  blockers: string[];
  materials: MaterialProof[];
  checks: FieldCheck[];
  history: VisitEvidence[];
  dispatched: boolean;
  canDispatch: boolean;
  done: boolean;
  approved: boolean;
  canReport: boolean;
  instructions: string[];
  promises: string[];
  drawings: FieldRoom['drawings'];
  next: { action: string; owner: FieldPerson | null; dueDate: string } | null;
};
export type FieldBoard = {
  jobId: string;
  jobName: string;
  customerId: string | null;
  address: string | null;
  today: string;
  canPlan: boolean;
  canSeePhotos: boolean;
  rooms: FieldRoom[];
  people: FieldPerson[];
  visits: VisitView[];
};
