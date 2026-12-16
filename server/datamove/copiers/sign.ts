// ProTech Sign → sign schema (docs/features/sign.md, "Data" and "ProTech OS status").
// The app's SQL migrations are not in its snapshot, so its schema was rebuilt from the SQL in its code
// (tests/server/datamove/fixtures/sign-schema.sql lists the assumptions); the columns check compares it with
// production at the rehearsal. Ben, 2026-12-09: production holds test documents only, no real contracts.
//
// Renames: sign_<table> → sign.<table>; *_path (Replit object paths) → *_key (ProTech OS storage keys
// "sign/agreements/<file>", the key format ProTech OS itself uses; the files come from the export bundle).
// Hashes, audit events (with their sequence) and link/code hashes are copied unchanged, so the hash chain
// verifies in ProTech OS. Not copied: sign_documents.origin (links are built from APP_URL, A-SGN-17), the
// email payloads (encrypted with the Replit app's SESSION_SECRET, which ProTech OS does not have), one-time
// upload sessions and rate-limit counters.
import { signAudit, signContacts, signDocuments, signEmailAttempts, signEmailJobs, signFields, signRecipients, signSettings, signTemplates } from '@shared/schema';
import { pick, type Copier, type Row } from '../types';
import { asUtc, storageKey, utcColumns } from './common';

const key = (p: unknown) => storageKey(p as string | null, 'sign');
/** A signature or initials value is the storage path of its PNG; other values are typed text. */
const fieldValue = (v: unknown) => (typeof v === 'string' && v.startsWith('/objects/') ? key(v) : v);

export const QUEUED_NOTE = 'Not sent before the move to ProTech OS (its message stays encrypted in the Replit app).';
const CREATED = ['Document uploaded', 'Document duplicated', 'Draft created from template'];

const DOCUMENT_COLUMNS = [
  'id', 'title', 'status', 'original_path', 'original_hash', 'prepared_path', 'prepared_hash', 'final_path', 'final_hash', 'certificate_path',
  'page_count', 'sequential', 'message', 'expiration_days', 'expires_at', 'sent_at', 'completed_at', 'last_reminder_at', 'version', 'created_at', 'updated_at',
];
const RECIPIENT_COLUMNS = ['id', 'document_id', 'name', 'email', 'role', 'signing_order', 'require_code', 'status', 'viewed_at', 'signed_at', 'token_hash', 'code_hash', 'code_expires', 'code_attempts'];
const AUDIT_COLUMNS = ['id', 'sequence', 'document_id', 'document_title', 'action', 'actor', 'detail', 'ip', 'user_agent', 'version', 'created_at', 'previous_hash', 'event_hash'];
const JOB_COLUMNS = ['id', 'document_id', 'kind', 'recipient', 'status', 'attempts', 'next_attempt', 'provider_id', 'last_error', 'created_at', 'updated_at'];

type Client = { name: string; email: string };

const ATTEMPT_COLUMNS = ['id', 'job_id', 'attempt', 'http_status', 'outcome'];

export const signCopier: Copier = {
  key: 'sign',
  label: 'Sign',
  envVar: 'SRC_SIGN_DATABASE_URL',
  ignoredTables: {
    sign_uploads: 'One-time upload sessions (used within an hour by the Clerk user who made them); ProTech OS makes its own.',
    sign_rate_limits: 'Per-minute rate-limit counters for the signing pages.',
  },
  steps: [
    {
      key: 'documents',
      label: 'Agreements',
      source: { table: 'sign_documents', key: 'id', columns: DOCUMENT_COLUMNS, ignore: { origin: 'The site address used in links; ProTech OS builds links from APP_URL (A-SGN-17).' } },
      target: signDocuments,
      async prepare(ctx) {
        ctx.state.utc = await utcColumns(ctx, 'sign_documents');
        // Plan §2: a sent agreement is linked to the customer its "Client" recipient matches (as ProTech OS does on send).
        const clients = new Map<string, Client[]>();
        for (const r of await ctx.source.query<Client & { document_id: string }>(
          `select document_id::text, name, email from sign_recipients where role = 'Client' and email not like '%@invalid.local' order by signing_order, id`,
        )) {
          clients.set(r.document_id, [...(clients.get(r.document_id) ?? []), r]);
        }
        ctx.state.clients = clients;
        // Who made each agreement: the actor of its first "uploaded / duplicated / created from template" event.
        const creators = new Map<string, string>();
        for (const r of await ctx.source.query<{ document_id: string; actor: string }>(
          `select distinct on (document_id) document_id::text, actor from sign_audit where action = any($1) order by document_id, sequence`,
          [CREATED],
        )) {
          creators.set(r.document_id, r.actor);
        }
        ctx.state.creators = creators;
      },
      async transform(row, ctx) {
        const d = asUtc(row, ctx.state.utc as Set<string>);
        const id = String(d.id);
        let customerId: string | null = null;
        if (d.status !== 'Draft') {
          for (const c of (ctx.state.clients as Map<string, Client[]>).get(id) ?? []) {
            customerId = await ctx.customer(
              { email: c.email, name: c.name },
              { key: `sign client ${c.email.toLowerCase()}`, label: `${c.name || c.email} (${c.email})`, what: 'Sign agreements', ref: `sign_documents ${id}` },
            );
            if (customerId) break;
          }
        }
        const creator = (ctx.state.creators as Map<string, string>).get(id);
        return {
          ...pick(d, ['id', 'title', 'status', 'original_hash', 'prepared_hash', 'final_hash', 'page_count', 'sequential', 'message', 'expiration_days', 'expires_at', 'sent_at', 'completed_at', 'last_reminder_at', 'version', 'created_at', 'updated_at']),
          original_key: key(d.original_path),
          prepared_key: key(d.prepared_path),
          final_key: key(d.final_path),
          certificate_key: key(d.certificate_path),
          customer_id: customerId,
          created_by_id: creator ? ctx.person(creator, { name: creator, what: 'Sign agreements (who made them)', ref: `sign_documents ${id}` }) : null,
        };
      },
    },
    {
      key: 'recipients',
      label: 'Recipients',
      source: { table: 'sign_recipients', key: 'id', columns: RECIPIENT_COLUMNS },
      target: signRecipients,
      async prepare(ctx) {
        ctx.state.utc = await utcColumns(ctx, 'sign_recipients');
      },
      transform: (row, ctx) => pick(asUtc(row, ctx.state.utc as Set<string>), RECIPIENT_COLUMNS),
    },
    {
      key: 'fields',
      label: 'Fields and values',
      source: { table: 'sign_fields', key: 'id', columns: ['id', 'document_id', 'recipient_id', 'data', 'value'] },
      target: signFields,
      transform: (row) => ({ ...pick(row, ['id', 'document_id', 'recipient_id', 'data']), value: fieldValue(row.value) }),
    },
    {
      key: 'audit',
      label: 'Audit trail',
      source: { table: 'sign_audit', key: 'id', columns: AUDIT_COLUMNS },
      target: signAudit,
      // The chain is ordered by sequence: new ProTech OS events must come after the copied ones.
      serialColumns: ['sequence'],
      async prepare(ctx) {
        ctx.state.utc = await utcColumns(ctx, 'sign_audit');
      },
      transform: (row, ctx) => pick(asUtc(row, ctx.state.utc as Set<string>), AUDIT_COLUMNS),
    },
    {
      key: 'templates',
      label: 'Templates',
      source: { table: 'sign_templates', key: 'id', columns: ['id', 'name', 'category', 'data', 'created_at'] },
      target: signTemplates,
      async prepare(ctx) {
        ctx.state.utc = await utcColumns(ctx, 'sign_templates');
      },
      transform(row, ctx) {
        const t = asUtc(row, ctx.state.utc as Set<string>);
        // The template keeps the source document's files: originalPath/preparedPath become ProTech OS keys.
        const { originalPath, preparedPath, ...rest } = (t.data ?? {}) as Row;
        return { ...pick(t, ['id', 'name', 'category', 'created_at']), data: { ...rest, originalKey: key(originalPath), preparedKey: key(preparedPath) } };
      },
    },
    {
      key: 'contacts',
      label: 'Contacts',
      source: { table: 'sign_contacts', key: 'id', columns: ['id', 'name', 'email', 'role', 'company'] },
      target: signContacts,
      transform: (row) => pick(row, ['id', 'name', 'email', 'role', 'company']),
    },
    {
      key: 'settings',
      label: 'Settings',
      source: { table: 'sign_settings', key: 'id', columns: ['id', 'data'] },
      target: signSettings,
      transform: (row) => pick(row, ['id', 'data']),
    },
    {
      key: 'email_jobs',
      label: 'Email log',
      source: {
        table: 'sign_email_jobs',
        key: 'id',
        columns: JOB_COLUMNS,
        ignore: { payload: 'Encrypted with the Replit app’s SESSION_SECRET (ProTech OS cannot read it); cleared once sent.' },
      },
      target: signEmailJobs,
      async prepare(ctx) {
        ctx.state.utc = await utcColumns(ctx, 'sign_email_jobs');
      },
      transform(row, ctx) {
        const j = pick(asUtc(row, ctx.state.utc as Set<string>), JOB_COLUMNS);
        // A job still queued has no readable message in ProTech OS: it is kept as cancelled (a new link or
        // reminder from ProTech OS sends a fresh email), so nothing is sent from the old queue.
        return j.status === 'Queued' ? { ...j, status: 'Cancelled', last_error: QUEUED_NOTE } : j;
      },
    },
    {
      key: 'email_attempts',
      label: 'Email delivery attempts',
      // created_at is in production but not in the app's code (rehearsal, Dec 11): copied when present.
      source: { table: 'sign_email_attempts', key: 'id', columns: ATTEMPT_COLUMNS, optionalColumns: ['created_at'] },
      target: signEmailAttempts,
      async prepare(ctx) {
        ctx.state.utc = await utcColumns(ctx, 'sign_email_attempts');
      },
      transform(row, ctx) {
        const a = pick(asUtc(row, ctx.state.utc as Set<string>), ATTEMPT_COLUMNS);
        return row.created_at == null ? a : { ...a, created_at: asUtc(row, ctx.state.utc as Set<string>).created_at };
      },
    },
  ],
};
