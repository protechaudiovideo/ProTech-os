// The `core` schema (plan §5): people, access, CRM records, timeline, audit and the shared
// platform services (files, jobs, notifications, bot tokens). Module tables live in their own
// schemas and point at core customers/projects.
import { sql } from 'drizzle-orm';
import {
  pgSchema,
  uuid,
  text,
  boolean,
  check,
  timestamp,
  integer,
  bigint,
  jsonb,
  primaryKey,
  uniqueIndex,
  index,
  date,
  doublePrecision,
} from 'drizzle-orm/pg-core';

export const core = pgSchema('core');

const id = () => uuid('id').primaryKey().default(sql`gen_random_uuid()`);
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp('updated_at', { withTimezone: true }).notNull().defaultNow();

export const accessLevel = core.enum('access_level', ['none', 'view', 'edit', 'manage']);

// ---------- People and access ----------

export const roles = core.table('roles', {
  id: id(),
  key: text('key').notNull().unique(),
  name: text('name').notNull(),
  isAdmin: boolean('is_admin').notNull().default(false),
  isBuiltIn: boolean('is_built_in').notNull().default(false),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const rolePermissions = core.table(
  'role_permissions',
  {
    roleId: uuid('role_id').notNull().references(() => roles.id, { onDelete: 'cascade' }),
    module: text('module').notNull(),
    level: accessLevel('level').notNull(),
  },
  (t) => [primaryKey({ columns: [t.roleId, t.module] })],
);

export const users = core.table(
  'users',
  {
    id: id(),
    email: text('email').notNull(),
    name: text('name').notNull(),
    passwordHash: text('password_hash'),
    passwordChangedAt: timestamp('password_changed_at', { withTimezone: true }),
    // Existing accounts retain their sign-in options. A method without an acceptance date is pending.
    authMethod: text('auth_method').$type<'google' | 'password'>(),
    inviteAcceptedAt: timestamp('invite_accepted_at', { withTimezone: true }),
    /** Google account id ("sub"), linked on the first Google sign-in (decision D-21). */
    googleSub: text('google_sub').unique(),
    roleId: uuid('role_id').notNull().references(() => roles.id),
    isActive: boolean('is_active').notNull().default(true),
    lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
    createdById: uuid('created_by_id'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('users_email_lower_idx').on(sql`lower(${t.email})`)],
);

// Separate from the staff directory. The iPhone handles authentication locally.
export const iphoneLockChoices = ['off', 'immediate', 'fiveMinutes'] as const;
export const iphoneLockPreferences = core.table('iphone_lock_preferences', {
  userId: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  iphoneLock: text('iphone_lock', { enum: iphoneLockChoices }).notNull().default('immediate'),
}, t => [check('iphone_lock_choice', sql`${t.iphoneLock} in ('off', 'immediate', 'fiveMinutes')`)]);

/** Per-user override of the role's level for one module (plan §2: "per role and per user"). */
export const userPermissionOverrides = core.table(
  'user_permission_overrides',
  {
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    module: text('module').notNull(),
    level: accessLevel('level').notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.module] })],
);

export const sessions = core.table(
  'sessions',
  {
    id: text('id').primaryKey(), // SHA-256 of the cookie token; the token itself is never stored
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    googleVerifiedAt: timestamp('google_verified_at', { withTimezone: true }),
    mfaVerifiedAt: timestamp('mfa_verified_at', { withTimezone: true }),
    passwordExpiresAt: timestamp('password_expires_at', { withTimezone: true }),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
    ip: text('ip'),
    userAgent: text('user_agent'),
    createdAt: createdAt(),
  },
  (t) => [index('sessions_user_idx').on(t.userId)],
);

// Separate from users so ordinary account queries never return MFA material.
export const mfaFactors = core.table('mfa_factors', {
  userId: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  secret: text('secret').notNull(), // authenticated ciphertext
  lastStep: integer('last_step').notNull(),
  recoveryHashes: text('recovery_hashes').array().notNull(),
});

export const mfaChallenges = core.table('mfa_challenges', {
  id: text('id').primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  method: text('method').$type<'google' | 'password'>().notNull(),
  pendingSecret: text('pending_secret'),
  replacing: boolean('replacing').notNull().default(false),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
}, t => [index('mfa_challenges_user_idx').on(t.userId), index('mfa_challenges_expiry_idx').on(t.expiresAt)]);

/** One-time links: account invites and admin-issued password resets. Only the hash is stored. */
export const accountLinks = core.table(
  'account_links',
  {
    id: id(),
    tokenHash: text('token_hash').notNull().unique(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    purpose: text('purpose').notNull(), // 'invite' | 'reset'
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    createdById: uuid('created_by_id'),
    createdAt: createdAt(),
  },
  (t) => [index('account_links_user_idx').on(t.userId)],
);

/** In-flight Google sign-ins: state, PKCE verifier and nonce, single use, 10 minutes. */
export const oauthStates = core.table('oauth_states', {
  stateHash: text('state_hash').primaryKey(),
  inviteLinkId: uuid('invite_link_id').references(() => accountLinks.id, { onDelete: 'cascade' }),
  codeVerifier: text('code_verifier').notNull(),
  nonce: text('nonce').notNull(),
  redirectUri: text('redirect_uri').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  /**
   * 'login' (Sign in with Google) or 'calendar_connect' (an admin connecting Google Calendar in Admin → Integrations,
   * D-44). Both come back to /api/auth/google/callback; a calendar connect never signs anyone in.
   */
  purpose: text('purpose').notNull().default('login'),
  /** The signed-in admin who started a calendar connect; the callback must come back to that same person. */
  userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
  createdAt: createdAt(),
});

/** Sliding-window login throttle, kept in the database so it works across serverless instances. */
export const loginAttempts = core.table(
  'login_attempts',
  {
    key: text('key').primaryKey(), // 'email:<lower email>' or 'ip:<address>'
    count: integer('count').notNull().default(0),
    windowStart: timestamp('window_start', { withTimezone: true }).notNull().defaultNow(),
    lockedUntil: timestamp('locked_until', { withTimezone: true }),
  },
);

/** Bot access (GrokBot). Tokens act as `userId` and are limited by scope (plan §5). */
export const apiTokens = core.table('api_tokens', {
  id: id(),
  name: text('name').notNull(),
  tokenHash: text('token_hash').notNull().unique(),
  tokenPrefix: text('token_prefix').notNull(), // first characters, shown to admins
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  scopes: text('scopes').array().notNull().default(sql`'{}'::text[]`),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  createdById: uuid('created_by_id'),
  createdAt: createdAt(),
});

// ---------- CRM core (screens arrive in Phase 2) ----------

export const customers = core.table(
  'customers',
  {
    id: id(),
    kind: text('kind').notNull().default('residential'), // 'residential' | 'commercial'
    displayName: text('display_name').notNull(),
    companyName: text('company_name'),
    firstName: text('first_name'),
    lastName: text('last_name'),
    email: text('email'),
    secondaryEmail: text('secondary_email'),
    phone: text('phone'),
    mobile: text('mobile'),
    website: text('website'),
    number: text('number'), // D-Tools client number
    notes: text('notes'),
    isActive: boolean('is_active').notNull().default(true),
    source: text('source'), // where the record came from: 'dtools', 'intake', 'manual', ...
    /** D-Tools is the master list (plan §3): fields it supplies are read-only in ProTech OS. */
    dtoolsId: text('dtools_id').unique(),
    dtoolsModifiedAt: timestamp('dtools_modified_at', { withTimezone: true }),
    dtoolsSyncedAt: timestamp('dtools_synced_at', { withTimezone: true }),
    /**
     * Review-list outcomes that the hourly D-Tools import must not undo: a duplicate D-Tools record
     * folded into the customer it repeats, or a record Ben removed from ProTech OS. Both are hidden
     * from lists, search and matching; nothing is deleted, so either can be restored.
     */
    mergedIntoId: uuid('merged_into_id'),
    removedAt: timestamp('removed_at', { withTimezone: true }),
    createdById: uuid('created_by_id'),
    updatedById: uuid('updated_by_id'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('customers_name_idx').on(sql`lower(${t.displayName})`), index('customers_email_idx').on(sql`lower(${t.email})`)],
);

export const properties = core.table(
  'properties',
  {
    id: id(),
    customerId: uuid('customer_id').notNull().references(() => customers.id, { onDelete: 'cascade' }),
    label: text('label'),
    address1: text('address1').notNull(),
    address2: text('address2'),
    city: text('city'),
    state: text('state'),
    postalCode: text('postal_code'),
    country: text('country'),
    notes: text('notes'),
    isBilling: boolean('is_billing').notNull().default(false),
    /** Stable key of the D-Tools address this came from (D-Tools addresses have no id). */
    dtoolsKey: text('dtools_key'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('properties_customer_idx').on(t.customerId), uniqueIndex('properties_dtools_idx').on(t.customerId, t.dtoolsKey)],
);

export const contacts = core.table(
  'contacts',
  {
    id: id(),
    customerId: uuid('customer_id').notNull().references(() => customers.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    email: text('email'),
    phone: text('phone'),
    mobile: text('mobile'),
    role: text('role'),
    notes: text('notes'),
    isPrimary: boolean('is_primary').notNull().default(false),
    dtoolsId: text('dtools_id'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('contacts_customer_idx').on(t.customerId), uniqueIndex('contacts_dtools_idx').on(t.customerId, t.dtoolsId)],
);

/** Lifecycle stages from plan §3. Optional stages are listed in OPTIONAL_LEAD_STAGES. */
export const LEAD_STAGES = [
  'lead',
  'discovery_call',
  'design_agreement',
  'site_consultation',
  'design_services',
  'proposal',
  'signature',
  'project',
  'materials',
  'scheduling',
  'closeout',
] as const;
export type LeadStage = (typeof LEAD_STAGES)[number];
export const OPTIONAL_LEAD_STAGES: readonly LeadStage[] = ['design_agreement', 'design_services'];

export const leads = core.table(
  'leads',
  {
    id: id(),
    customerId: uuid('customer_id').references(() => customers.id, { onDelete: 'set null' }),
    propertyId: uuid('property_id').references(() => properties.id, { onDelete: 'set null' }),
    title: text('title').notNull(),
    stage: text('stage').notNull().default('lead'),
    source: text('source'), // 'phone' | 'email' | 'website' | ...
    notes: text('notes'),
    status: text('status').notNull().default('open'), // 'open' | 'won' | 'lost'
    stageChangedAt: timestamp('stage_changed_at', { withTimezone: true }).notNull().defaultNow(),
    ownerUserId: uuid('owner_user_id').references(() => users.id, { onDelete: 'set null' }),
    estimatedValueCents: bigint('estimated_value_cents', { mode: 'number' }),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    closedReason: text('closed_reason'),
    createdById: uuid('created_by_id'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('leads_customer_idx').on(t.customerId), index('leads_stage_idx').on(t.stage)],
);

export const followUps = core.table(
  'follow_ups',
  {
    id: id(),
    leadId: uuid('lead_id').notNull().references(() => leads.id, { onDelete: 'cascade' }),
    dueOn: date('due_on').notNull(),
    assigneeUserId: uuid('assignee_user_id').references(() => users.id, { onDelete: 'set null' }),
    note: text('note'),
    doneAt: timestamp('done_at', { withTimezone: true }),
    createdById: uuid('created_by_id'),
    createdAt: createdAt(),
  },
  (t) => [index('follow_ups_due_idx').on(t.dueOn), index('follow_ups_lead_idx').on(t.leadId, t.dueOn)],
);

export const leadCallOutcomes = core.table(
  'lead_call_outcomes',
  {
    id: uuid('id').primaryKey(), // caller's request ID
    leadId: uuid('lead_id').notNull().references(() => leads.id, { onDelete: 'cascade' }),
    actorUserId: uuid('actor_user_id').notNull(),
    requestFingerprint: text('request_fingerprint').notNull(),
    outcome: text('outcome').$type<import('../calls').CallOutcome>().notNull(),
    note: text('note'),
    retryOn: date('retry_on'),
    visitOn: date('visit_on'),
    followUpId: uuid('follow_up_id').references(() => followUps.id, { onDelete: 'set null' }),
    propertyId: uuid('property_id').references(() => properties.id, { onDelete: 'set null' }),
    opportunityId: text('opportunity_id'), // references proposals.opportunities in SQL
    createdAt: createdAt(),
  },
  (t) => [
    index('lead_call_outcomes_lead_idx').on(t.leadId, t.createdAt),
    index('lead_call_outcomes_opportunity_idx').on(t.opportunityId).where(sql`${t.opportunityId} is not null`),
  ],
);

export const projects = core.table(
  'projects',
  {
    id: id(),
    customerId: uuid('customer_id').references(() => customers.id, { onDelete: 'set null' }),
    propertyId: uuid('property_id').references(() => properties.id, { onDelete: 'set null' }),
    leadId: uuid('lead_id').references(() => leads.id, { onDelete: 'set null' }),
    name: text('name').notNull(),
    number: text('number'),
    status: text('status').notNull().default('active'),
    dtoolsId: text('dtools_id').unique(),
    dtoolsStage: text('dtools_stage'),
    dtoolsStageGroup: text('dtools_stage_group'),
    priceCents: bigint('price_cents', { mode: 'number' }),
    projectManager: text('project_manager'),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    dtoolsCreatedAt: timestamp('dtools_created_at', { withTimezone: true }),
    dtoolsModifiedAt: timestamp('dtools_modified_at', { withTimezone: true }),
    createdById: uuid('created_by_id'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('projects_customer_idx').on(t.customerId)],
);

/** Master product list from D-Tools Cloud (plan §3), shared by Inventory, Projects and Proposals. */
export const products = core.table(
  'products',
  {
    id: id(),
    dtoolsId: text('dtools_id').unique(),
    name: text('name').notNull(),
    nameOverride: boolean('name_override').notNull().default(false),
    brand: text('brand'),
    model: text('model'),
    partNumber: text('part_number'),
    shortDescription: text('short_description'),
    description: text('description'),
    category: text('category'),
    supplier: text('supplier'),
    supplierOverride: boolean('supplier_override').notNull().default(false),
    productUrl: text('product_url'),
    manufacturerSpecs: jsonb('manufacturer_specs').$type<import('../catalog-specs').ManufacturerSpecs>(),
    system: text('system'),
    sellUnit: text('sell_unit'),
    msrpCents: bigint('msrp_cents', { mode: 'number' }),
    unitCostCents: bigint('unit_cost_cents', { mode: 'number' }),
    unitPriceCents: bigint('unit_price_cents', { mode: 'number' }),
    isTaxable: boolean('is_taxable'),
    isStockItem: boolean('is_stock_item'),
    isClientSupplied: boolean('is_client_supplied'),
    isDiscontinued: boolean('is_discontinued'),
    isActive: boolean('is_active').notNull().default(true),
    upc: text('upc'),
    imageUrl: text('image_url'),
    /** Install labor hours per unit (D-Tools product labor items, or typed in ProTech OS). */
    laborHours: doublePrecision('labor_hours'),
    /** Who last changed it in ProTech OS (null while it only came from D-Tools). */
    editedAt: timestamp('edited_at', { withTimezone: true }),
    editedById: uuid('edited_by_id'),
    // Rack fields (plan 5.1 "one product catalog", SPN-020). Kept in ProTech OS: the D-Tools sync never writes
    // them. Prefilled from Rack Builder's device list where manufacturer + model match.
    rackUnits: doublePrecision('rack_units'),
    depthIn: doublePrecision('depth_in'),
    /** 'full' | 'half' rack width */
    rackWidth: text('rack_width'),
    watts: doublePrecision('watts'),
    weightLb: doublePrecision('weight_lb'),
    poeBudgetW: doublePrecision('poe_budget_w'),
    poeDrawW: doublePrecision('poe_draw_w'),
    networkPorts: integer('network_ports'),
    outletCount: integer('outlet_count'),
    btuOverride: doublePrecision('btu_override'),
    rackMountable: boolean('rack_mountable'),
    /** Where the rack fields came from: 'rackbuilder' (prefill) or 'manual' (edited in ProTech OS). */
    rackFieldsSource: text('rack_fields_source'),
    rackFieldsUpdatedAt: timestamp('rack_fields_updated_at', { withTimezone: true }),
    dtoolsModifiedAt: timestamp('dtools_modified_at', { withTimezone: true }),
    dtoolsSyncedAt: timestamp('dtools_synced_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('products_search_idx').on(sql`lower(coalesce(${t.brand}, '') || ' ' || coalesce(${t.model}, '') || ' ' || ${t.name})`),
    index('products_part_idx').on(sql`lower(${t.partNumber})`),
  ],
);

/** One row per import or sync run, with counts, for the admin report. */
export const syncRuns = core.table('sync_runs', {
  id: id(),
  source: text('source').notNull(), // 'dtools' | 'timeline-import' | ...
  trigger: text('trigger').notNull(), // 'schedule' | 'manual' | 'bot'
  startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
  status: text('status').notNull().default('running'), // 'running' | 'ok' | 'error'
  counts: jsonb('counts'),
  error: text('error'),
  startedById: uuid('started_by_id'),
});

/**
 * Records that could not be matched to one customer automatically (plan §3: email, then phone,
 * then name + address; anything unmatched goes to a review list for Ben).
 */
export const matchReviews = core.table(
  'match_reviews',
  {
    id: id(),
    source: text('source').notNull(), // e.g. 'dtools-duplicate', 'notion', 'projects'
    sourceRef: text('source_ref').notNull(),
    label: text('label').notNull(), // what the record is, in words
    reason: text('reason').notNull(), // 'no_match' | 'several_matches' | 'possible_duplicate'
    details: jsonb('details'), // the record's contact data and any candidate customer ids
    payload: jsonb('payload'), // what to create once resolved (e.g. a timeline event)
    status: text('status').notNull().default('pending'), // 'pending' | 'resolved' | 'dismissed'
    outcome: text('outcome'), // 'attached' | 'different' | 'same_person' | 'removed'
    resolvedCustomerId: uuid('resolved_customer_id').references(() => customers.id, { onDelete: 'set null' }),
    resolvedById: uuid('resolved_by_id'),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('match_reviews_source_idx').on(t.source, t.sourceRef), index('match_reviews_status_idx').on(t.status)],
);

/** One feed per customer: texts, emails, calls, documents, proposals, project activity (plan §3). */
export const timelineEvents = core.table(
  'timeline_events',
  {
    id: id(),
    customerId: uuid('customer_id').references(() => customers.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id').references(() => projects.id, { onDelete: 'set null' }),
    kind: text('kind').notNull(), // 'text' | 'email' | 'call' | 'document' | 'proposal' | 'project' | 'note'
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    title: text('title').notNull(),
    body: text('body'),
    module: text('module'),
    sourceRef: text('source_ref'), // id in the source module or import (e.g. Notion page id)
    actorUserId: uuid('actor_user_id'),
    createdAt: createdAt(),
  },
  (t) => [
    index('timeline_customer_idx').on(t.customerId, t.occurredAt),
    uniqueIndex('timeline_source_idx').on(t.module, t.sourceRef),
  ],
);

/** The reusable, revocable link per customer (plan §2). Only the hash is stored. */
export const customerLinks = core.table('customer_links', {
  id: id(),
  customerId: uuid('customer_id').notNull().references(() => customers.id, { onDelete: 'cascade' }),
  tokenHash: text('token_hash').notNull().unique(),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  createdById: uuid('created_by_id'),
  createdAt: createdAt(),
});

// ---------- Business rules (plan 4.2, SPN-030) ----------

/**
 * One row per section of the business rules (labor rates, payment terms, ship-to, ...). The value is
 * typed and validated by shared/business-rules.ts; a missing row means the section uses its default.
 */
export const businessRules = core.table('business_rules', {
  key: text('key').primaryKey(),
  value: jsonb('value').notNull(),
  updatedById: uuid('updated_by_id'),
  updatedAt: updatedAt(),
});

// ---------- Audit ----------

export const auditLog = core.table(
  'audit_log',
  {
    id: id(),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
    actorUserId: uuid('actor_user_id'),
    actorKind: text('actor_kind').notNull(), // 'user' | 'bot' | 'system'
    actorLabel: text('actor_label'), // name at the time, or token name for bots
    module: text('module').notNull(),
    action: text('action').notNull(),
    entity: text('entity'),
    entityId: text('entity_id'),
    before: jsonb('before'),
    after: jsonb('after'),
    ip: text('ip'),
  },
  (t) => [index('audit_entity_idx').on(t.entity, t.entityId), index('audit_at_idx').on(t.at)],
);

// ---------- Platform services ----------

export const staffFeedback = core.table(
  'staff_feedback',
  {
    id: id(),
    authorId: uuid('author_id').references(() => users.id, { onDelete: 'set null' }),
    authorName: text('author_name').notNull(),
    app: text('app').notNull(),
    message: text('message').notNull(),
    createdAt: createdAt(),
    featureClientId: uuid('feature_client_id'),
    reviewed: boolean('reviewed').notNull().default(false),
  },
  (t) => [
    index('staff_feedback_created_idx').on(t.createdAt, t.id),
    index('staff_feedback_author_idx').on(t.authorId),
    uniqueIndex('staff_feedback_feature_retry_idx').on(t.authorId, t.featureClientId).where(sql`${t.featureClientId} is not null`),
  ],
);

// Screenshots stay encrypted and separate from the ordinary feedback inbox.
export const feedbackBugs = core.table('feedback_bugs', {
  feedbackId: uuid('feedback_id').primaryKey().references(() => staffFeedback.id, { onDelete: 'cascade' }),
  retryKey: text('retry_key').notNull().unique(),
  fingerprint: text('fingerprint').notNull(),
  page: text('page').notNull(),
  revision: text('revision'),
  width: integer('width').notNull(),
  height: integer('height').notNull(),
  sealedImage: text('sealed_image'),
  status: text('status', { enum: ['held', 'queued', 'assessing', 'assessed', 'blocked'] }).notNull(),
  assessment: text('assessment'),
  workerTokenId: uuid('worker_token_id').references(() => apiTokens.id),
  lease: uuid('lease'),
  leaseUntil: timestamp('lease_until', { withTimezone: true }),
  createdAt: createdAt(),
}, t => [index('feedback_bugs_status_idx').on(t.status, t.createdAt)]);

export const staffFeedbackReplies = core.table(
  'staff_feedback_replies',
  {
    id: id(),
    feedbackId: uuid('feedback_id').notNull().references(() => staffFeedback.id, { onDelete: 'cascade' }),
    authorId: uuid('author_id').references(() => users.id, { onDelete: 'set null' }),
    authorName: text('author_name').notNull(),
    message: text('message').notNull(),
    clientId: uuid('client_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
  },
  (t) => [
    uniqueIndex('staff_feedback_replies_retry_idx').on(t.feedbackId, t.authorId, t.clientId),
    index('staff_feedback_replies_thread_idx').on(t.feedbackId, t.createdAt, t.id),
    check('staff_feedback_replies_message_check', sql`char_length(btrim(${t.message})) between 1 and 2000`),
  ],
);

// One signed owner decision per row. A retry after a blocked run is a new decision.
// Staff text and the approved plan are snapshotted before a worker can claim them.
export const feedbackDevelopment = core.table('feedback_development', {
  id: id(),
  feedbackId: uuid('feedback_id').notNull().references(() => staffFeedback.id),
  ownerId: uuid('owner_id').notNull().references(() => users.id),
  clientId: uuid('client_id').notNull(),
  revision: text('revision').notNull(),
  kind: text('kind', { enum: ['plan', 'build', 'decline'] }).notNull(),
  status: text('status', { enum: [
    'queued', 'planning', 'planned', 'building', 'testing', 'releasing', 'live', 'blocked', 'declined',
  ] }).notNull(),
  instructions: text('instructions').notNull().default(''),
  snapshot: jsonb('snapshot').$type<{ app: string; message: string; replies: string[]; plan: string | null }>().notNull(),
  workerTokenId: uuid('worker_token_id').references(() => apiTokens.id),
  workerId: uuid('worker_id'),
  lease: uuid('lease'),
  leaseUntil: timestamp('lease_until', { withTimezone: true }),
  threadId: uuid('thread_id'),
  summary: text('summary').notNull().default(''),
  demoSha: text('demo_sha'),
  productionSha: text('production_sha'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
  updatedAt: updatedAt(),
}, t => [
  uniqueIndex('feedback_development_retry_idx').on(t.ownerId, t.clientId),
  uniqueIndex('feedback_development_revision_idx').on(t.feedbackId, t.revision),
  index('feedback_development_history_idx').on(t.feedbackId, t.createdAt, t.id),
  index('feedback_development_work_idx').on(t.ownerId, t.status, t.createdAt),
  uniqueIndex('feedback_development_active_idx').on(t.ownerId).where(sql`${t.leaseUntil} is not null`),
  check('feedback_development_state', sql`(
    (${t.kind} = 'plan' and ${t.status} in ('queued', 'planning', 'planned', 'blocked')) or
    (${t.kind} = 'build' and ${t.status} in ('queued', 'building', 'testing', 'releasing', 'live', 'blocked')) or
    (${t.kind} = 'decline' and ${t.status} = 'declined')
  )`),
  check('feedback_development_lease', sql`
    (${t.status} in ('planning', 'building', 'testing', 'releasing')) = (${t.leaseUntil} is not null)
    and (${t.leaseUntil} is null or (${t.lease} is not null and ${t.workerId} is not null))`),
  check('feedback_development_binding', sql`(${t.kind} = 'decline') = (${t.workerTokenId} is null)`),
  check('feedback_development_release', sql`${t.status} <> 'live' or
    (${t.demoSha} is not null and ${t.productionSha} is not null and ${t.threadId} is not null)`),
]);

export const files = core.table(
  'files',
  {
    id: id(),
    storageKey: text('storage_key').notNull().unique(),
    filename: text('filename').notNull(),
    contentType: text('content_type').notNull(),
    size: bigint('size', { mode: 'number' }).notNull(),
    sha256: text('sha256').notNull(),
    module: text('module').notNull(), // access to the file follows this module's permission
    entity: text('entity'),
    entityId: text('entity_id'),
    uploadedById: uuid('uploaded_by_id'),
    createdAt: createdAt(),
  },
  (t) => [index('files_entity_idx').on(t.module, t.entity, t.entityId)],
);

/** Scheduled jobs: one row per job name, used as a lease so two runs never overlap. */
export const jobs = core.table('jobs', {
  name: text('name').primaryKey(),
  lockedUntil: timestamp('locked_until', { withTimezone: true }),
  lockedBy: text('locked_by'),
  lastStartedAt: timestamp('last_started_at', { withTimezone: true }),
  lastFinishedAt: timestamp('last_finished_at', { withTimezone: true }),
  lastStatus: text('last_status'), // 'ok' | 'error' | 'skipped'
  lastError: text('last_error'),
  runCount: integer('run_count').notNull().default(0),
});

export const notifications = core.table(
  'notifications',
  {
    id: id(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    module: text('module').notNull(),
    kind: text('kind').notNull(),
    title: text('title').notNull(),
    body: text('body'),
    url: text('url'),
    data: jsonb('data'),
    dedupeKey: text('dedupe_key'),
    readAt: timestamp('read_at', { withTimezone: true }),
    pushedAt: timestamp('pushed_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    index('notifications_user_idx').on(t.userId, t.createdAt),
    uniqueIndex('notifications_dedupe_idx').on(t.userId, t.dedupeKey),
  ],
);

export const pushSubscriptions = core.table(
  'push_subscriptions',
  {
    id: id(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    endpoint: text('endpoint').notNull().unique(),
    p256dh: text('p256dh').notNull(),
    auth: text('auth').notNull(),
    userAgent: text('user_agent'),
    lastSuccessAt: timestamp('last_success_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index('push_user_idx').on(t.userId)],
);

export type Role = typeof roles.$inferSelect;
export type User = typeof users.$inferSelect;
export type Customer = typeof customers.$inferSelect;
export type Property = typeof properties.$inferSelect;
export type Contact = typeof contacts.$inferSelect;
export type Lead = typeof leads.$inferSelect;
export type FollowUp = typeof followUps.$inferSelect;
export type Project = typeof projects.$inferSelect;
export type Product = typeof products.$inferSelect;
export type TimelineEvent = typeof timelineEvents.$inferSelect;
export type MatchReview = typeof matchReviews.$inferSelect;
export type FileRecord = typeof files.$inferSelect;
export type Notification = typeof notifications.$inferSelect;
export type ApiToken = typeof apiTokens.$inferSelect;
export type BusinessRuleRow = typeof businessRules.$inferSelect;
