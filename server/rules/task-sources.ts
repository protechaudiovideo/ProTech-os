// A directory only. No instruction bodies, personal decisions or customer data.
// Recheck the index in the caller's Notion account before using an old number.
// The numbers and redirects are a projection of the index at indexRevision.
import { z } from 'zod';
import type { BusinessRuleKey } from '@shared/business-rules';
import type { Db } from '../db';
import { getBusinessRulesWithMeta } from './store';

const notion = (id: string) => 'https://app.notion.com/p/' + id;
export const indexRevision = '2026-12-27T22:43:07.619Z';
const index = notion('419ef63881a68142b0d9c416269009ee');
const directory = {
  parker: { title: 'Grok and leads - decisions, routing and maintenance', url: notion('419ef63881a681c2ad25ef34f77ca70d') },
  comms: { title: 'Communications - owner instructions', url: notion('419ef63881a68175acb3d3f7b5c26820') },
  access: { title: 'Access and integrations - task procedures', url: notion('419ef63881a681edbf26cd8325b98d61') },
  purchasing: { title: 'Purchasing and inventory - owner instructions', url: notion('419ef63881a6812ab3a1db6e5102ba94') },
  project: { title: 'Projects, proposals and scheduling - owner instructions', url: notion('419ef63881a681fab860e2041fa01ec8') },
  finance: { title: 'Finance and payroll - owner instructions', url: notion('419ef63881a681b596d4f6d3a4ed7d98') },
  shared: { title: 'Shared Ops - rules for every bot', url: notion('3f0ef63881a68122a3a4e54ba577bf82') },
};
type Source = keyof typeof directory;
const numbers: Record<Source, readonly number[]> = {
  parker: [7, 8, 10, 11, 12, 15, 16, 39, 54, 57, 58, 59, 61, 63, 117, 118, 136, 141, 142],
  comms: [18, 20, 22, 23, 24, 25, 36, 37, 47, 48, 75, 76, 78, 79, 80, 81, 82, 83, 84, 85, 110, 124, 128, 131, 132, 133, 140, 143],
  access: [27, 28, 29, 40, 43, 50, 52],
  purchasing: [30, 34, 45, 46, 89, 90, 91, 93, 94, 95, 96, 97, 98, 99, 100, 134, 139],
  project: [31, 32, 44, 53, 55, 65, 66, 67, 68, 69, 70, 71, 72, 73, 74, 86, 101, 102, 103, 104, 105, 106, 107, 108, 116, 119, 121, 122, 123, 126, 130, 135, 144],
  finance: [41, 88, 111, 112, 114, 115, 129],
  shared: [145, 146, 147, 148, 149, 150, 151, 152, 153, 154, 155, 156, 157, 158, 159, 160, 161, 162, 163, 164, 165, 166, 167, 168, 169, 170, 171, 172, 174, 175, 176, 177, 178, 179],
};
const redirects: Readonly<Partial<Record<number, number>>> = {
  1: 142, 2: 142, 3: 142, 4: 142, 5: 142, 6: 142, 9: 54, 13: 124,
  14: 128, 17: 57, 19: 18, 21: 47, 26: 27, 33: 141, 35: 142, 38: 65,
  42: 41, 49: 58, 51: 58, 56: 111, 60: 136, 62: 136, 64: 57, 77: 128,
  87: 111, 92: 129, 109: 126, 113: 129, 120: 140, 125: 141, 127: 67, 137: 141,
  138: 136, 173: 50,
};
const destinations = new Map<number, Source>();
for (const key of Object.keys(numbers) as Source[]) {
  for (const number of numbers[key]) destinations.set(number, key);
}

export function resolveRule(requested: number) {
  const target = redirects[requested] ?? requested;
  const source = destinations.get(target);
  if (!source) return null;
  const kind = target === 107 ? 'goal' : target === 83 ? 'conditional_role' :
    target === 178 ? 'operating_practice' : 'instruction';
  return { requested: 'S' + requested, read: 'S' + target, kind, source };
}

type Route = {
  references: number[];
  sections: BusinessRuleKey[];
  /** A question to answer against live evidence, never a default or grant. */
  verify: string;
};
const routes = {
  owner_question: {
    references: [145, 141, 154, 161, 164, 166, 178, 179], sections: [],
    verify: 'Which exact page and decision log entry settle this question? Verify delivery and any outstanding work separately.',
  },
  crew_plan: {
    references: [44, 126, 148, 171], sections: [],
    verify: 'Who gave the original instruction, which stop and version changed, and is this an arrival, departure or a proposed customer change?',
  },
  customer_appointment: {
    references: [31, 86, 101, 103, 104, 105, 106, 107, 167, 169], sections: [],
    verify: 'Check customer agreement, calendar owner, conflicts and travel. Compare start to start. An internal plan cannot confirm a visit.',
  },
  purchasing: {
    references: [123, 134, 139, 89, 93, 94, 100, 149, 152, 163, 168],
    sections: ['purchaseApproval', 'orderTiming', 'shipTo', 'vendorRouting', 'cardSplit'],
    verify: 'Check accepted scope, deposit or exception, reserved stock, exact item and supplier, cart total and approval. Check supplier history for any earlier attempt. A missing receipt needs review. Use confirmedNotSubmitted only after verifying that checkout stopped before submission. Return each approved lineId with the actual supplier model. A different model needs a separate warehouse check.',
  },
  change_order: {
    references: [55, 65, 122, 135, 147, 163], sections: ['laborRates'],
    verify: 'Identify field or office work. New orders use changeOrderTechnicianCents for actual technicians up to changeOrderTechnicianCap (two). Split intervals where staffing changes. Preserve older rates and units. Match the signed scope, the dated field decision, the current instructions and the actual calculator. Verify the labor unit before quoting. Hold conflicting terms for the owner. Follow sourceItemId and revisedById so a converted line is counted once. Check who can release this exact version. Internal approval cannot replace the client signature.',
  },
  proposal_draft: {
    references: [65, 66, 67, 71, 72, 73, 119, 121, 130, 160, 175, 176, 177],
    sections: ['proposalPricing', 'paymentTerms', 'laborRates'],
    verify: 'Check the full transcript alongside the detailed summary, construction type, current owner decisions and signed terms. Preserve the original version.',
  },
  proposal_release: {
    references: [69, 133, 162], sections: ['paymentTerms'],
    verify: 'Verify owner approval for the exact version and recipient. A revision or internal presentation status cannot establish authorization or delivery.',
  },
  payroll_review: {
    references: [41, 112, 135, 157], sections: [],
    verify: 'Verify the authoritative time source, worker, pay period, exceptions, overtime decision and provider receipt. Comparing totals cannot authorize a payment.',
  },
  correspondence: {
    references: [18, 20, 22, 23, 24, 36, 47, 48, 76, 81, 84, 128, 131, 132, 143, 155, 156],
    sections: [],
    verify: 'Verify thread, sender, recipient, known facts and next step. Check permission for this exact send separately from a draft.',
  },
  handoff: {
    references: [57, 58, 142, 171, 172], sections: [],
    verify: 'Who performs this duty today? Verify one real result and a recovery path before retiring anything. An enabled switch cannot establish coverage.',
  },
} satisfies Record<string, Route>;

export const taskSourceInput = {
  task: z.enum(Object.keys(routes) as [keyof typeof routes, ...(keyof typeof routes)[]]),
  ruleId: z.string().regex(/^S[1-9][0-9]{0,5}$/).optional().describe('Optional exact S-number from an existing instruction.'),
  indexEditedAt: z.iso.datetime({ offset: true }).optional().describe('Optional last edit time from the authorized Notion rule index, used only to detect mismatches.'),
};

type Request = z.infer<z.ZodObject<typeof taskSourceInput>>;

export async function taskSources(db: Db, { task, ruleId, indexEditedAt }: Request) {
  const route: Route = routes[task];
  const mismatch = indexEditedAt !== undefined && Date.parse(indexEditedAt) !== Date.parse(indexRevision);
  const extra = ruleId ? resolveRule(Number(ruleId.slice(1))) : null;
  const unresolved = !!ruleId && !extra;
  const references = mismatch ? [] : [...new Set([58, 172, ...route.references])].map(id => resolveRule(id)!);
  if (!mismatch && extra && !references.some(r => r.requested === ruleId)) references.push(extra);
  const sections = route.sections;
  const settings = sections.length ? (await getBusinessRulesWithMeta(db)).meta : null;
  return {
    task,
    purpose: 'source_lookup',
    authorizesAction: false,
    liveNotionChecked: false,
    index: { url: index, mappedRevision: indexRevision,
      comparison: mismatch ? 'changed' : indexEditedAt ? 'matches_supplied_timestamp' : 'unverified' },
    requiresNewLookup: mismatch || unresolved,
    ...(unresolved ? { unknownRule: ruleId } : {}),
    sources: [...new Set<Source>(['shared', ...references.map(r => r.source)])].map(key => ({
      ...directory[key], references: references.filter(r => r.source === key).map(({ requested, read, kind }) => ({ requested, read, kind })),
    })),
    next: mismatch || unresolved
      ? 'Open the current Rule ID lookup in Notion and resolve the applicable source before relying on any mapping.'
      : 'Open the governing section and applicable exceptions through your authorized Notion connection. Verify the decision and the live record. Hold the affected action on a conflict or missing access.',
    ownerReference: 'ProTech OS · Owner decisions and operating rules',
    ...(task === 'owner_question' ? { register: 'Open Questions for Ben', identity: 'exact Notion question page ID' } : {}),
    verify: route.verify,
    softwareSettings: sections.map(section => ({
      section, tool: 'business_rules_get', updatedAt: settings!.updatedAt[section] ?? null,
      usesDefault: settings!.defaults.includes(section),
    })),
  };
}
