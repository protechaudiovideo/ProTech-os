// Fieldline's agent tools on the one ProTech OS MCP endpoint (plan §5). Each fieldline_<name> tool becomes
// proposals_<name>; read tools need proposals:read, write tools proposals:write, and the token's user needs
// Proposals view or edit. The tools themselves are Fieldline's, unchanged, with their own boundaries
// (no presenting, approving, sending, charging or price changes).
import { z, type ZodObject, type ZodRawShape } from 'zod';
import { AppError } from './http/errors';
import { conflict, HttpError } from '../lib/http';
import { registerTool } from '../platform/mcp';
import { AGENT_TOOLS, callAgentTool } from './services/agentTools';
import { proposalsContext } from './index';
import { ensureTenant, PROTECH_TENANT } from './services/tenants';
import type { Principal } from './context';
import { getAcceptedPaymentSchedule } from './os/accepted';
import { changeOrderProposalLinks, rulesFor } from './os/actions';
import { getPublicationDetail, listPublications, type PublicationSummary } from './services/publications';
import { readHandoff } from './os/handoff';
import { storedSharingStatus } from './os/client-link';

export const toolName = (fieldlineName: string) => fieldlineName.replace(/^fieldline_/, 'proposals_');

for (const tool of AGENT_TOOLS) {
  registerTool({
    name: toolName(tool.name),
    module: 'proposals',
    access: tool.annotations.readOnlyHint ? 'read' : 'write',
    description: tool.description,
    input: (tool.input as unknown as ZodObject<ZodRawShape>).shape,
    async handler(args, { principal: p }) {
      const ctx = proposalsContext();
      const tenantId = await ensureTenant(ctx, { companyName: 'ProTech Audio & Video' });
      const principal: Principal = { userId: p.userId, tenantId, displayName: p.name, email: p.email, via: p.via === 'token' ? 'token' : 'session', scopes: ['agent'], tokenId: p.tokenName };
      try {
        return await callAgentTool(ctx, principal, tool.name, args);
      } catch (error) {
        if (error instanceof AppError && error.code === 'quote_protected') throw conflict(error.message, error.code);
        throw error;
      }
    },
  });
}

// ProTech OS additions (plan 5.9): what GrokBot and the invoicing work read about ProTech OS proposals.
registerTool({
  name: 'proposals_payment_schedule',
  module: 'proposals',
  access: 'read',
  description: 'The accepted ProTech OS proposal of a job (CRM project id): total and payment milestones (deposit on acceptance, 40% on the first install day = equipment delivery day, completion), each with label, percent, amount in cents, due text and dueEvent. Null when the job has no accepted ProTech OS proposal (e.g. a D-Tools job). Read-only; nothing is invoiced or sent.',
  input: { jobId: z.string().uuid().describe('The CRM project (job) id') },
  async handler({ jobId }, { db }) {
    return { schedule: await getAcceptedPaymentSchedule(db, jobId) };
  },
});

// Keep status queries observational. Do not bootstrap a tenant, reconcile signatures,
// provision a job, issue links, or return approver identities or free-form audit notes.
const read = { module: 'proposals', access: 'read', strictInput: true } as const;
const recordId = z.string().min(1).max(100).regex(/^[A-Za-z0-9_:.\-]+$/);
const source = () => ({ ctx: proposalsContext(), tenantId: PROTECH_TENANT });

function snapshot(row: PublicationSummary, currentFingerprint?: string | null) {
  return {
    publicationId: row.id, quoteId: row.quoteId, quoteNumber: row.quoteNumber, quoteVersion: row.quoteVersion,
    createdAt: row.createdAt, totalCents: row.totalCents, accepted: row.accepted,
    matchesCurrent: currentFingerprint ? row.fingerprint === currentFingerprint : null,
    events: row.events.map(e => ({ kind: e.kind, at: e.createdAt })),
  };
}

async function readProposal<T>(run: () => Promise<T>): Promise<T> {
  try { return await run(); }
  catch (error) {
    if (error instanceof HttpError) throw error;
    if (error instanceof AppError) throw new HttpError(error.status, error.message, error.code);
    throw new HttpError(500, 'Unable to read proposal records.');
  }
}

registerTool({
  ...read, name: 'proposals_pricing_check',
  description: 'Check an Open proposal against current pricing rules, including crew labor, PM, mobilization, validity, discounts and payment terms. For other statuses checked=false and blockingCount=null. This check does not authorize sharing or change pricing.',
  input: { quoteId: recordId.describe('Proposal id from proposals_workspace') },
  handler: ({ quoteId }, { db }) => readProposal(async () => {
    const r = await rulesFor(db, quoteId, source());
    const checked = r.quoteStatus === 'open';
    return {
      quoteId, quoteStatus: r.quoteStatus, checked, blockingCount: checked ? r.issues.filter(i => i.blocking).length : null,
      issues: r.issues, minimumExpiry: r.minimumExpiry,
    };
  }),
});

registerTool({
  ...read, name: 'proposals_history',
  description: 'Read stored snapshots and recorded acceptance events for one proposal id from proposals_workspace. Capturing a snapshot is not proof of delivery. Use proposals_snapshot for details. Does not import historical records.',
  input: { quoteId: recordId },
  handler: ({ quoteId }) => readProposal(async () => {
    const { ctx, tenantId } = source();
    const result = await listPublications(ctx, tenantId, quoteId);
    return {
      quoteId, quoteStatus: result.quoteStatus, revision: result.revision,
      publications: result.publications.map(p => snapshot(p, result.current?.fingerprint)),
    };
  }),
});

registerTool({
  ...read, name: 'proposals_snapshot',
  description: 'Read a saved snapshot’s recorded acceptance method and dates, proposal status, frozen totals and project id. matchesCurrent=null means comparison unavailable. Does not record approval or sign.',
  input: { publicationId: recordId },
  handler: ({ publicationId }) => readProposal(async () => {
    const { ctx, tenantId } = source();
    const p = await getPublicationDetail(ctx, tenantId, publicationId);
    const { equipmentCents, allowanceCents, laborCents, taxCents, discountCents, adjustmentCents } = p.document.totals;
    return {
      ...snapshot(p, p.currentFingerprint), quoteStatus: p.quoteStatus, projectId: p.projectId,
      includedItemCount: p.document.includedItemCount, equipmentCents, allowanceCents, laborCents, taxCents, discountCents, adjustmentCents,
    };
  }),
});

registerTool({
  ...read, name: 'proposals_sharing_status',
  description: 'Inspect stored sharing dates and signature-request statuses only. No signature refresh, link creation or sending. Verify actual recorded acceptance with proposals_history.',
  input: { quoteId: recordId },
  handler: ({ quoteId }) => readProposal(async () => {
    const { ctx, tenantId } = source();
    const row = await ctx.db.prepare('SELECT id FROM quotes WHERE tenant_id = ? AND id = ?').get(tenantId, quoteId);
    if (!row) throw new HttpError(404, 'Proposal not found.');
    const result = await storedSharingStatus(ctx, tenantId, quoteId);
    return { quoteId, shared: result.shared.map(({ publicationId, sharedAt, signature }) => ({ publicationId, sharedAt, signature })) };
  }),
});

registerTool({
  ...read, name: 'proposals_handoff',
  description: 'Inspect the existing handoff for a Proposals project id from proposals_workspace or proposals_snapshot. Returns CRM job id, materials project id, equipment count and milestone count. Use materialsProjectId with projects_get_technician_checklist to inspect draft work and release status with Projects access. Null means no handoff found. Does not create or bill anything.',
  input: { projectId: recordId },
  handler: ({ projectId }) => readProposal(async () => {
    const { ctx, tenantId } = source();
    const h = await readHandoff(ctx, tenantId, projectId);
    return { projectId, handoff: h ? {
      coreProjectId: h.coreProjectId, materialsProjectId: h.materialsProjectId, equipmentLines: h.equipmentLines,
      milestoneCount: h.milestones.length, method: h.method, createdAt: h.createdAt,
    } : null };
  }),
});

registerTool({
  ...read, name: 'proposals_change_order_links',
  description: 'List existing change-order and quote IDs linked to a CRM job id, such as coreProjectId from proposals_handoff. Does not create a proposal or change order.',
  input: { jobId: z.string().uuid() },
  handler: ({ jobId }) => readProposal(async () => ({
    jobId, links: (await changeOrderProposalLinks(jobId, source())).map(({ changeOrderId, kind, refId }) => ({ changeOrderId, kind, refId })),
  })),
});
