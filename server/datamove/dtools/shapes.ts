// D-Tools Cloud shapes the move-out reads (D-43). Names and fields follow D-Tools' public OpenAPI document
// (https://dtcloudapi.d-tools.cloud/swagger/v1/swagger.json, read Dec 12 2026; the parts used are summarised in
// docs/features/dtools-move.md "D-Tools API"). Parsing is tolerant: every field is optional, a wrong type becomes
// null instead of failing the run, and unknown fields are kept (loose objects) so the raw copy has them.
import { z } from 'zod';

const str = z.preprocess((v) => (typeof v === 'number' || typeof v === 'boolean' ? String(v) : v), z.string().nullish()).catch(null);
const num = z.preprocess((v) => (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : v), z.number().finite().nullish()).catch(null);
const bool = z.preprocess((v) => (v === 'true' ? true : v === 'false' ? false : v), z.boolean().nullish()).catch(null);
const id = z.preprocess((v) => (typeof v === 'number' ? String(v) : v), z.string().min(1));
const list = <T extends z.ZodType>(item: T) => z.array(z.unknown()).nullish().catch(null).transform((xs) => (xs ?? []).flatMap((x) => {
  const r = item.safeParse(x);
  return r.success ? [r.data as z.infer<T>] : [];
}));

export const opportunityLite = z.looseObject({
  id, type: str, clientId: str, clientName: str, clientNumber: str, name: str, number: str, systemState: str, stageGroup: str, stage: str,
  priority: str, price: num, servicePrice: num, subscriptionPrice: num, total: num, budget: num, probability: num, owner: str,
  estimatedCloseDate: str, actualCloseDate: str, createdDate: str, modifiedDate: str, isArchived: bool,
});
export type DtOpportunity = z.infer<typeof opportunityLite>;

export const quoteLite = z.looseObject({
  id, name: str, number: str, version: num, systemState: str, state: str, price: num, servicePrice: num, isIncludedInTotal: bool,
  isServiceQuote: bool, validUntilDate: str, acceptedDate: str, createdDate: str, modifiedDate: str,
});
export type DtQuoteLite = z.infer<typeof quoteLite>;

const laborItem = z.looseObject({ laborTypeId: num, time: num, price: num, phaseId: num, isBillable: bool });
export const lineItem = z.looseObject({
  id: z.preprocess((v) => (typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v), z.number().or(z.string())),
  catalogId: str, type: str, allowanceType: str, packageType: str, laborTypeId: num, name: str, shortName: str, brand: str, model: str, partNumber: str,
  shortDescription: str, description: str, category: str, imageUrl: str, quantity: num, msrp: num, unitCost: num, unitPrice: num, discount: num,
  unitLaborTime: num, unitLaborPrice: num, isBillable: bool, isTaxable: bool, taxId: num, supplier: str, locationId: num, location: str,
  systemId: num, system: str, phaseId: num, phase: str, isClientSupplied: bool, isRecommended: bool, isOptional: bool, isOptionalRecommended: bool,
  alternateSetId: num, parentId: num, packageId: num, orderStatus: str, installStatus: str, upcBarcode: str,
  discountId: num, isIgnorePackageItemLaborItems: bool,
  laborItems: list(laborItem),
});
export type DtLineItem = z.infer<typeof lineItem>;

const location = z.looseObject({ id: num, name: str, fullName: str, parentId: num, isOptional: bool });
const named = z.looseObject({ id: num, name: str });
const laborType = z.looseObject({ id: num, catalogId: str, name: str, hourlyCost: num, hourlyPrice: num, isTaxable: bool });
const adjustment = z.looseObject({ name: str, isPercent: bool, percent: num, amount: num, isTaxable: bool, applyTo: str });
const tax = z.looseObject({ id: num, name: str, rate: num, applyOn: str });
const paymentTerm = z.looseObject({ paymentTerm: str, isPercent: bool, percent: num, amount: num, billingDate: str, dueDate: str });
const discount = z.looseObject({ id: num, name: str, isRange: bool, isPercent: bool, percent: num, maximumPercent: num, amount: num, maximumAmount: num });
const servicePlan = z.looseObject({ name: str, description: str, pricePerMonth: num, fixedPrice: num, isRecommended: bool, isClientSelected: bool, isDeclined: bool, termsAndConditionsText: str });

export const quoteDetail = quoteLite.extend({
  opportunityId: str, scopeOfWork: str, serviceContractDescription: str, isExemptFromTax: bool, isIgnoreItemLaborItems: bool,
  discounts: list(discount),
  locations: list(location), systems: list(named), phases: list(named), laborTypes: list(laborType), items: list(lineItem),
  adjustments: list(adjustment), taxes: list(tax), taxSettings: z.looseObject({ isItemLevelTax: bool, taxId: num, laborTaxId: num }).nullish().catch(null),
  paymentTerms: list(paymentTerm), servicePlans: list(servicePlan),
});
export type DtQuote = z.infer<typeof quoteDetail>;

export const projectDetail = z.looseObject({
  id, clientId: str, clientName: str, name: str, number: str, systemState: str, stage: str, isArchived: bool, scopeOfWork: str,
  startDate: str, endDate: str, completedDate: str, createdDate: str, modifiedDate: str, opportunityWonDate: str,
  siteAddress: z.looseObject({ addressLine1: str, addressLine2: str, city: str, state: str, postalCode: str }).nullish().catch(null),
  locations: list(location), systems: list(named), items: list(lineItem), changeOrderIds: list(str),
});
export type DtProjectDetail = z.infer<typeof projectDetail>;

export const changeOrderDetail = z.looseObject({ id, number: str, name: str, state: str, items: list(lineItem.extend({ changeType: str })) });
export type DtChangeOrder = z.infer<typeof changeOrderDetail>;

/** Field names D-Tools sent on a record (sorted), for the dry run's "what shape is it really" report. */
export function fieldNames(x: unknown): string[] {
  return x && typeof x === 'object' && !Array.isArray(x) ? Object.keys(x).sort() : [];
}

/** Fields on a record that a schema does not list. */
export function unknownFields(x: unknown, schema: { shape: Record<string, unknown> }): string[] {
  return fieldNames(x).filter((k) => !(k in schema.shape));
}

export const KNOWN = { opportunity: opportunityLite, quote: quoteDetail, item: lineItem, project: projectDetail };
