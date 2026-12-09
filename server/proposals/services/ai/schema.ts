import { z } from 'zod';

/** Output maxima enforced server-side (truncated with a warning when exceeded). */
export const ANALYSIS_LIMITS = {
  proposedItems: 100,
  requirements: 60,
  listEntries: 20,
  citationsPerItem: 5,
  shortText: 500,
  title: 180,
  summary: 1_800,
  scope: 8_000,
  quote: 500,
} as const;

/**
 * JSON Schema sent to the provider. Kept to the subset both OpenAI strict mode and
 * Anthropic structured outputs accept: every property required, additionalProperties
 * false, nullable via type arrays, no length/numeric constraints (those are enforced
 * after parsing, below).
 */
const sourceRef = {
  type: 'object',
  additionalProperties: false,
  required: ['segmentId', 'quote'],
  properties: {
    segmentId: { type: 'string', description: 'Segment ID exactly as given, e.g. S0007.' },
    quote: { type: 'string', description: 'A short exact passage copied verbatim from that segment (under 200 characters).' },
  },
} as const;

export const ANALYSIS_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['title', 'summary', 'scope', 'assumptions', 'exclusions', 'questions', 'requirements', 'proposedItems'],
  properties: {
    title: { type: 'string', description: 'Short project title (under 120 characters).' },
    summary: { type: 'string', description: 'Plain-language summary of what the client wants (under 1,500 characters).' },
    scope: { type: 'string', description: 'Draft scope of work describing only what the call supports.' },
    assumptions: { type: 'array', items: { type: 'string' } },
    exclusions: { type: 'array', items: { type: 'string' } },
    questions: { type: 'array', items: { type: 'string' }, description: 'Unresolved questions to confirm with the client.' },
    requirements: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['description', 'sourceRefs'],
        properties: { description: { type: 'string' }, sourceRefs: { type: 'array', items: sourceRef } },
      },
    },
    proposedItems: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['description', 'catalogProductId', 'quantity', 'location', 'system', 'rationale', 'confidence', 'sourceRefs'],
        properties: {
          description: { type: 'string' },
          catalogProductId: { type: ['string', 'null'], description: 'An id from the supplied catalog candidates only, or null.' },
          quantity: { type: ['number', 'null'], description: 'Only when stated or unambiguous in the call; otherwise null.' },
          location: { type: 'string', description: 'Room or area, or empty string.' },
          system: { type: 'string', description: 'System such as Audio, Network, Lighting control, Surveillance, Video; or empty string.' },
          rationale: { type: 'string' },
          confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
          sourceRefs: { type: 'array', items: sourceRef },
        },
      },
    },
  },
} as const;

/** Lenient runtime validation of the provider's JSON (types checked; lengths clipped afterwards). */
const rawRef = z.object({ segmentId: z.string(), quote: z.string() });
export const rawAnalysisSchema = z.object({
  title: z.string(),
  summary: z.string(),
  scope: z.string(),
  assumptions: z.array(z.string()),
  exclusions: z.array(z.string()),
  questions: z.array(z.string()),
  requirements: z.array(z.object({ description: z.string(), sourceRefs: z.array(rawRef) })),
  proposedItems: z.array(
    z.object({
      description: z.string(),
      catalogProductId: z.string().nullable(),
      quantity: z.number().nullable(),
      location: z.string(),
      system: z.string(),
      rationale: z.string(),
      confidence: z.enum(['high', 'medium', 'low']),
      sourceRefs: z.array(rawRef),
    }),
  ),
});
export type RawAnalysis = z.infer<typeof rawAnalysisSchema>;
