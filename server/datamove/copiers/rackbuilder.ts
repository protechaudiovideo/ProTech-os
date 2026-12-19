// Rack Builder → rackbuilder schema (docs/features/rack-builder.md, "ProTech OS status"). Same table and column
// names (the app's lib/db/src/schema); made from the schema files and the feature file only. Ids are kept: rack
// documents, snapshots and trays refer to devices and assets by id inside their JSON.
//
// People: every owner/actor column pointed at the app's own `users` (Clerk); it now points at the ProTech OS user
// with the same email. A row whose required person has no ProTech OS user is skipped and the person is listed
// (add them, even as inactive, and run again); rows that hang off a skipped row are skipped with the reason.
// approved_by_id is optional: an unmatched approver is left empty and listed.
//
// Files: assets.object_path becomes the ProTech OS storage key "rackbuilder/<Replit object path without
// /objects/>"; the export bundle import writes each Replit object to that key (docs/phase-6-plan.md "Files").
// Artwork URLs inside devices and snapshots keep /api/assets/<id>/content, which ProTech OS accepts.
//
// Seeded rows: ProTech OS inserts the starter devices (RCK-069) and the standards row (fixed id) on first use.
// Production has the same starters under other ids, so a seeded starter takes the production device's id and is
// replaced (`seeded`); the standards row has the same id (`replaceSeeded`).
import {
  aiUsage, artworkJobs, assets, changeNotifications, deviceEvidence, deviceRequests, devices, dtoolsCloudImports, favorites, projectRacks, projects,
  proposalImportComparisons, proposalImports, proposalMappingPresets, rackLayoutPlans, rackStandards, rackTemplates, rackVersions,
} from '@shared/schema/rackbuilder';
import { keyCols, keyText } from '../keys';
import { loadSourceUsers, type SourceUser } from '../matching';
import { ident } from '../source';
import { pick, skip, type Copier, type CopyStep, type Row, type StepContext } from '../types';
import { hasPerson, personFor, storageKey } from './common';

export const NO_PERSON = 'person has no ProTech OS user';
export const parentNotCopied = (what: string) => `its ${what} was not copied`;

const DEVICE_COLUMNS = [
  'id', 'manufacturer', 'model', 'category', 'ru', 'width', 'depth_in', 'weight_lb', 'watts', 'btu_override', 'poe_draw_w', 'poe_budget_w', 'network_ports',
  'power_capacity_w', 'outlet_count', 'rack_mountable', 'required_rack_kit', 'msrp', 'dealer_cost', 'product_url', 'artwork_url', 'artwork_provenance', 'notes',
  'verified', 'aliases', 'archived', 'created_at', 'updated_at',
];

type Users = Map<string, SourceUser>;
const usersOf = (ctx: StepContext) => ctx.state.users as Users;

async function loadUsers(ctx: StepContext) {
  ctx.state.users = await loadSourceUsers(ctx.source, { table: 'users', id: 'id', email: 'email', name: [] });
}

/** Ids of source rows whose required person has a ProTech OS user (so the copy wrote them). */
async function copiedIds(ctx: StepContext, table: string, personCol: string, also?: { cols: string[]; ok: (r: Row) => boolean }): Promise<Set<string>> {
  const cols = ['id', personCol, ...(also?.cols ?? [])].map(ident).join(', ');
  const rows = await ctx.source.query(`select ${cols} from public.${ident(table)}`);
  return new Set(rows.filter((r) => hasPerson(ctx, usersOf(ctx), r[personCol]) && (!also || also.ok(r))).map((r) => String(r.id)));
}

const copiedAssets = (ctx: StepContext) => copiedIds(ctx, 'assets', 'owner_id');
async function copiedImports(ctx: StepContext) {
  const a = await copiedAssets(ctx);
  return copiedIds(ctx, 'proposal_imports', 'owner_id', { cols: ['asset_id'], ok: (r) => r.asset_id === null || a.has(String(r.asset_id)) });
}

/** A step whose rows need one person (column `col`), with the other columns copied as they are. */
function owned(step: Omit<CopyStep, 'transform' | 'prepare'>, col: string, what: string, more?: {
  prepare?: (ctx: StepContext) => Promise<void>;
  check?: (row: Row, ctx: StepContext) => string | null;
  /** Further changes to the copied row. */
  map?: (out: Row) => Row;
}): CopyStep {
  const cols = step.source.columns;
  return {
    ...step,
    async prepare(ctx) {
      await loadUsers(ctx);
      await more?.prepare?.(ctx);
    },
    transform(row, ctx) {
      const why = more?.check?.(row, ctx);
      if (why) return skip(why);
      const person = personFor(ctx, usersOf(ctx), row[col], what, `${step.source.table} ${keyText(row, keyCols(step.source.key))}`, 'Rack Builder');
      if (!person) return skip(NO_PERSON);
      const out = { ...pick(row, cols), [col]: person };
      return more?.map ? more.map(out) : out;
    },
  };
}

const inSet = (key: string, col: string, what: string) => (row: Row, ctx: StepContext) =>
  row[col] !== null && row[col] !== undefined && !(ctx.state[key] as Set<string>).has(String(row[col])) ? parentNotCopied(what) : null;

export const rackbuilderCopier: Copier = {
  key: 'rackbuilder',
  label: 'Rack Builder',
  envVar: 'SRC_RACKBUILDER_DATABASE_URL',
  ignoredTables: {
    users: 'Logins (Clerk): ProTech OS login and roles replace them (D-07). Read only to match people by email.',
  },
  steps: [
    {
      key: 'devices',
      label: 'Equipment library',
      source: { table: 'devices', key: 'id', columns: DEVICE_COLUMNS },
      target: devices,
      seeded: { match: ['manufacturer', 'model'], where: `verified = false and not archived and updated_at = created_at and (notes like 'Unverified starter reference;%' or notes like 'Rack planning reference.%')` },
      money: [
        { label: 'MSRP', source: 'msrp', target: 'msrp' },
        { label: 'Dealer cost', source: 'dealer_cost', target: 'dealer_cost' },
      ],
      transform: (row) => pick(row, DEVICE_COLUMNS),
    },
    {
      key: 'projects',
      label: 'Projects',
      source: {
        table: 'projects',
        key: 'id',
        columns: ['id', 'revision', 'name', 'client_name', 'job_address', 'dtools_project_number', 'notes', 'status', 'archived', 'created_at', 'updated_at'],
      },
      target: projects,
      transform: (row) => pick(row, ['id', 'revision', 'name', 'client_name', 'job_address', 'dtools_project_number', 'notes', 'status', 'archived', 'created_at', 'updated_at']),
    },
    {
      key: 'project_racks',
      label: 'Racks',
      source: { table: 'project_racks', key: 'id', columns: ['id', 'project_id', 'current_version', 'approved_version'] },
      target: projectRacks,
      transform: (row) => pick(row, ['id', 'project_id', 'current_version', 'approved_version']),
    },
    {
      key: 'rack_versions',
      label: 'Rack versions',
      source: {
        table: 'rack_versions',
        key: 'id',
        columns: ['id', 'rack_id', 'version', 'doc', 'device_snapshots', 'totals', 'findings', 'unverified_draft', 'source', 'actor_id', 'actor_email', 'created_at', 'approved_at', 'approved_by_id'],
      },
      target: rackVersions,
      prepare: loadUsers,
      transform(row, ctx) {
        const ref = `rack_versions ${row.id}`;
        const actor = personFor(ctx, usersOf(ctx), row.actor_id, 'Rack Builder rack versions', ref, 'Rack Builder');
        if (!actor) return skip(NO_PERSON);
        return {
          ...pick(row, ['id', 'rack_id', 'version', 'doc', 'device_snapshots', 'totals', 'findings', 'unverified_draft', 'source', 'actor_email', 'created_at', 'approved_at']),
          actor_id: actor,
          approved_by_id: personFor(ctx, usersOf(ctx), row.approved_by_id, 'Rack Builder approvals (left empty)', ref, 'Rack Builder'),
        };
      },
    },
    owned(
      { key: 'change_notifications', label: 'Alerts', target: changeNotifications, source: { table: 'change_notifications', key: 'id', columns: ['id', 'project_id', 'rack_id', 'version', 'approved_version', 'actor_id', 'actor_email', 'created_at', 'read_at'] } },
      'actor_id',
      'Rack Builder alerts',
    ),
    owned(
      { key: 'device_requests', label: 'Device requests', target: deviceRequests, source: { table: 'device_requests', key: 'id', columns: ['id', 'user_id', 'name', 'ru', 'notes', 'status', 'device_id', 'resolution_notes', 'created_at'] } },
      'user_id',
      'Rack Builder device requests',
    ),
    owned(
      { key: 'device_evidence', label: 'Device verification records', target: deviceEvidence, source: { table: 'device_evidence', key: 'id', columns: ['id', 'device_id', 'actor_id', 'source_url', 'checked_at', 'notes', 'verified', 'created_at'] } },
      'actor_id',
      'Rack Builder verification records',
    ),
    owned(
      { key: 'assets', label: 'File records', target: assets, source: { table: 'assets', key: 'id', columns: ['id', 'owner_id', 'name', 'size', 'content_type', 'object_path', 'status', 'source_url', 'shared', 'created_at'] } },
      'owner_id',
      'Rack Builder files',
      { map: (out) => ({ ...out, object_path: storageKey(out.object_path as string, 'rackbuilder') }) },
    ),
    owned(
      {
        key: 'proposal_imports',
        label: 'Proposal imports',
        target: proposalImports,
        source: { table: 'proposal_imports', key: 'id', columns: ['id', 'owner_id', 'project_id', 'asset_id', 'rows', 'headers', 'warnings', 'plan_revision', 'doc', 'unplaced', 'snapshots', 'rack_id', 'created_at'] },
      },
      'owner_id',
      'Rack Builder proposal imports',
      { prepare: async (ctx) => void (ctx.state.assets = await copiedAssets(ctx)), check: inSet('assets', 'asset_id', 'file') },
    ),
    owned(
      { key: 'proposal_mapping_presets', label: 'Import column mappings', target: proposalMappingPresets, source: { table: 'proposal_mapping_presets', key: 'id', columns: ['id', 'owner_id', 'name', 'mapping', 'created_at', 'updated_at'] } },
      'owner_id',
      'Rack Builder import mappings',
    ),
    {
      key: 'proposal_import_comparisons',
      label: 'Re-import comparisons',
      source: { table: 'proposal_import_comparisons', key: 'id', columns: ['id', 'source_import_id', 'candidate_import_id', 'status', 'decisions', 'confirmed_rows', 'created_at'] },
      target: proposalImportComparisons,
      async prepare(ctx) {
        await loadUsers(ctx);
        ctx.state.imports = await copiedImports(ctx);
      },
      transform(row, ctx) {
        const why = inSet('imports', 'source_import_id', 'earlier import')(row, ctx) ?? inSet('imports', 'candidate_import_id', 'new import')(row, ctx);
        return why ? skip(why) : pick(row, ['id', 'source_import_id', 'candidate_import_id', 'status', 'decisions', 'confirmed_rows', 'created_at']);
      },
    },
    {
      key: 'dtools_cloud_imports',
      label: 'D-Tools Cloud import links',
      source: { table: 'dtools_cloud_imports', key: 'import_id', columns: ['import_id', 'project_id', 'cloud_project_id', 'fingerprint', 'modified_date'] },
      target: dtoolsCloudImports,
      targetKey: 'import_id',
      async prepare(ctx) {
        await loadUsers(ctx);
        ctx.state.imports = await copiedImports(ctx);
      },
      transform(row, ctx) {
        const why = inSet('imports', 'import_id', 'import')(row, ctx);
        return why ? skip(why) : pick(row, ['import_id', 'project_id', 'cloud_project_id', 'fingerprint', 'modified_date']);
      },
    },
    owned(
      {
        key: 'artwork_jobs',
        label: 'Artwork jobs',
        target: artworkJobs,
        source: { table: 'artwork_jobs', key: 'id', columns: ['id', 'owner_id', 'device_id', 'asset_id', 'request_key', 'status', 'accepted', 'error', 'output_asset_id', 'created_at', 'updated_at'] },
      },
      'owner_id',
      'Rack Builder artwork jobs',
      {
        prepare: async (ctx) => void (ctx.state.assets = await copiedAssets(ctx)),
        check: (row, ctx) => inSet('assets', 'asset_id', 'file')(row, ctx) ?? inSet('assets', 'output_asset_id', 'drawing')(row, ctx),
      },
    ),
    owned({ key: 'ai_usage', label: 'AI usage (rate limits)', target: aiUsage, source: { table: 'ai_usage', key: 'id', columns: ['id', 'owner_id', 'kind', 'created_at'] } }, 'owner_id', 'Rack Builder AI usage'),
    {
      key: 'rack_standards',
      label: 'Team standards',
      source: { table: 'rack_standards', key: 'id', columns: ['id', 'revision', 'ventilation_gap_u', 'reserved_u', 'group_order', 'heavy_low', 'updated_at'] },
      target: rackStandards,
      // ProTech OS inserts the default row under the app's fixed id on first read: production's replaces it.
      replaceSeeded: true,
      transform: (row) => pick(row, ['id', 'revision', 'ventilation_gap_u', 'reserved_u', 'group_order', 'heavy_low', 'updated_at']),
    },
    owned(
      { key: 'rack_templates', label: 'Rack templates', target: rackTemplates, source: { table: 'rack_templates', key: 'id', columns: ['id', 'name', 'description', 'archived', 'doc', 'device_snapshots', 'created_by_id', 'created_at', 'updated_at'] } },
      'created_by_id',
      'Rack Builder templates',
    ),
    owned(
      {
        key: 'rack_layout_plans',
        label: 'Saved layout previews',
        target: rackLayoutPlans,
        source: {
          table: 'rack_layout_plans',
          key: 'id',
          columns: ['id', 'owner_id', 'project_id', 'rack_id', 'base_version', 'source_version_id', 'source_snapshots', 'doc', 'unplaced', 'source', 'created_at', 'accepted_at'],
        },
      },
      'owner_id',
      'Rack Builder layout previews',
      {
        prepare: async (ctx) => void (ctx.state.versions = await copiedIds(ctx, 'rack_versions', 'actor_id')),
        check: inSet('versions', 'source_version_id', 'rack version'),
      },
    ),
    // Starred devices: no id column, one row per (user, device), so it is copied on that pair (a composite key).
    // The user becomes the ProTech OS user with the same email; the copy finds each row by the pair it was
    // copied under. Devices keep their ids (a seeded starter takes the production id first).
    owned(
      { key: 'favorites', label: 'Starred devices', target: favorites, source: { table: 'favorites', key: ['user_id', 'device_id'], columns: ['user_id', 'device_id'] } },
      'user_id',
      'Rack Builder favorites',
    ),
  ],
};
