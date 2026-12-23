import { z } from 'zod';

export const channels = ['website', 'email', 'missed_call', 'text'] as const;
export type InquiryChannel = (typeof channels)[number];
export const channelLabel: Record<InquiryChannel, string> = {
  website: 'Website',
  email: 'Sales email',
  missed_call: 'Missed call',
  text: 'Text',
};
export const inquiryStates = ['review', 'lead', 'project', 'service', 'dismissed'] as const;
export type InquiryState = (typeof inquiryStates)[number];
export const stateLabel: Record<InquiryState, string> = {
  review: 'Needs review',
  lead: 'Sales',
  project: 'Active project',
  service: 'Service',
  dismissed: 'Not an inquiry',
};
const short = (length: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(length)
    .regex(/^[^\u0000-\u001f]+$/);
export const inquiryFacts = z.strictObject({
  name: short(180).optional(),
  email: z.string().trim().toLowerCase().email().max(254).optional(),
  phone: short(40)
    .regex(/^\+?[()0-9 .-]+$/)
    .optional(),
  address1: short(200).optional(),
  address2: short(100).optional(),
  city: short(100).optional(),
  state: short(80).optional(),
  postalCode: short(20).optional(),
  projectRef: short(120).optional().describe('A stable reference for this work only. Never use a contact ID.'),
  work: short(180).optional().describe('Known scope or project title, without inferred size or pricing.'),
  referral: short(160).optional(),
  timing: short(160).optional(),
  plansAttached: z.boolean().optional(),
  estimatedValueCents: z.number().int().nonnegative().max(100_000_000_000).optional()
    .describe('Known estimate for this project only. Never request a budget or use other amounts from a message.'),
  intent: z.enum(['sales', 'service', 'unknown']).optional(),
  message: z
    .string()
    .trim()
    .min(1)
    .max(12000)
    .regex(/^[^\u0000]+$/)
    .optional(),
});
export type InquiryFacts = z.infer<typeof inquiryFacts>;
export const inquiryInput = z.strictObject({
  channel: z.enum(channels),
  sourceId: short(180).describe('Stable original submission, email, call or text ID within this channel.'),
  receivedAt: z.iso.datetime({ offset: true }),
  facts: inquiryFacts,
});
export type InquiryInput = z.infer<typeof inquiryInput>;
export const reviewInput = z.strictObject({
  inquiryId: z.uuid(),
  version: z.string().regex(/^[a-f0-9]{64}$/),
  decision: z.enum(['attach', 'new_lead', 'project', 'service', 'not_inquiry']),
  customerId: z.uuid().optional(),
  leadId: z.uuid().optional(),
  projectId: z.uuid().optional(),
  propertyId: z.uuid().optional(),
  reason: short(300).optional(),
});
export type ReviewInput = z.infer<typeof reviewInput>;
export const listInput = z.strictObject({
  state: z.enum([...inquiryStates, 'all']).default('review'),
  channel: z.enum(channels).optional(),
  leadId: z.uuid().optional(),
  projectId: z.uuid().optional(),
  sourceId: short(180).optional(),
  limit: z.number().int().min(1).max(50).default(20),
  offset: z.number().int().min(0).max(1_000_000).default(0),
});
export interface InquirySource {
  channel: InquiryChannel;
  enabled: boolean;
  lastSuccessAt: string | null;
  lastReceivedAt: string | null;
  lastFailureAt: string | null;
  status: 'off' | 'waiting' | 'error' | 'stale' | 'connected';
  detail: string;
  label?: string;
}
export interface InquiryStatus {
  sources: InquirySource[];
  reviewCount: number;
}
export interface InquiryListRow {
  id: string;
  channel: InquiryChannel;
  receivedAt: string;
  state: InquiryState;
  reason: string;
  name: string | null;
  work: string | null;
  customerId: string | null;
  leadId: string | null;
  projectId: string | null;
  ticketId: string | null;
}
export interface InquiryList {
  items: InquiryListRow[];
  total: number;
}
export interface InquiryCandidate {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  properties: Array<{ id: string; address: string }>;
  projects: Array<{ id: string; title: string; number: string | null; propertyId: string | null }>;
  leads: Array<{ id: string; title: string; propertyId: string | null }>;
}
export interface InquiryDetail extends InquiryListRow {
  version: string;
  sourceId: string;
  origin: 'staff' | 'gmail' | 'justcall';
  facts: InquiryFacts;
  candidates: InquiryCandidate[];
  related: InquiryListRow[];
  originalUrl: string | null;
  canService: boolean;
  appointmentCheck: string | null;
}
export interface MailPreview {
  complete: boolean;
  items: Array<{ receivedAt: string; matched: boolean; outcome: string; originalUrl: string }>;
}
