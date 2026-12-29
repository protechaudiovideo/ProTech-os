import { z } from 'zod';
import { CONSTRUCTION_TYPES, LIMITS, OPPORTUNITY_STAGES } from './constants';
import { LIBRARY_KINDS, libraryItemInputSchema } from './proposalLibrary';
import {
  centsSchema,
  clientInputSchema,
  companySchema,
  httpsUrlSchema,
  idSchema,
  name,
  optionalDateOnly,
  productInputSchema,
  projectStatusSchema,
  quoteContentPatchSchema,
  text,
} from './schemas';

/**
 * Shared workspace command contract. The browser, REST clients and internal
 * services submit these to POST /api/workspace as { command, revision, requestId? }.
 * Presented/Accepted transitions are deliberately NOT available here: they go
 * through the publication service (POST /api/proposals, /api/proposals/{id}/accept).
 */
export const workspaceCommandSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('client.save'), client: clientInputSchema }),
  z.object({ type: z.literal('product.save'), product: productInputSchema }),
  z.object({
    type: z.literal('product.source'), id: idSchema, updatedAt: z.string().min(1).max(64),
    supplier: text(LIMITS.name), sourceUrl: httpsUrlSchema.optional(),
  }).strict(),
  z.object({ type: z.literal('product.active'), id: idSchema, updatedAt: z.string().min(1).max(64), isActive: z.boolean() }).strict(),
  z.object({ type: z.literal('product.remove'), id: idSchema, updatedAt: z.string().min(1).max(64) }),
  z.object({
    type: z.literal('opportunity.create'),
    clientId: idSchema,
    name: name(),
    budgetCents: centsSchema.max(LIMITS.contractCentsMax).default(0),
    targetDate: optionalDateOnly.default(''),
    notes: text(LIMITS.notes).default(''),
    stage: z.enum(['new', 'discovery']).default('new'),
  }),
  z.object({
    type: z.literal('opportunity.update'),
    opportunityId: idSchema,
    name: name().optional(),
    clientId: idSchema.optional(),
    budgetCents: z.int().min(0).max(LIMITS.contractCentsMax).optional(),
    targetDate: optionalDateOnly.optional(),
    notes: text(LIMITS.notes).optional(),
  }),
  z.object({
    type: z.literal('opportunity.stage'),
    opportunityId: idSchema,
    stage: z.enum(OPPORTUNITY_STAGES),
  }),
  z.object({ type: z.literal('quote.create'), opportunityId: idSchema, title: name().optional(), constructionType: z.enum(CONSTRUCTION_TYPES).optional() }),
  z.object({
    type: z.literal('quote.save'),
    quoteId: idSchema,
    patch: quoteContentPatchSchema.extend({ expiresOn: optionalDateOnly.optional() }),
  }),
  z.object({ type: z.literal('quote.createFromTemplate'), opportunityId: idSchema, templateId: idSchema }),
  z.object({
    type: z.literal('template.save'),
    templateId: idSchema.optional(),
    quoteId: idSchema,
    name: name(),
    description: text(LIMITS.description).default(''),
  }),
  z.object({
    type: z.literal('quote.from-transcript'),
    transcriptId: idSchema,
    /** Indexes into the saved analysis' proposedItems that the owner chose to include. */
    selectedItems: z.array(z.int().min(0).max(99)).max(100),
    title: name().optional(),
  }),
  z.object({ type: z.literal('quote.transition'), quoteId: idSchema, to: z.enum(['open', 'declined']) }),
  z.object({ type: z.literal('quote.duplicate'), quoteId: idSchema, revisionNote: text(LIMITS.revisionNote).optional() }),
  z.object({ type: z.literal('opportunity.win'), quoteId: idSchema }),
  z.object({ type: z.literal('project.status'), projectId: idSchema, status: projectStatusSchema }),
  z.object({ type: z.literal('task.create'), projectId: idSchema, title: name(LIMITS.taskTitle), dueDate: optionalDateOnly.default('') }),
  z.object({ type: z.literal('task.toggle'), projectId: idSchema, taskId: idSchema, done: z.boolean().optional() }),
  z.object({ type: z.literal('company.save'), company: companySchema }),
  z.object({
    type: z.literal('changeOrder.create'),
    projectId: idSchema,
    title: name(),
    reason: text(LIMITS.description).default(''),
  }),
  z.object({
    type: z.literal('changeOrder.save'),
    changeOrderId: idSchema,
    title: name().optional(),
    reason: text(LIMITS.description).optional(),
    patch: quoteContentPatchSchema.optional(),
  }),
  z.object({
    type: z.literal('changeOrder.transition'),
    changeOrderId: idSchema,
    to: z.enum(['open', 'presented', 'accepted', 'declined']),
  }),
  z.object({ type: z.literal('changeOrder.apply'), changeOrderId: idSchema }),
  // D-01/D-02/D-03: the proposals library.
  z.object({ type: z.literal('library.save'), item: libraryItemInputSchema }),
  z.object({ type: z.literal('library.retire'), itemId: idSchema, kind: z.enum(LIBRARY_KINDS), retired: z.boolean() }),
]);

export type WorkspaceCommand = z.infer<typeof workspaceCommandSchema>;
export type WorkspaceCommandInput = z.input<typeof workspaceCommandSchema>;
export type CommandType = WorkspaceCommand['type'];

export const requestIdSchema = z
  .string()
  .min(8, 'requestId must be at least 8 characters')
  .max(115, 'requestId must be at most 115 characters')
  .regex(/^[A-Za-z0-9:_.-]+$/, 'requestId may contain A–Z, a–z, 0–9, :, _, . and - only');

export const workspaceMutationSchema = z.object({
  command: workspaceCommandSchema,
  revision: z.int().min(0),
  requestId: requestIdSchema.optional(),
});
export type WorkspaceMutation = z.infer<typeof workspaceMutationSchema>;

export interface MutationResult<W = unknown> {
  revision: number;
  selectedId: string | null;
  replayed: boolean;
  workspace: W;
}

/** Error envelope returned by every JSON API endpoint. */
export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    issues?: { path: string; message: string }[];
    currentRevision?: number;
    retryable?: boolean;
  };
}
