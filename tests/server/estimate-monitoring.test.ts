import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_BUSINESS_RULES } from '@shared/business-rules';
import { calculateQuote } from '@shared/proposals/calc';
import { choicesView } from '@shared/proposals/client-choices';
import { buildCustomerDocument } from '@shared/proposals/document';
import { applyPricingRules, NEW_PROPOSAL_CREW, termsForConstruction } from '@shared/proposals/pricing-rules';
import { quoteContentSchema } from '@shared/proposals/schemas';
import { isMonitoring, monitoringPlans, servicePlansForTotal } from '@shared/proposals/service-plans';
import type { DraftPlan } from '@shared/schema/consultations';
import { estimateCompleteness } from '../../server/proposals/consultations/estimate-completeness';
import { consultationQuotePatch, MaterializeError } from '../../server/proposals/consultations/materialize';
import { monitoringDecision } from '../../server/proposals/consultations/monitoring';
import { withProTechCopy } from '../../server/proposals/services/proposalDefaults';

// Test the actual quote patch and customer document without opening a workspace or a connection.
vi.mock('../../server/engineering/network-map', () => ({}));
vi.mock('../../server/proposals/services/workspace', () => ({}));
vi.mock('../../server/proposals/services/repo', () => ({}));
vi.mock('../../server/proposals/os/actions', () => ({}));
vi.mock('../../server/proposals/os/context', () => ({}));

describe('Monitoring scope from the chronological consultation', () => {
  it.each([
    'Actually don’t include it.',
    'Please remove it.',
    'I already have a provider.',
    'Actually let us decide later.',
    'On second thought, leave that out.',
    'Please take it off the proposal.',
    'Take monitoring back off.',
    'Actually leave alarm monitoring out of the proposal.',
    'Do not include it in the proposal.',
    'Let us decide about it later.',
    'We already have a security provider.',
    'Let’s revisit it later.',
  ])('honors an adjacent change of mind without repeating the service name for %s', (reply) => {
    expect(monitoringDecision('We want alarm monitoring. ' + reply)).toEqual({ offer: 'none' });
    expect(monitoringDecision('Include intrusion and fire monitoring. ' + reply)).toEqual({ offer: 'none' });
  });

  it.each([
    'Please remove the touchscreen.',
    'Actually, do not include that monitor.',
    'I already have an internet provider.',
    'Can you quote a second display? Please remove it.',
    'We want an additional keypad. Actually let us decide later.',
    'We need a monitor for the alarm panel. Please remove it.',
    'Please add remote network monitoring. Actually don’t include it.',
    'Please do not activate it.',
  ])('preserves the service when a correction is about another item or activation for %s', (reply) => {
    expect(monitoringDecision('We want intrusion and fire monitoring. ' + reply)).toEqual({ offer: 'intrusion_fire' });
  });

  it('recognizes cancellations after a direct answer or a repeated quoted price', () => {
    expect(monitoringDecision('Want alarm monitoring? Yes. Please remove it.')).toEqual({ offer: 'none' });
    expect(monitoringDecision('Alarm monitoring is $50.00/month. Add fifty a month. Actually leave it out.')).toEqual({
      offer: 'none',
    });
  });

  it.each([
    'Include a monitored alarm system.',
    'Quote alarm monitoring, no fire.',
    'Take over the existing alarm monitoring.',
    'We would like intrusion monitoring for our existing panel.',
    'Reuse the alarm panel. Please take over monitoring.',
    'We need alarm monitoring and three smoke detectors.',
    'Quote the alarm monitoring without automatic billing.',
    'Quote alarm monitoring for $50.00 a month.',
    'Quote alarm monitoring at $55.00 a month. Actually make that $50.00 a month for alarm monitoring.',
    'Quote alarm monitoring at $50.0/mo.',
    'Please add alarm monitoring for fifty dollars a month.',
    'Include intrusion monitoring. Do you want to add fire monitoring? No thanks.',
    'We want alarm monitoring. Only alarm monitoring no fire.',
    'We want the alarm monitoring plus fire detection hardware.',
    'Please quote alarm monitoring. A few more questions. Installer clarification. Intrusion only.',
    'No fire monitoring, just intrusion monitoring.',
    'Include alarm monitoring. We already monitor the network.',
    'Include alarm monitoring now and fire maybe later.',
    'Quote alarm and fire monitoring. Installer clarification. Actually, no fire monitoring.',
    'Quote intrusion and fire monitoring. Another question. Actually, do not include fire.',
    'Client: Please include both intrusion and fire monitoring.\nClient: Actually, intrusion only.',
    'No alarm monitoring. We changed our minds. Add alarm monitoring after all.',
  ])('offers intrusion alone for %s', (text) => {
    expect(monitoringDecision(text)).toEqual({ offer: 'intrusion' });
  });

  it.each([
    'Please quote both alarm and fire monitoring.',
    'Client: Include intrusion + fire monitoring.',
    'We want alarm monitoring with fire.',
    'Take over our existing alarm and fire monitoring.',
    'Monitor the alarm and the smoke detectors.',
    'Include intrusion monitoring. Add fire too.',
    'Quote intrusion monitoring. Would you like to add fire monitoring? Yes.',
    'Quote alarm and fire monitoring. Do not add smoke detectors.',
    'Would you like alarm and fire monitoring?\nCustomer: Yes, please.',
    'No monitoring this time. Installer clarification. Include alarm and fire monitoring.',
    'Do you want intrusion or both intrusion and fire monitoring? Intrusion and fire, please.',
  ])('offers the combined monthly service for %s', (text) => {
    expect(monitoringDecision(text)).toEqual({ offer: 'intrusion_fire' });
  });

  it.each([
    'Install a Honeywell alarm panel, communicator and supplemental smoke detectors.',
    'Reuse the existing alarm. Add a keypad.',
    'Keep our current alarm monitoring provider.',
    'Do not take over our alarm monitoring.',
    'Please quote a camera monitoring system.',
    'The alarm panel stays. Add video monitoring and a camera monitor.',
    'We offer alarm monitoring at a monthly rate.',
    'Do you offer alarm monitoring? Yes.',
    'We can include alarm monitoring.',
    'I may want alarm monitoring later.',
    'Alarm monitoring is an optional upgrade.',
    'The alarm monitoring is already active.',
    'We want our alarm monitoring through another company.',
    'Include monitored smoke detectors with our existing alarm system.',
    'Our alarm panel has to be compatible with monitoring.',
    'Please order a monitor for the alarm panel.',
    'Please quote a monitoring device for the existing alarm system.',
    'Include the alarm monitoring module.',
    'Add an alarm panel. Please include a monitor.',
    'Quote an alarm panel that supports fire monitoring.',
    'We may want to add alarm monitoring.',
    'We want alarm monitoring. Actually, cancel that.',
    'We want alarm monitoring. No, just cameras.',
    'Please include alarm and fire monitoring. Actually, no monitoring.',
    'Include alarm monitoring. Keep the existing alarm monitoring provider instead.',
    'Do you want alarm monitoring?\nSpeaker 2: No thanks.',
    'Quote an alarm panel. We will self-monitor.',
    'We have a camera system. Please add remote network monitoring.',
  ])('omits a declined, existing, future or unrelated service for %s', (text) => {
    expect(monitoringDecision(text)).toEqual({ offer: 'none' });
  });

  it.each([
    'Do you want alarm monitoring?',
    'We want monitoring.',
    'Please add security monitoring.',
    'Include fire monitoring only.',
    'We need to decide whether to include intrusion or fire monitoring.',
    'We need alarm monitoring. We are not sure which alarm monitoring to choose.',
  ])('holds unresolved scope for a decision for %s', (text) => {
    expect(monitoringDecision(text)).toEqual({ offer: 'none', question: expect.stringMatching(/intrusion.*fire/i) });
  });

  it.each([
    'Please quote both intrusion and fire monitoring for fifty dollars per month.',
    'The burglar alarm monitoring costs sixty a month. Add the $60 per month to the estimate.',
    'Please quote alarm monitoring for fifty-five a month.',
    'Please quote alarm monitoring for fifty five dollars a month.',
    'Please quote alarm monitoring for $55.00 a month.',
    'Please quote alarm monitoring for $55.00 a month. Alarm monitoring only.',
    'Please quote alarm monitoring for fifty dollars and seventy-five cents per month.',
    'Quote alarm monitoring at $50.01/mo.',
    'Quote alarm monitoring at $0 per month.',
    'Alarm monitoring costs fifty-five a month. Please add $55.00/month.',
    'Quote intrusion and fire monitoring for $60.90 a month.',
  ])('holds a conflict with the standard rate instead of choosing coverage by price for %s', (text) => {
    const decision = monitoringDecision(text);
    expect(decision).toEqual({ offer: 'none', question: expect.stringMatching(/^Design review · .*price/i) });
    const draft = plan(decision.offer);
    draft.openQuestions.push(decision.question!);
    const review = estimateCompleteness(draft, {
      engineering: { status: 'completed', findings: [], searches: 0, costCents: 0 },
      checks: [],
      gaps: [],
      hours: 2,
    });
    expect(review).toMatchObject({ status: 'incomplete', blockers: [decision.question] });
  });

  it('ties an explicit quote request to a nearby named service across turns without treating it as enrollment', () => {
    const transcript = [
      '[00:01:00] Jordan: We will keep the existing fire provider.',
      '[00:01:13] Casey: Monitoring the burglar alarm would be fifty dollars a month.',
      '[00:01:22] Casey: Hardware is a separate cost. You can review the terms before deciding.',
      '[00:01:32] Jordan: Okay. Please show the $50 per month on the estimate.',
      '[00:01:44] Jordan: Do not sign us up today.',
      '[00:04:00] Casey: Alarm monitoring option.',
    ].join('\n');
    expect(monitoringDecision(transcript)).toEqual({ offer: 'intrusion' });
  });

  it('keeps a direct combined quote request when later turns explain separation or discuss compatibility', () => {
    const transcript = [
      '[12:55] Lee: We can offer intrusion monitoring for fifty dollars per month.',
      '[13:01] Lee: If you want both intrusion and fire monitoring it is sixty per month.',
      '[13:05] Ray: Please put the intrusion and fire monitoring on the estimate.',
      '[14:20] Lee: A support plan does not get your fire alarm monitored.',
      '[16:30] Lee: We will check the locations required for monitoring.',
    ].join('\n');
    expect(monitoringDecision(transcript)).toEqual({ offer: 'intrusion_fire' });
    expect(monitoringDecision(transcript + '\n[18:10] Ray: Actually, skip fire monitoring.')).toEqual({
      offer: 'intrusion',
    });
    expect(monitoringDecision(transcript + '\n[18:10] Ray: Do not include any monitoring.')).toEqual({ offer: 'none' });
  });

  it.each([
    'Please put the fifty per month on the quote.',
    'Camera monitoring is fifty per month. Show fifty a month on the proposal.',
    'Alarm monitoring costs fifty per month. No thanks. Please show the fifty a month.',
    'Alarm monitoring is fifty a month. Put the sixty per month in there.',
    'Alarm monitoring is fifty per month. Please put fifty per month for support on the quote.',
    'Alarm monitoring is fifty per month. Maybe add the fifty per month later.',
    'Alarm monitoring is fifty per month. Do not put the fifty a month in there.',
    'Alarm monitoring is fifty per month. What about the service plan? That costs fifty per month. Add fifty per month.',
    'Alarm monitoring is fifty per month. No monitoring. Show fifty per month on the quote.',
    'Alarm monitoring is fifty per month. Next room. Add stereo sound. Keep the TV. We need wiring. Yes. Good. Add fifty per month.',
    'Salesperson: When you decide you want to have fire monitoring, we can review this.',
  ])('avoids inferring an offer from a price or hypothetical conversation for %s', (text) => {
    expect(monitoringDecision(text)).toEqual({ offer: 'none' });
  });
});

function plan(offer: DraftPlan['monitoringOffer']): DraftPlan {
  return {
    title: 'Entry security',
    summary: 'Entry alarm',
    scope: 'Entry\n\nInstall and test the panel.',
    estimateTaxBps: 0,
    monitoringOffer: offer,
    assumptions: ['Existing power is available.'],
    rooms: ['Entry'],
    openQuestions: [],
    finished: false,
    labor: [],
    lines: [
      {
        key: 'panel',
        source: 'catalog',
        productId: 'panel',
        name: 'Alarm panel',
        sku: 'X',
        manufacturer: '',
        model: 'X',
        category: 'Security',
        quantity: 1,
        room: 'Entry',
        system: 'Security',
        note: '',
        costCents: 60000,
        priceCents: 100000,
        msrpCents: null,
        laborHoursPerUnit: 2,
        taxable: true,
        imageUrl: '',
      },
    ],
  };
}

describe('Commercial handoff', () => {
  it.each(['existing', 'new_construction'] as const)(
    'keeps %s milestone amounts independent of optional services',
    (construction) => {
      for (const offer of ['none', 'intrusion', 'intrusion_fire'] as const) {
        const patch = consultationQuotePatch(plan(offer));
        const base = withProTechCopy(
          quoteContentSchema.parse({
            ...patch,
            paymentSchedule: [{ id: 'deposit', label: 'Deposit', basisPoints: 10000 }],
          }),
        );
        let seq = 0;
        const { content } = applyPricingRules(base, DEFAULT_BUSINESS_RULES, {
          crew: NEW_PROPOSAL_CREW,
          paymentTermsKey: termsForConstruction(construction),
          newId: (key) => key + ++seq,
        });
        const doc = buildCustomerDocument({
          content,
          number: 'TEST',
          version: 1,
          expiresOn: '',
          projectName: 'Entry',
          company: {
            name: 'ProTech',
            email: '',
            phone: '',
            address: '',
            logoUrl: '',
            accentColor: '',
            tagline: '',
            website: '',
          },
          client: { name: 'Example', contact: '', email: '', phone: '', address: '' },
        });
        expect(doc.companyIntro).toBeTruthy();
        expect(doc.serviceTerms).toBeTruthy();
        expect(doc.paymentTerms).toContain('deposit clears');
        expect(doc.assumptions).toContain('• Existing power');
        expect(doc.paymentSchedule.map((m) => m.basisPoints)).toEqual(
          construction === 'existing' ? [5000, 4000, 1000] : [3000, 3000, 3000, 1000],
        );
        expect(doc.paymentSchedule.reduce((n, m) => n + m.amountCents, 0)).toBe(173030);
        expect(calculateQuote(content).totalCents).toBe(173030);
        expect(content.supportPlans.filter((p) => !isMonitoring(p))).toEqual(servicePlansForTotal(173030));
        expect(content.supportPlans.filter(isMonitoring)).toEqual(monitoringPlans().filter((p) => p.tier === offer));
        expect(choicesView(content).current).toMatchObject({ plan: null, monitoring: null });
        expect(doc.supportPlans.every((p) => !p.clientChoice && !p.cadence)).toBe(true);
        if (offer !== 'none')
          expect(doc.supportPlans.at(-1)).toMatchObject({
            tier: offer,
            selected: false,
            monthlyCents: offer === 'intrusion' ? 5000 : 6000,
          });
      }
    },
  );

  it('filters private sourcing evidence and keeps standard support and custom payment terms on a revision', () => {
    const input = plan('intrusion_fire');
    input.pendingProducts = [{ query: 'mount', name: 'Mount', evidence: 'private evidence', status: 'needs_match' }];
    const support = servicePlansForTotal(0, 'priority');
    const prior = { supportPlans: [...support, monitoringPlans()[0]!], terms: 'Prior installment terms' };
    const patch = consultationQuotePatch(input, prior);
    expect(JSON.stringify(patch)).not.toContain('private evidence');
    expect(patch.terms).toBe(prior.terms);
    expect(patch.supportPlans).toEqual([...support, monitoringPlans()[1]]);
    expect(consultationQuotePatch(plan('none'), prior).supportPlans).toEqual(support);
    expect(consultationQuotePatch(plan(undefined), prior).supportPlans).toBeUndefined();
    expect(prior.supportPlans.at(-1)?.tier).toBe('intrusion');
  });

  it('leaves protected monitoring alone and holds conflicting changes before duplication', () => {
    for (const locked of [
      { manual: true },
      { policy: { monitoring: 'Provider terms' } },
      { selected: true, clientChoice: true },
      { cadence: 'monthly' as const },
      { monthlyCents: 4900 },
    ]) {
      const prior = { terms: '', supportPlans: [...servicePlansForTotal(0), { ...monitoringPlans()[0]!, ...locked }] };
      expect(consultationQuotePatch(plan('intrusion'), prior).supportPlans).toBeUndefined();
      expect(() => consultationQuotePatch(plan('intrusion_fire'), prior)).toThrow(MaterializeError);
      expect(() => consultationQuotePatch(plan('none'), prior)).toThrow(MaterializeError);
    }
  });
});
