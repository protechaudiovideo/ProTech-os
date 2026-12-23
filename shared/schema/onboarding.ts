// Onboarding (Launchpad brought into ProTech OS, D-49; docs/plans/onboarding-polish.md, docs/features/onboarding.md).
// Its own `onboarding` schema. People are core.users (no Clerk, no invitations, no organizations); the module's access
// level is the role: view = your own training, edit = mentor sign-offs, manage = everyone (plan "Roles").
//  - settings: one row ('default'): guide link and chapters, first-day text, seed version
//  - people: a person's training profile (employee or contractor, track, start date, manager, mentor)
//  - content_items / content_versions / questions: versioned lessons, quizzes, scenarios, the practice day, the guide
//    check and practicals. Answer keys stay on the server.
//  - templates / template_versions / template_items: the paths (Junior, Experienced, Lead technician, Contractor,
//    Annual refresher)
//  - enrollments / tasks: a person's path and their snapshot of its steps (pinned to the content version assigned)
//  - quiz_attempts / quiz_responses, submissions, practical_assessments, readiness_decisions
//  - apps / app_access / app_access_events: the outside tools checklist (Google, Slack, CompanyCam, UniFi, OvrC…).
//    Apps that became ProTech OS modules are not here.
//  - documents / document_versions / acknowledgments: policies
//  - equipment_items, help_requests / help_comments, team_directory
//  - audit_events: append-only (a trigger in migration 0045 refuses UPDATE, DELETE and TRUNCATE)
import { sql } from 'drizzle-orm';
import { boolean, check, date, index, integer, jsonb, pgSchema, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { users } from './core';

export const onboarding = pgSchema('onboarding');

const id = () => uuid('id').primaryKey().default(sql`gen_random_uuid()`);
const ts = (name: string) => timestamp(name, { withTimezone: true });
const createdAt = () => ts('created_at').notNull().defaultNow();
const updatedAt = () => ts('updated_at').notNull().defaultNow();

export type OnbContentBlock =
  | { type: 'text'; md: string }
  | { type: 'callout'; tone: 'info' | 'warning' | 'safety' | 'training'; md: string }
  | { type: 'checklist'; items: { id: string; text: string }[] }
  | { type: 'video'; url: string; title: string; captionsUrl?: string | null; transcript?: string | null }
  | { type: 'link'; url: string; label: string }
  | { type: 'image'; url: string; alt: string; caption?: string }
  | { type: 'steps'; items: { title: string; md: string }[] };
export type OnbSourceRef = { label: string; url?: string; externalId?: string; revision?: string; fetchedAt?: string };
export type OnbRubricItem = { id: string; text: string; critical?: boolean };
export type OnbSimulationStep = {
  id: string;
  title: string;
  md: string;
  trainingData?: Record<string, string>;
  question?: { prompt: string; options: { id: string; text: string }[] };
  answerKey?: { correctOptionIds: string[]; explanation: string };
  freeText?: { label: string; minLength: number };
};
export type OnbSettings = {
  guide?: { url?: string | null; title?: string; version?: string; chapters?: { title: string; url: string }[] };
  firstDayInstructions?: string | null;
  toolList?: string | null;
  scheduleNote?: { text: string; asOf: string } | null;
};

export const onbSettings = onboarding.table('settings', {
  key: text('key').primaryKey(),
  data: jsonb('data').$type<OnbSettings>().notNull().default(sql`'{}'::jsonb`),
  seedVersion: integer('seed_version').notNull().default(0),
  updatedAt: updatedAt(),
});

export const onbPeople = onboarding.table('people', {
  userId: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  /** employee | contractor */
  employmentType: text('employment_type').notNull().default('employee'),
  jobRole: text('job_role').notNull().default('Technician'),
  /** junior | experienced | lead | contractor */
  learningTrack: text('learning_track').notNull().default('junior'),
  startDate: date('start_date', { mode: 'string' }),
  managerId: uuid('manager_id').references(() => users.id, { onDelete: 'set null' }),
  mentorId: uuid('mentor_id').references(() => users.id, { onDelete: 'set null' }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index('onb_people_manager_idx').on(t.managerId), index('onb_people_mentor_idx').on(t.mentorId)]);

export const onbTeam = onboarding.table('team_directory', {
  id: id(),
  /** human | ai_assistant */
  kind: text('kind').notNull(),
  name: text('name').notNull(),
  nickname: text('nickname'),
  title: text('title').notNull(),
  bio: text('bio'),
  howToReach: text('how_to_reach'),
  sortOrder: integer('sort_order').notNull().default(0),
  active: boolean('active').notNull().default(true),
  createdAt: createdAt(),
}, (t) => [uniqueIndex('onb_team_name_idx').on(t.name)]);

// ---------------------------------------------------------------- content
export const onbContentItems = onboarding.table('content_items', {
  id: id(),
  key: text('key').notNull(),
  /** lesson | quiz | scenario | simulation | practical | guide */
  kind: text('kind').notNull(),
  topic: text('topic'),
  inLibrary: boolean('in_library').notNull().default(true),
  createdAt: createdAt(),
}, (t) => [uniqueIndex('onb_content_items_key_idx').on(t.key)]);

export const onbContentVersions = onboarding.table('content_versions', {
  id: id(),
  contentItemId: uuid('content_item_id').notNull().references(() => onbContentItems.id),
  version: integer('version').notNull(),
  /** draft | published | retired */
  status: text('status').notNull().default('draft'),
  title: text('title').notNull(),
  summary: text('summary'),
  whyItMatters: text('why_it_matters'),
  estimatedMinutes: integer('estimated_minutes').notNull().default(5),
  blocks: jsonb('blocks').$type<OnbContentBlock[]>().notNull().default(sql`'[]'::jsonb`),
  passMark: integer('pass_mark').notNull().default(80),
  rubric: jsonb('rubric').$type<OnbRubricItem[]>().notNull().default(sql`'[]'::jsonb`),
  steps: jsonb('steps').$type<OnbSimulationStep[]>().notNull().default(sql`'[]'::jsonb`),
  sources: jsonb('sources').$type<OnbSourceRef[]>().notNull().default(sql`'[]'::jsonb`),
  /** Historical review flag. Only the separate owner signature below proves approval. */
  ownerApproved: boolean('owner_approved').notNull().default(false),
  ownerApprovedAt: ts('owner_approved_at'),
  ownerApprovedById: uuid('owner_approved_by_id'),
  ownerApprovedByName: text('owner_approved_by_name'),
  reviewedAt: ts('reviewed_at'),
  reviewedByName: text('reviewed_by_name'),
  changeNote: text('change_note'),
  publishedAt: ts('published_at'),
  publishedByName: text('published_by_name'),
  retiredAt: ts('retired_at'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  check('onb_owner_review_evidence', sql`
    (${t.ownerApprovedAt} IS NULL AND ${t.ownerApprovedById} IS NULL AND ${t.ownerApprovedByName} IS NULL)
    OR (${t.reviewedAt} IS NOT NULL AND ${t.ownerApprovedAt} IS NOT NULL
        AND ${t.ownerApprovedById} IS NOT NULL AND ${t.ownerApprovedByName} IS NOT NULL)
  `),
  uniqueIndex('onb_content_versions_item_version_idx').on(t.contentItemId, t.version),
  uniqueIndex('onb_content_versions_one_published_idx').on(t.contentItemId).where(sql`status = 'published'`),
]);

// Notion owns the text. Keep the current sign-off and link each decision to the immutable audit.
export const onbProcedureDecisions = onboarding.table('procedure_decisions', {
  topic: text('topic').primaryKey(),
  decisionId: uuid('decision_id').notNull().defaultRandom(),
  revision: text('revision').notNull(),
  approved: boolean('approved').notNull(),
  actorId: uuid('actor_id').notNull(),
  decidedAt: ts('decided_at').notNull().defaultNow(),
});

export const onbQuestions = onboarding.table('questions', {
  id: id(),
  contentVersionId: uuid('content_version_id').notNull().references(() => onbContentVersions.id),
  sortOrder: integer('sort_order').notNull().default(0),
  /** mcq | scenario */
  kind: text('kind').notNull().default('mcq'),
  scenario: text('scenario'),
  prompt: text('prompt').notNull(),
  options: jsonb('options').$type<{ id: string; text: string }[]>().notNull(),
  /** Answer key: never sent to the person taking the quiz. */
  correctOptionIds: jsonb('correct_option_ids').$type<string[]>().notNull(),
  explanation: text('explanation').notNull(),
  critical: boolean('critical').notNull().default(false),
}, (t) => [index('onb_questions_version_idx').on(t.contentVersionId)]);

// ---------------------------------------------------------------- paths
export const onbTemplates = onboarding.table('templates', {
  id: id(),
  key: text('key').notNull(),
  name: text('name').notNull(),
  description: text('description'),
  /** onboarding | refresher */
  kind: text('kind').notNull().default('onboarding'),
  createdAt: createdAt(),
}, (t) => [uniqueIndex('onb_templates_key_idx').on(t.key)]);

export const onbTemplateVersions = onboarding.table('template_versions', {
  id: id(),
  templateId: uuid('template_id').notNull().references(() => onbTemplates.id),
  version: integer('version').notNull(),
  status: text('status').notNull().default('draft'),
  changeNote: text('change_note'),
  publishedAt: ts('published_at'),
  createdAt: createdAt(),
}, (t) => [
  uniqueIndex('onb_template_versions_tpl_version_idx').on(t.templateId, t.version),
  uniqueIndex('onb_template_versions_one_published_idx').on(t.templateId).where(sql`status = 'published'`),
]);

export const onbTemplateItems = onboarding.table('template_items', {
  id: id(),
  templateVersionId: uuid('template_version_id').notNull().references(() => onbTemplateVersions.id),
  key: text('key').notNull(),
  /** A–F */
  phase: text('phase').notNull(),
  sortOrder: integer('sort_order').notNull().default(0),
  kind: text('kind').notNull(),
  title: text('title').notNull(),
  description: text('description'),
  required: boolean('required').notNull().default(true),
  contentKey: text('content_key'),
  appKey: text('app_key'),
  documentKey: text('document_key'),
  dueOffsetDays: integer('due_offset_days'),
  estimatedMinutes: integer('estimated_minutes'),
  prerequisiteKeys: jsonb('prerequisite_keys').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
  /** trainee | manager | mentor: who completes it */
  actor: text('actor').notNull().default('trainee'),
  helperLabel: text('helper_label'),
}, (t) => [uniqueIndex('onb_template_items_version_key_idx').on(t.templateVersionId, t.key)]);

export const onbEnrollments = onboarding.table('enrollments', {
  id: id(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  templateId: uuid('template_id').notNull().references(() => onbTemplates.id),
  templateVersionId: uuid('template_version_id').notNull().references(() => onbTemplateVersions.id),
  status: text('status').notNull().default('active'),
  assignedById: uuid('assigned_by_id'),
  assignedByName: text('assigned_by_name'),
  createdAt: createdAt(),
}, (t) => [uniqueIndex('onb_enrollments_user_template_idx').on(t.userId, t.templateId)]);

export const onbTasks = onboarding.table('tasks', {
  id: id(),
  enrollmentId: uuid('enrollment_id').notNull().references(() => onbEnrollments.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  itemKey: text('item_key').notNull(),
  phase: text('phase').notNull(),
  sortOrder: integer('sort_order').notNull().default(0),
  /** lesson | quiz | scenario | simulation | app_access | acknowledgment | practical | guide | checkin | external_doc */
  kind: text('kind').notNull(),
  title: text('title').notNull(),
  description: text('description'),
  required: boolean('required').notNull().default(true),
  actor: text('actor').notNull().default('trainee'),
  helperLabel: text('helper_label'),
  /** The content version assigned (snapshot). Null while its content is not published yet. */
  contentItemId: uuid('content_item_id'),
  contentVersionId: uuid('content_version_id'),
  appId: uuid('app_id'),
  documentId: uuid('document_id'),
  prerequisiteKeys: jsonb('prerequisite_keys').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
  dueDate: date('due_date', { mode: 'string' }),
  estimatedMinutes: integer('estimated_minutes'),
  /** not_started | in_progress | submitted | pending_verification | completed | not_applicable */
  status: text('status').notNull().default('not_started'),
  notApplicableReason: text('not_applicable_reason'),
  /** Autosaved, non-authoritative progress (checklist ticks, the practice day's answers). */
  progressData: jsonb('progress_data').$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
  startedAt: ts('started_at'),
  completedAt: ts('completed_at'),
  completionMethod: text('completion_method'),
  completedByName: text('completed_by_name'),
  /** Set when a content revision is reassigned: the evidence stays on this row. */
  supersededAt: ts('superseded_at'),
  supersededByTaskId: uuid('superseded_by_task_id'),
  version: integer('version').notNull().default(1),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  uniqueIndex('onb_tasks_live_item_idx').on(t.enrollmentId, t.itemKey).where(sql`superseded_at is null`),
  index('onb_tasks_user_idx').on(t.userId),
  index('onb_tasks_content_version_idx').on(t.contentVersionId),
]);

export const onbQuizAttempts = onboarding.table('quiz_attempts', {
  id: id(),
  taskId: uuid('task_id').notNull().references(() => onbTasks.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull(),
  contentVersionId: uuid('content_version_id').notNull().references(() => onbContentVersions.id),
  scorePercent: integer('score_percent').notNull(),
  passed: boolean('passed').notNull(),
  criticalMissed: boolean('critical_missed').notNull().default(false),
  idempotencyKey: text('idempotency_key').notNull(),
  submittedAt: createdAt(),
}, (t) => [uniqueIndex('onb_quiz_attempts_idem_idx').on(t.userId, t.idempotencyKey), index('onb_quiz_attempts_task_idx').on(t.taskId)]);

export const onbQuizResponses = onboarding.table('quiz_responses', {
  id: id(),
  attemptId: uuid('attempt_id').notNull().references(() => onbQuizAttempts.id, { onDelete: 'cascade' }),
  questionId: uuid('question_id').notNull().references(() => onbQuestions.id),
  selectedOptionIds: jsonb('selected_option_ids').$type<string[]>().notNull(),
  correct: boolean('correct').notNull(),
});

export const onbSubmissions = onboarding.table('submissions', {
  id: id(),
  taskId: uuid('task_id').notNull().references(() => onbTasks.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull(),
  body: text('body').notNull(),
  evidenceUrl: text('evidence_url'),
  /** submitted | accepted | returned */
  status: text('status').notNull().default('submitted'),
  reviewedByName: text('reviewed_by_name'),
  reviewNote: text('review_note'),
  reviewedAt: ts('reviewed_at'),
  idempotencyKey: text('idempotency_key').notNull(),
  createdAt: createdAt(),
}, (t) => [uniqueIndex('onb_submissions_idem_idx').on(t.userId, t.idempotencyKey)]);

export const onbPracticalAssessments = onboarding.table('practical_assessments', {
  id: id(),
  taskId: uuid('task_id').notNull().references(() => onbTasks.id, { onDelete: 'cascade' }),
  traineeId: uuid('trainee_id').notNull(),
  assessorId: uuid('assessor_id').notNull(),
  assessorName: text('assessor_name').notNull(),
  contentVersionId: uuid('content_version_id'),
  /** observed | self_attestation */
  method: text('method').notNull(),
  /** pass | needs_work | fail */
  result: text('result').notNull(),
  rubricResults: jsonb('rubric_results').$type<Record<string, 'met' | 'not_met' | 'na'>>().notNull(),
  comments: text('comments'),
  evidenceUrl: text('evidence_url'),
  assessedOn: date('assessed_on', { mode: 'string' }).notNull(),
  createdAt: createdAt(),
}, (t) => [
  check('onb_practical_not_self', sql`${t.traineeId} <> ${t.assessorId}`),
  index('onb_practical_task_idx').on(t.taskId),
]);

export const onbReadinessDecisions = onboarding.table('readiness_decisions', {
  id: id(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  /** supervised_field_work | independent_tasks */
  level: text('level').notNull(),
  scope: text('scope').notNull(),
  restrictions: text('restrictions'),
  /** active | revoked */
  status: text('status').notNull().default('active'),
  isOverride: boolean('is_override').notNull().default(false),
  overrideReason: text('override_reason'),
  eligibilitySnapshot: jsonb('eligibility_snapshot').$type<Record<string, unknown>>().notNull(),
  decidedById: uuid('decided_by_id').notNull(),
  decidedByName: text('decided_by_name').notNull(),
  decidedAt: createdAt(),
  revokedAt: ts('revoked_at'),
  revokedReason: text('revoked_reason'),
}, (t) => [
  check('onb_readiness_not_self', sql`${t.userId} <> ${t.decidedById}`),
  index('onb_readiness_user_idx').on(t.userId),
]);

// ---------------------------------------------------------------- outside tools
export const onbApps = onboarding.table('apps', {
  id: id(),
  key: text('key').notNull(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  icon: text('icon').notNull().default('app-window'),
  category: text('category').notNull().default('Field tools'),
  /** active | retired */
  status: text('status').notNull().default('active'),
  blocksFirstDay: boolean('blocks_first_day').notNull().default(false),
  technicianVisible: boolean('technician_visible').notNull().default(true),
  webUrl: text('web_url'),
  iosUrl: text('ios_url'),
  androidUrl: text('android_url'),
  /** Managers only: where the account is created. */
  adminSetupUrl: text('admin_setup_url'),
  trainingUrl: text('training_url'),
  permissionLevel: text('permission_level'),
  setupInstructions: text('setup_instructions'),
  troubleshooting: text('troubleshooting'),
  mfaNotes: text('mfa_notes'),
  verificationMethod: text('verification_method'),
  adminNotes: text('admin_notes'),
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex('onb_apps_key_idx').on(t.key)]);

export const onbAppAccess = onboarding.table('app_access', {
  id: id(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  appId: uuid('app_id').notNull().references(() => onbApps.id),
  /** not_requested | requested | invitation_sent | user_reports_access | verified | blocked | not_required | revoked */
  state: text('state').notNull().default('not_requested'),
  grantedRole: text('granted_role'),
  blockedReason: text('blocked_reason'),
  verifiedAt: ts('verified_at'),
  verifiedByName: text('verified_by_name'),
  verificationMethod: text('verification_method'),
  version: integer('version').notNull().default(1),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex('onb_app_access_user_app_idx').on(t.userId, t.appId)]);

export const onbAppAccessEvents = onboarding.table('app_access_events', {
  id: id(),
  accessId: uuid('access_id').notNull().references(() => onbAppAccess.id, { onDelete: 'cascade' }),
  fromState: text('from_state'),
  toState: text('to_state').notNull(),
  actorName: text('actor_name').notNull(),
  method: text('method').notNull(),
  note: text('note'),
  createdAt: createdAt(),
}, (t) => [index('onb_app_access_events_access_idx').on(t.accessId)]);

// ---------------------------------------------------------------- policies
export const onbDocuments = onboarding.table('documents', {
  id: id(),
  key: text('key').notNull(),
  title: text('title').notNull(),
  /** all | employee | contractor */
  appliesTo: text('applies_to').notNull().default('all'),
  requiresFormalSignature: boolean('requires_formal_signature').notNull().default(false),
  createdAt: createdAt(),
}, (t) => [uniqueIndex('onb_documents_key_idx').on(t.key)]);

export const onbDocumentVersions = onboarding.table('document_versions', {
  id: id(),
  documentId: uuid('document_id').notNull().references(() => onbDocuments.id),
  version: integer('version').notNull(),
  status: text('status').notNull().default('draft'),
  body: text('body').notNull(),
  /** "Owner content required": cannot be acknowledged. */
  placeholder: boolean('placeholder').notNull().default(false),
  publishedAt: ts('published_at'),
  publishedByName: text('published_by_name'),
  createdAt: createdAt(),
}, (t) => [
  uniqueIndex('onb_document_versions_doc_version_idx').on(t.documentId, t.version),
  uniqueIndex('onb_document_versions_one_published_idx').on(t.documentId).where(sql`status = 'published'`),
]);

export const onbAcknowledgments = onboarding.table('acknowledgments', {
  id: id(),
  documentVersionId: uuid('document_version_id').notNull().references(() => onbDocumentVersions.id),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  method: text('method').notNull(),
  acknowledgedAt: createdAt(),
}, (t) => [uniqueIndex('onb_ack_version_user_idx').on(t.documentVersionId, t.userId)]);

// ---------------------------------------------------------------- equipment, help
export const onbEquipment = onboarding.table('equipment_items', {
  id: id(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  /** tool | uniform | key | device | access_item | other */
  itemType: text('item_type').notNull(),
  description: text('description').notNull(),
  reference: text('reference'),
  condition: text('condition').notNull().default('good'),
  assignedOn: date('assigned_on', { mode: 'string' }).notNull(),
  assignedByName: text('assigned_by_name').notNull(),
  acknowledgedAt: ts('acknowledged_at'),
  /** issued | returned | lost | damaged */
  returnStatus: text('return_status').notNull().default('issued'),
  returnedOn: date('returned_on', { mode: 'string' }),
  notes: text('notes'),
  createdAt: createdAt(),
}, (t) => [index('onb_equipment_user_idx').on(t.userId)]);

export const onbHelpRequests = onboarding.table('help_requests', {
  id: id(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  category: text('category').notNull(),
  relatedTaskId: uuid('related_task_id'),
  description: text('description').notNull(),
  /** low | normal | urgent */
  urgency: text('urgency').notNull().default('normal'),
  isPrivate: boolean('is_private').notNull().default(false),
  ownerId: uuid('owner_id'),
  /** open | in_progress | resolved */
  status: text('status').notNull().default('open'),
  resolution: text('resolution'),
  idempotencyKey: text('idempotency_key').notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex('onb_help_requests_idem_idx').on(t.userId, t.idempotencyKey)]);

export const onbHelpComments = onboarding.table('help_comments', {
  id: id(),
  helpRequestId: uuid('help_request_id').notNull().references(() => onbHelpRequests.id, { onDelete: 'cascade' }),
  authorId: uuid('author_id').notNull(),
  authorName: text('author_name').notNull(),
  body: text('body').notNull(),
  createdAt: createdAt(),
});

/** Append-only (migration 0045 trigger). No foreign keys, so nothing cascades into it. */
export const onbAuditEvents = onboarding.table('audit_events', {
  id: id(),
  actorId: uuid('actor_id'),
  actorName: text('actor_name').notNull(),
  action: text('action').notNull(),
  entityType: text('entity_type').notNull(),
  entityId: text('entity_id'),
  subjectUserId: uuid('subject_user_id'),
  reason: text('reason'),
  data: jsonb('data').$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
  createdAt: createdAt(),
}, (t) => [index('onb_audit_created_idx').on(t.createdAt), index('onb_audit_subject_idx').on(t.subjectUserId)]);
