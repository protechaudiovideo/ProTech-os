// Mission Control's API contract: one place for the request checks and the response shapes, used by the server
// and the pages (audit A-MC-10: the app validated with hand-written Zod and also generated Zod/clients from its
// OpenAPI spec, which could drift).
// Unknown fields, blank strings and oversized values reject the whole push.
import { z } from 'zod';

const nonempty = (max: number) => z.string().min(1).max(max).refine((s) => s.trim().length > 0, 'Must not be blank');

export const questionInput = z.object({
  question_id: nonempty(300).optional(),
  name: nonempty(200),
  q: nonempty(5000),
  opts: z.array(nonempty(300)).min(1).max(12),
}).strict();

/** The original source timestamp, including its offset. Never use the time a delivery was retried. */
const issuedAt = z.iso.datetime({ offset: true }).optional();

/** POST /api/missioncontrol/questions (MC-012, MC-014).
 * Merge by stable question_id (legacy fallback: slug of client + name).
 * Omissions, including an empty push, never close anything. Unversioned pushes can add
 * questions and repeat them unchanged. Edits need an issued_at newer than the stored
 * version. A conflict rejects the entire batch (409). Counts refer to this push only.
 * Use /questions/answered for an explicit chat resolution. */
export const questionPushBody = z.object({
  issued_at: issuedAt,
  open: z.array(z.object({ client: nonempty(200), qs: z.array(questionInput).max(100) }).strict()).max(50),
  older: z.array(questionInput.extend({ client: nonempty(200) }).strict()).max(500),
}).strict();

/** POST /api/missioncontrol/questions/answered (MC-017). Choose one ID form.
 * A versioned question requires the original answer issued_at at or after its latest revision. */
export const answeredChatBody = z.union([
  z.object({ question_id: nonempty(300), issued_at: issuedAt }).strict(),
  z.object({ question_ids: z.array(nonempty(300)).min(1).max(200), issued_at: issuedAt }).strict(),
]);

/** POST /api/missioncontrol/tasks (MC-019). Merge by ID. To change or complete
 * an existing task, read its expectedVersion with missioncontrol_list_tasks. */
const taskVersion = z.string().regex(/^[a-f0-9]{64}$/);
export const tasksPushBody = z.object({
  completed: z.array(z.object({ id: nonempty(300), expectedVersion: taskVersion }).strict()).max(500).optional(),
  tasks: z.array(z.object({
    id: nonempty(300),
    expectedVersion: taskVersion.optional(),
    title: nonempty(1000),
    client: nonempty(200).nullable().optional(),
    priority: z.number().int().min(1).max(99),
    due: z.union([z.iso.date(), z.iso.datetime({ offset: true })]).nullable().optional(),
    note: nonempty(5000).nullable().optional(),
  }).strict()).max(500),
}).strict().refine(body => {
  const rows = [...body.tasks, ...(body.completed ?? [])];
  return new Set(rows.map(row => row.id)).size === rows.length;
}, 'Duplicate or conflicting task ids');

/** POST /api/missioncontrol/answer (MC-022 – MC-025). */
export const questionVersionInput = z.string().regex(/^[a-f0-9]{64}$/).optional();
export const sendAnswerBody = z.object({
  question_id: z.string(), answer: z.string(), questionVersion: questionVersionInput,
}).strict();

export type QuestionPush = z.infer<typeof questionPushBody>;
export type TasksPush = z.infer<typeof tasksPushBody>;

export interface LastAttempt {
  status: 'sent' | 'failed' | 'pending' | 'held';
  /** Only an administrator's own session can receive historical attempt text. */
  answer?: string;
}

export interface Question {
  question_id: string;
  /** Echo this opaque value when answering the displayed question. */
  questionVersion?: string;
  client: string;
  name: string;
  q: string;
  opts: string[];
  last_attempt: LastAttempt | null;
}

export interface QuestionGroup {
  client: string;
  qs: Question[];
}

export interface QuestionList {
  open: QuestionGroup[];
  older: Question[];
  last_push_at: string | null;
  /** ProTech OS: whether answers go out to Grok now, and how many are waiting because sending is off. */
  delivery: { outbound: boolean; held: number };
}

export interface Task {
  id: string;
  title: string;
  client: string | null;
  priority: number;
  due: string | null;
  note: string | null;
  sort_order: number;
  created_at: string | null;
}

export interface TaskList {
  tasks: Task[];
  last_tasks_push_at: string | null;
}

// "acknowledged" means HTTP 2xx only. It says nothing about downstream work.
export type QuestionDelivery = 'held' | 'acknowledged' | 'uncertain' | 'not_sent';

export interface AnswerResult {
  delivery?: QuestionDelivery;
  ok: boolean;
  /** A-MC-05: the question was already answered (for example in the Grok chat); nothing was sent. */
  already_answered?: boolean;
  /** Legacy marker for a locally saved answer while delivery is paused. */
  held?: boolean;
}

export interface SyncResult {
  ok: boolean;
  requested_at?: string;
  held?: boolean;
  error?: string;
  retry_after_seconds?: number;
}

export interface DeviceLinkRow {
  id: string;
  name: string;
  status: 'waiting' | 'active' | 'revoked' | 'expired';
  createdAt: string;
  createdBy: string | null;
  redeemedAt: string | null;
  lastUsedAt: string | null;
  linkExpiresAt: string;
  sessionExpiresAt: string | null;
  revokedAt: string | null;
  userAgent: string | null;
}

/** The fixed answer the "I have a question" button sends (MC-023). */
export const ASK_MORE = 'I have a question, explain more';

/** Path of the page a screen opens to become a Mission Control device; the token follows in the URL fragment. */
export const DEVICE_LINK_PATH = '/mission-control/device';
