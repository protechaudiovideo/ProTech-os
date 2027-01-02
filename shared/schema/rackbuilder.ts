// Rack Builder module (Phase 4, ported as-is per decision D-08): the app's tables in their own `rackbuilder`
// schema, with the app's table and column names so Phase 6 can copy rows across. The app's own `users` table
// (Clerk id, email, team/admin role) is replaced by ProTech OS login (D-07): every owner/actor column now
// points at core.users, and the role comes from the module access level (view / edit / manage).
// Like Projects and Inventory, these tables are not re-exported from the schema index: several names
// (projects, devices, assets) would clash with other modules. Import from '@shared/schema/rackbuilder'.
import { boolean, doublePrecision, index, integer, jsonb, pgSchema, primaryKey, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { projects as coreProjects, users } from './core';

export const rackbuilder = pgSchema('rackbuilder');

export type ImportColumnMapping = Partial<Record<'manufacturer' | 'model' | 'quantity' | 'location', string>>;
export type ComparisonRowSnapshot = { id: string; manufacturer: string; model: string; quantity: number; location: string };
export type LayoutTrayItem = { deviceId: string; quantity: number; reason: string };

export const devices = rackbuilder.table('devices', {
  id: uuid('id').primaryKey().defaultRandom(),
  manufacturer: text('manufacturer').notNull(),
  model: text('model').notNull(),
  category: text('category').notNull(),
  ru: doublePrecision('ru'),
  width: text('width', { enum: ['full', 'half'] }),
  depthIn: doublePrecision('depth_in'),
  weightLb: doublePrecision('weight_lb'),
  watts: doublePrecision('watts'),
  btuOverride: doublePrecision('btu_override'),
  poeDrawW: doublePrecision('poe_draw_w'),
  poeBudgetW: doublePrecision('poe_budget_w'),
  networkPorts: integer('network_ports'),
  powerCapacityW: doublePrecision('power_capacity_w'),
  outletCount: integer('outlet_count'),
  rackMountable: boolean('rack_mountable'),
  requiredRackKit: text('required_rack_kit'),
  msrp: doublePrecision('msrp'),
  dealerCost: doublePrecision('dealer_cost'),
  productUrl: text('product_url'),
  manufacturerSpecs: jsonb('manufacturer_specs').$type<import('../catalog-specs').ManufacturerSpecs>(),
  artworkUrl: text('artwork_url'),
  artworkProvenance: text('artwork_provenance'),
  notes: text('notes'),
  verified: boolean('verified').notNull().default(false),
  aliases: text('aliases').array().notNull().default([]),
  archived: boolean('archived').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex('devices_manufacturer_model_unique').on(t.manufacturer, t.model)]);

export const favorites = rackbuilder.table('favorites', {
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  deviceId: uuid('device_id').notNull().references(() => devices.id, { onDelete: 'cascade' }),
}, (t) => [uniqueIndex('favorites_user_device_unique').on(t.userId, t.deviceId)]);

export const deviceRequests = rackbuilder.table('device_requests', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => users.id),
  name: text('name').notNull(),
  ru: doublePrecision('ru').notNull(),
  notes: text('notes'),
  status: text('status', { enum: ['open', 'approved', 'rejected'] }).notNull().default('open'),
  deviceId: uuid('device_id').references(() => devices.id),
  resolutionNotes: text('resolution_notes'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const projects = rackbuilder.table('projects', {
  id: uuid('id').primaryKey().defaultRandom(),
  revision: integer('revision').notNull().default(1),
  name: text('name').notNull(),
  clientName: text('client_name').notNull(),
  jobAddress: text('job_address').notNull(),
  dtoolsProjectNumber: text('dtools_project_number'),
  notes: text('notes').notNull().default(''),
  /** The 4-state status is no longer shown (D-42); kept for the data. "Locked for install" replaces approval. */
  status: text('status', { enum: ['preliminary', 'design', 'approved', 'as-built'] }).notNull().default('preliminary'),
  archived: boolean('archived').notNull().default(false),
  /** D-42: a rack belongs to a job (core.projects). Linked automatically by D-Tools number, else client + address. */
  coreProjectId: uuid('core_project_id').references(() => coreProjects.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index('rackbuilder_projects_core_project_idx').on(t.coreProjectId)]);

export const projectRacks = rackbuilder.table('project_racks', {
  id: uuid('id').primaryKey().defaultRandom(),
  projectId: uuid('project_id').notNull().references(() => projects.id),
  currentVersion: integer('current_version').notNull().default(1),
  approvedVersion: integer('approved_version'),
});

export const rackVersions = rackbuilder.table('rack_versions', {
  id: uuid('id').primaryKey().defaultRandom(),
  rackId: uuid('rack_id').notNull().references(() => projectRacks.id),
  version: integer('version').notNull(),
  doc: jsonb('doc').notNull(),
  deviceSnapshots: jsonb('device_snapshots').notNull(),
  totals: jsonb('totals').notNull(),
  findings: jsonb('findings').notNull(),
  unverifiedDraft: boolean('unverified_draft').notNull(),
  source: text('source', { enum: ['person', 'ai'] }).notNull().default('person'),
  actorId: uuid('actor_id').references(() => users.id),
  wiring: jsonb('wiring').$type<import('../rack-wiring').WiringPlan>(),
  actorEmail: text('actor_email').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  approvedAt: timestamp('approved_at', { withTimezone: true }),
  approvedById: uuid('approved_by_id').references(() => users.id),
}, (t) => [uniqueIndex('rack_versions_rack_version_unique').on(t.rackId, t.version)]);

export const changeNotifications = rackbuilder.table('change_notifications', {
  id: uuid('id').primaryKey().defaultRandom(),
  projectId: uuid('project_id').notNull().references(() => projects.id),
  rackId: uuid('rack_id').notNull().references(() => projectRacks.id),
  version: integer('version').notNull(),
  approvedVersion: integer('approved_version').notNull(),
  actorId: uuid('actor_id').notNull().references(() => users.id),
  actorEmail: text('actor_email').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  readAt: timestamp('read_at', { withTimezone: true }),
});

export const assets = rackbuilder.table('assets', {
  id: uuid('id').primaryKey().defaultRandom(),
  ownerId: uuid('owner_id').notNull().references(() => users.id),
  name: text('name').notNull(),
  size: integer('size').notNull(),
  contentType: text('content_type').notNull(),
  /** Storage key in ProTech OS file storage (Vercel Blob / local); was the Replit object path. */
  objectPath: text('object_path').notNull(),
  status: text('status', { enum: ['pending', 'ready'] }).notNull().default('pending'),
  sourceUrl: text('source_url'),
  shared: boolean('shared').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const proposalImports = rackbuilder.table('proposal_imports', {
  id: uuid('id').primaryKey().defaultRandom(),
  ownerId: uuid('owner_id').notNull().references(() => users.id),
  projectId: uuid('project_id').notNull().references(() => projects.id),
  assetId: uuid('asset_id').references(() => assets.id),
  rows: jsonb('rows').notNull(),
  headers: jsonb('headers').$type<string[]>().notNull().default([]),
  warnings: jsonb('warnings').notNull(),
  planRevision: integer('plan_revision').notNull().default(0),
  doc: jsonb('doc'),
  unplaced: jsonb('unplaced').notNull().default([]),
  snapshots: jsonb('snapshots'),
  rackId: uuid('rack_id').references(() => projectRacks.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex('proposal_import_asset_project_owner').on(t.assetId, t.projectId, t.ownerId)]);

export const proposalMappingPresets = rackbuilder.table('proposal_mapping_presets', {
  id: uuid('id').primaryKey().defaultRandom(),
  ownerId: uuid('owner_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  mapping: jsonb('mapping').$type<ImportColumnMapping>().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex('proposal_mapping_presets_owner_name').on(t.ownerId, t.name)]);

export const proposalImportComparisons = rackbuilder.table('proposal_import_comparisons', {
  id: uuid('id').primaryKey().defaultRandom(),
  sourceImportId: uuid('source_import_id').notNull().references(() => proposalImports.id),
  candidateImportId: uuid('candidate_import_id').notNull().references(() => proposalImports.id),
  status: text('status', { enum: ['pending', 'resolved'] }).notNull().default('pending'),
  decisions: jsonb('decisions').$type<{ rowId: string; sourceRowId: string | null }[] | null>(),
  confirmedRows: jsonb('confirmed_rows').$type<ComparisonRowSnapshot[] | null>(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex('proposal_import_comparisons_candidate').on(t.candidateImportId)]);

export const dtoolsCloudImports = rackbuilder.table('dtools_cloud_imports', {
  importId: uuid('import_id').primaryKey().references(() => proposalImports.id),
  projectId: uuid('project_id').notNull().references(() => projects.id),
  cloudProjectId: uuid('cloud_project_id').notNull(),
  fingerprint: text('fingerprint').notNull(),
  modifiedDate: text('modified_date'),
}, (t) => [uniqueIndex('dtools_cloud_revision_unique').on(t.projectId, t.cloudProjectId, t.fingerprint)]);

export const artworkJobs = rackbuilder.table('artwork_jobs', {
  id: uuid('id').primaryKey().defaultRandom(),
  ownerId: uuid('owner_id').notNull().references(() => users.id),
  deviceId: uuid('device_id').notNull().references(() => devices.id),
  assetId: uuid('asset_id').notNull().references(() => assets.id),
  requestKey: uuid('request_key').notNull(),
  status: text('status', { enum: ['pending', 'running', 'succeeded', 'failed'] }).notNull().default('pending'),
  accepted: boolean('accepted').notNull().default(false),
  error: text('error'),
  outputAssetId: uuid('output_asset_id').references(() => assets.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex('artwork_job_request_owner').on(t.ownerId, t.requestKey)]);

export const aiUsage = rackbuilder.table('ai_usage', {
  id: uuid('id').primaryKey().defaultRandom(),
  ownerId: uuid('owner_id').notNull().references(() => users.id),
  kind: text('kind').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const rackStandards = rackbuilder.table('rack_standards', {
  id: uuid('id').primaryKey(),
  revision: integer('revision').notNull().default(1),
  ventilationGapU: integer('ventilation_gap_u').notNull().default(1),
  reservedU: jsonb('reserved_u').$type<number[]>().notNull().default([]),
  groupOrder: jsonb('group_order').$type<string[]>().notNull().default([]),
  heavyLow: boolean('heavy_low').notNull().default(true),
  /** D-42: the "heavy gear low" check's single threshold (lb). With ventilation_gap_u, the only two rack settings. */
  placementRules: jsonb('placement_rules').$type<Partial<import('../rackbuilder-rules').RackSettings>>().notNull().default({}),
  heavyThresholdLb: doublePrecision('heavy_threshold_lb').notNull().default(30),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const rackTemplates = rackbuilder.table('rack_templates', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  archived: boolean('archived').notNull().default(false),
  doc: jsonb('doc').notNull(),
  deviceSnapshots: jsonb('device_snapshots'),
  createdById: uuid('created_by_id').notNull().references(() => users.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const rackLayoutPlans = rackbuilder.table('rack_layout_plans', {
  id: uuid('id').primaryKey().defaultRandom(),
  ownerId: uuid('owner_id').notNull().references(() => users.id),
  projectId: uuid('project_id').references(() => projects.id),
  rackId: uuid('rack_id').references(() => projectRacks.id),
  baseVersion: integer('base_version'),
  sourceVersionId: uuid('source_version_id').references(() => rackVersions.id),
  sourceSnapshots: jsonb('source_snapshots').notNull().default([]),
  doc: jsonb('doc').notNull(),
  unplaced: jsonb('unplaced').$type<LayoutTrayItem[]>().notNull(),
  source: text('source', { enum: ['person', 'ai'] }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  acceptedAt: timestamp('accepted_at', { withTimezone: true }),
});

export const deviceEvidence = rackbuilder.table('device_evidence', {
  id: uuid('id').primaryKey().defaultRandom(),
  deviceId: uuid('device_id').notNull().references(() => devices.id),
  actorId: uuid('actor_id').notNull().references(() => users.id),
  sourceUrl: text('source_url').notNull(),
  checkedAt: timestamp('checked_at', { withTimezone: true }).notNull(),
  notes: text('notes').notNull().default(''),
  verified: boolean('verified').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const draftRequests = rackbuilder.table('draft_requests', {
  listId: text('list_id').primaryKey(),
  jobId: uuid('job_id').references(() => coreProjects.id, { onDelete: 'cascade' }),
  queuedAt: timestamp('queued_at', { withTimezone: true }).notNull().defaultNow(),
  nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
  attempts: integer('attempts').notNull().default(0),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
  result: text('result'),
});

// An immutable snapshot on every edit, including lock and unlock, keeps old plan references stable.
export const mediaBoxes = rackbuilder.table('media_boxes', {
  id: uuid('id').primaryKey().defaultRandom(),
  jobId: uuid('job_id').notNull().references(() => coreProjects.id),
  version: integer('version').notNull().default(1),
  lockedBy: uuid('locked_by').references(() => users.id),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [index('media_boxes_job').on(t.jobId, t.updatedAt)]);

export const mediaBoxVersions = rackbuilder.table('media_box_versions', {
  boxId: uuid('box_id').notNull().references(() => mediaBoxes.id),
  version: integer('version').notNull(),
  name: text('name').notNull(),
  doc: jsonb('doc').notNull().$type<import('../media-box').MediaBoxDoc>(),
  action: text('action').notNull().$type<import('../media-box-api').MediaBoxHistory['action']>(),
  createdBy: uuid('created_by').notNull().references(() => users.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [primaryKey({ columns: [t.boxId, t.version] })]);
