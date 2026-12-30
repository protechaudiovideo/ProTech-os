import { z } from 'zod';
import { fieldPrivate } from '../field-visits';

export const fieldReportSections = [
  'goals', 'done', 'left', 'wentWell', 'didntGoWell', 'notes', 'parts', 'changes',
] as const;
export type FieldReportSection = typeof fieldReportSections[number];
const restricted = /\b(?:private (?:notes?|comments?)|confidential|off the record|do not share|(?:gate|security|door|entry|alarm|garage|access|lock|keypad) (?:codes?|keys?|pin|combo|combination)|(?:wi-?fi|network) (?:key|login|passphrase)|ssid|paid|payments?|paychecks?|salary|billing|invoices?|pricing|prices?|credit card|card number|bank account|balance due)\b|\bpin\s*(?:is|:|=|\d)/i;
const plain = (max: number) => z.string().trim().min(1).max(max).refine(
  text => !text.includes('\0') && !fieldPrivate.test(text) && !restricted.test(text),
  'Keep prices, private links and credentials out of field reports.',
);
const bullets = z.array(plain(5000)).max(100).optional();
export const fieldReportSectionsSchema = z.strictObject({
  goals: bullets, done: bullets, left: bullets, wentWell: bullets, didntGoWell: bullets,
  notes: bullets, parts: bullets, changes: bullets,
}).refine(s => fieldReportSections.some(k => s[k]?.length), 'Add at least one note.');
export type FieldReportSections = z.infer<typeof fieldReportSectionsSchema>;

const uuid = z.string().uuid();
const projectId = z.string().trim().min(1).max(255).refine(s => !s.includes('\0'));
const day = z.iso.date().refine(d => !d.startsWith('0000-'), 'Choose a valid day.');
const content = {
  title: plain(200), date: day, sections: fieldReportSectionsSchema,
  customerId: uuid.nullish(), jobId: uuid.nullish(), projectId: projectId.nullish(),
};
export const fieldReportInputSchema = z.strictObject({
  ...content, requestId: uuid.optional().describe('Reuse this UUID only when retrying the same save.'),
});
export const fieldReportUpdateSchema = z.strictObject({
  ...content, expectedRevision: z.number().int().positive(),
});
export type FieldReportInput = z.infer<typeof fieldReportInputSchema>;
export type FieldReportUpdate = z.infer<typeof fieldReportUpdateSchema>;

const search = z.string().trim().max(200).refine(s => !s.includes('\0'));
const limit = z.number().int().min(1).max(100);
const offset = z.number().int().min(0).max(10_000_000);
export const fieldReportDestinationFilterSchema = z.strictObject({
  q: search.optional(), customerId: uuid.optional(), jobId: uuid.optional(), projectId: projectId.optional(),
  limit: limit.optional(), offset: offset.optional(),
});
export const fieldReportFilterSchema = fieldReportDestinationFilterSchema.extend({
  from: day.optional(), to: day.optional(), author: search.optional(),
  section: z.enum(fieldReportSections).optional(), needsReview: z.boolean().optional(),
});
export type FieldReportFilter = z.infer<typeof fieldReportFilterSchema>;
export type FieldReportDestinationFilter = z.infer<typeof fieldReportDestinationFilterSchema>;
const pageQuery = {
  limit: z.coerce.number().pipe(limit).optional(), offset: z.coerce.number().pipe(offset).optional(),
};
export const fieldReportDestinationQuerySchema = fieldReportDestinationFilterSchema.extend(pageQuery);
export const fieldReportQuerySchema = fieldReportFilterSchema.extend({
  ...pageQuery, needsReview: z.enum(['true','false','1','0']).transform(s => s === 'true' || s === '1').optional(),
});

export const fieldReportBatchSchema = z.strictObject({
  rows: z.array(z.strictObject({
    ...content,
    channel: z.literal('C0A2PNG7RMX'), ts: z.string().regex(/^\d{10}\.\d{6}$/),
    part: z.number().int().min(1).max(100),
    author: plain(160), authorSlackId: z.string().regex(/^[UW][A-Z0-9]{5,30}$/).optional(),
    link: z.string().max(1000).url(),
    original: z.string().min(1).max(100_000).refine(s => !!s.trim(), 'Include the complete original Slack post.'),
  })).min(1).max(50),
  dryRun: z.boolean().optional(), confirm: z.literal('IMPORT FIELD REPORTS').optional(),
});
export type FieldReportBatch = z.infer<typeof fieldReportBatchSchema>;
export type FieldReportSource = Pick<FieldReportBatch['rows'][number],
  'channel' | 'ts' | 'part' | 'author' | 'authorSlackId' | 'date' | 'link' | 'original'>;

export type FieldReportDestination = {
  customerId: string | null; customerName: string | null;
  jobId: string | null; jobName: string | null;
  projectId: string | null; projectName: string | null;
};
export type FieldReport = FieldReportDestination & {
  id: string; title: string; date: string; sections: FieldReportSections;
  source: 'field' | 'daily' | 'slack'; sourceId: string;
  author: string; authorId: string | null; createdAt: string; updatedAt: string;
  revision: number; canEdit: boolean; needsReview: boolean;
};
export type FieldReportPage<T = FieldReport> = {
  data: T[]; limit: number; offset: number; total: number; nextOffset: number | null;
};
