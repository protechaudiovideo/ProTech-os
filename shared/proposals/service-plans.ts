// Standard new offers only. Published versions carry their own prices and benefit text.
import { PLAN_TIERS, planPriceCents, type PlanTier } from '../service';
import type { ServiceOfferPolicy, SupportPlan } from './schemas';

export const SERVICE_CATALOG = 'residential-2026-12-v1';
const ceilings = [999_999, 4_999_999, 0, 0];
export const standardPlanRules = PLAN_TIERS.map(({key,name,monthlyCents},i) => ({
  name, monthlyCents, recommendUpToCents: ceilings[i]!, neverDefault: key === 'signature',
}));
export const monitoringOffers = [
  {key:'intrusion', name:'Intrusion monitoring', monthlyCents:5000},
  {key:'intrusion_fire', name:'Intrusion and fire monitoring', monthlyCents:6000},
] as const;

export const isMonitoring = (p: Pick<SupportPlan,'tier'>) => monitoringOffers.some(o=>o.key===p.tier);
export const cancelInstructions = 'Request cancellation in your service portal or contact ProTech. The notice period and coverage end date follow your signed agreement.';
export const policyLabels={
  channels:'Support channels', hours:'Staffed hours', supportOwner:'Support provider',
  priority:'Priority scheduling', labor:'Labor coverage', tripFee:'Trip fees',
  monitoring:'Monitoring scope', updates:'Updates', responseMinutes:'Response target in minutes',
  urgentDays:'Urgent visit target in days', visits:'Included visits', reviewsPerYear:'Reviews per year',
  cancellation:'Cancellation policy', noticeDays:'Cancellation notice in days',
} satisfies Record<keyof ServiceOfferPolicy,string>;

export function policyLines(policy?: ServiceOfferPolicy) {
  if (!policy) return [];
  return (Object.keys(policyLabels) as (keyof ServiceOfferPolicy)[]).flatMap(k =>
    policy[k] == null ? [] : [policyLabels[k]+' · '+policy[k]]);
}
export function recurrence(plan: {name:string; monthlyCents:number; annualCents?:number; cadence?:string; tier?:string; catalog?:string; policy?:ServiceOfferPolicy}) {
  const annual = plan.cadence === 'annual' && !!plan.annualCents;
  const amount = ((annual ? plan.annualCents! : plan.monthlyCents)/100).toLocaleString('en-US',{style:'currency',currency:'USD'});
  if (plan.catalog!==SERVICE_CATALOG) {
    return `${plan.name} costs ${amount} per ${annual?'year':'month'}. The original service terms govern activation, cancellation and renewal. Contact ProTech to review them before setting up payments.`;
  }
  const trigger = monitoringOffers.some(o=>o.key===plan.tier) ? 'when the provider confirms monitoring activation at this property' : 'after the substantial-completion invoice is paid in full and clears';
  return `${plan.name} costs ${amount} ${trigger}, then ${amount} every ${annual?'year':'month'} until canceled. ${plan.policy?.cancellation||cancelInstructions}${plan.policy?.noticeDays!=null?' Give '+plan.policy.noticeDays+' days of notice.':''}`;
}
export function servicePlansForTotal(totalCents:number, override?: PlanTier): SupportPlan[] {
  const i = override ? PLAN_TIERS.findIndex(p=>p.key===override) : standardPlanRules.findIndex(p=>!p.neverDefault && (!p.recommendUpToCents || totalCents<=p.recommendUpToCents));
  return PLAN_TIERS.slice(i).map(({key,name,monthlyCents},n)=>({
    id:'sp_'+key, tier:key, catalog:SERVICE_CATALOG, name, monthlyCents, annualCents:planPriceCents(key,'annual'),
    selected:n===0, recommended:n===0, manual:!!override, description:'Technology support. Alarm monitoring requires a separate agreement.',
    terms:'The service agreement specifies staffed hours, response targets, visits, labor, trip fees, updates and reviews. No after-hours commitment is implied.',
  }));
}
export function monitoringPlans(): SupportPlan[] {
  return monitoringOffers.map(({key,name,monthlyCents})=>({
    id:'sp_'+key, tier:key, catalog:SERVICE_CATALOG, name, monthlyCents, annualCents:0, selected:false,
    description:key==='intrusion'?'Intrusion only. Fire monitoring is excluded.':'Includes both intrusion and fire monitoring.',
    terms:'A separate monitoring agreement and confirmed activation are required. Contact emergency services for emergencies.',
  }));
}

/** A definition is fixed. Agreement-specific policies and choices are stored separately. */
export function samePlanDefinition(a: SupportPlan, b: SupportPlan) {
  return a.id === b.id && a.tier === b.tier && a.catalog === b.catalog && a.name === b.name &&
    a.monthlyCents === b.monthlyCents && a.annualCents === b.annualCents &&
    a.description === b.description && a.terms === b.terms;
}

export function standardOffers(plans: SupportPlan[]) {
  const catalog = [...servicePlansForTotal(0), ...monitoringPlans()];
  return plans.every(p => catalog.some(row => samePlanDefinition(p, row)));
}

/** Preserve each retained offer’s approved terms. Monitoring is independent of support. */
export function recommendPlans(plans: SupportPlan[], total: number, tier?: PlanTier) {
  const next = servicePlansForTotal(total, tier).map(p => {
    const policy = plans.find(prev => samePlanDefinition(p, prev))?.policy;
    return policy ? { ...p, policy } : p;
  });
  return [...next, ...plans.filter(isMonitoring)];
}

/** Never reprice negotiated, already chosen or policy-specific terms when equipment changes. */
export function syncPlanRecommendation(plans: SupportPlan[], total: number): SupportPlan[] {
  if (plans.some(p => p.clientChoice) || !standardOffers(plans)) return plans;
  const support = plans.filter(p => !isMonitoring(p));
  if (support.some(p => p.manual || p.policy)) return plans;
  return recommendPlans(plans, total);
}
