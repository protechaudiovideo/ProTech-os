// The business rules store (SPN-030). getBusinessRules() is the one typed way for server code to read the
// rules: stored sections are validated, and a missing or invalid section falls back to its default (Ben's
// decisions), so a bad row can never break purchasing or proposals.
import { eq } from 'drizzle-orm';
import { businessRules } from '@shared/schema';
import {
  BUSINESS_RULE_KEYS, BUSINESS_RULE_SCHEMAS, DEFAULT_BUSINESS_RULES, MONEY_SECTIONS,
  type BusinessRuleKey, type BusinessRules,
} from '@shared/business-rules';
import type { Db } from '../db';
import type { Principal } from '../access/permissions';
import { atLeast } from '@shared/modules';

export interface BusinessRulesMeta {
  /** Sections that still use the default (never saved). */
  defaults: BusinessRuleKey[];
  updatedAt: Partial<Record<BusinessRuleKey, string>>;
}

export async function getBusinessRulesWithMeta(db: Db): Promise<{ rules: BusinessRules; meta: BusinessRulesMeta }> {
  const rows = await db.select().from(businessRules);
  const rules = structuredClone(DEFAULT_BUSINESS_RULES) as BusinessRules;
  const meta: BusinessRulesMeta = { defaults: [], updatedAt: {} };
  for (const key of BUSINESS_RULE_KEYS) {
    const row = rows.find((r) => r.key === key);
    // Refresh fixed policy fields without resetting custom installation and service rates.
    const value = row?.value;
    const current = key === 'laborRates' && value && typeof value === 'object' && !Array.isArray(value)
      ? { ...value, changeOrderTechnicianCents: DEFAULT_BUSINESS_RULES.laborRates.changeOrderTechnicianCents,
          changeOrderTechnicianCap: DEFAULT_BUSINESS_RULES.laborRates.changeOrderTechnicianCap } : value;
    const parsed = row ? BUSINESS_RULE_SCHEMAS[key].safeParse(current) : null;
    if (parsed?.success) {
      (rules as Record<string, unknown>)[key] = parsed.data;
      meta.updatedAt[key] = row!.updatedAt.toISOString();
    } else {
      if (row) console.error(`[business-rules] stored "${key}" is invalid; using the default`);
      meta.defaults.push(key);
    }
  }
  // Upgrade only previously saved stock labels. Preserve custom labels and percentages.
  if (rules.laborRates.notes === 'Change-order labor is billed per technician per hour (D-41).' ||
      rules.laborRates.notes === 'New change orders use elapsed crew time once, regardless of crew size.')
    rules.laborRates.notes = DEFAULT_BUSINESS_RULES.laborRates.notes;
  const terms = rules.paymentTerms;
  const equipment = terms.standard.milestones[1];
  if (equipment?.due === 'First install day (equipment delivery day)' && equipment.label === 'Equipment' && equipment.percent === 40) {
    equipment.due = DEFAULT_BUSINESS_RULES.paymentTerms.standard.milestones[1]!.due;
  }
  if (terms.notes === 'The 40% invoice is due on the first install day, which is equipment delivery day (D-40).')
    terms.notes = DEFAULT_BUSINESS_RULES.paymentTerms.notes;
  if (rules.cardSplit.note === 'Orders over $5,000 are split across cards.') rules.cardSplit.note=DEFAULT_BUSINESS_RULES.cardSplit.note;
  if (rules.purchaseApproval.notes === 'Technicians have no purchasing (D-39). Mike has no set purchase limit (D-41).')
    rules.purchaseApproval.notes=DEFAULT_BUSINESS_RULES.purchaseApproval.notes;
  if (JSON.stringify(rules.purchaseApproval.neverWithoutApproval)===JSON.stringify(['Substitutions','Backordered items','Items showing "Call" instead of a price']))
    rules.purchaseApproval.neverWithoutApproval=[...DEFAULT_BUSINESS_RULES.purchaseApproval.neverWithoutApproval];
  const pp = rules.proposalPricing;
  if (pp.pmLabel === 'Project management') pp.pmLabel = DEFAULT_BUSINESS_RULES.proposalPricing.pmLabel;
  if (pp.mobilizationLabel === 'Mobilization and trash removal') pp.mobilizationLabel = DEFAULT_BUSINESS_RULES.proposalPricing.mobilizationLabel;
  return { rules, meta };
}

/** The current business rules, typed. Use this everywhere instead of hard-coding a rate, term or vendor. */
export async function getBusinessRules(db: Db): Promise<BusinessRules> {
  return (await getBusinessRulesWithMeta(db)).rules;
}

export async function getBusinessRule<K extends BusinessRuleKey>(db: Db, key: K): Promise<BusinessRules[K]> {
  return (await getBusinessRules(db))[key];
}

/** Saves one section (already validated by the caller) and returns the value before. */
export async function saveBusinessRule<K extends BusinessRuleKey>(db: Db, key: K, value: BusinessRules[K], userId: string) {
  const parsed = BUSINESS_RULE_SCHEMAS[key].parse(value);
  const before = await getBusinessRule(db, key);
  await db
    .insert(businessRules)
    .values({ key, value: parsed, updatedById: userId, updatedAt: new Date() })
    .onConflictDoUpdate({ target: businessRules.key, set: { value: parsed, updatedById: userId, updatedAt: new Date() } });
  return { before, after: parsed as BusinessRules[K] };
}

export async function resetBusinessRule(db: Db, key: BusinessRuleKey) {
  await db.delete(businessRules).where(eq(businessRules.key, key));
}

/** Who may see the money and purchasing sections: admins, and people with Proposals or Account Balances access. */
export function seesMoneyRules(p: Principal): boolean {
  return p.isAdmin || atLeast(p.access.proposals ?? 'none', 'view') || atLeast(p.access.balances ?? 'none', 'view');
}

/** The rules this person may read (field roles get scope-only sections, enforced here, not in the page). */
export function visibleRules(rules: BusinessRules, p: Principal): Partial<BusinessRules> {
  if (seesMoneyRules(p)) return rules;
  const out: Partial<BusinessRules> = {};
  for (const key of BUSINESS_RULE_KEYS) if (!MONEY_SECTIONS.includes(key)) (out as Record<string, unknown>)[key] = rules[key];
  return out;
}
