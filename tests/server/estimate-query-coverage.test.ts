import { expect, it, vi } from 'vitest';
import { DEFAULT_BUSINESS_RULES } from '@shared/business-rules';
import type { Db } from '../../server/db';
import { cleanTranscript } from '../../server/proposals/consultations/design';
import { estimateAI, type EstimateOptions } from '../../server/proposals/consultations/estimate-ai';

vi.mock('../../server/rules/store', () => ({ getBusinessRule: async () => DEFAULT_BUSINESS_RULES.proposalPricing }));

const product = (id: string, name: string) => ({
  id,
  name,
  manufacturer: 'North',
  category: 'Audio',
  sku: id,
  model: id,
  preferredFor: [],
  priceCents: 45000,
  costCents: 21000,
  taxable: true,
  labor: 0.75,
  image: '',
  unit: 'ea',
  supplier: '',
  pricingStatus: 'verified',
  active: true,
  discontinued: false,
  description: '',
});
const amp = product('AX-600', 'North AX-600 amplifier');
const source = product('SA-245', 'North SA-245 streamer');
const start = 'Include one North AX-600 amplifier in the Loft.';
const offer = 'We can add one North SA-245 streamer.';
const choice = 'Please include both.';

async function price(transcript: string, reply = choice, room = 'Loft', citeApproval = true) {
  const text = cleanTranscript(transcript);
  const cite = (words: string) => '[' + (text.findIndex((s) => s.includes(words)) + 1) + ']';
  const line = { room, system: 'Audio', quantity: 1, basis: 'requested', reason: '' };
  const opts: EstimateOptions = {
    db: { execute: async () => ({ rows: [amp, source] }) } as unknown as Db,
    blind: true,
    rulesText: '',
    apiKey: '',
    signal: AbortSignal.timeout(10000),
    transcript,
    standards: { text: '', skus: [], topics: [], hold: false },
    onUsage: async () => {
      throw new Error('A rehearsal cannot spend credits');
    },
    rehearsal: (body) =>
      JSON.parse(JSON.parse(body).input).requests
        ? {
            items: [
              {
                ...line,
                request: 1,
                productId: source.id,
                citations: [cite(offer), ...(citeApproval ? [cite(reply)] : [])],
              },
            ],
          }
        : {
            title: 'Audio',
            summary: 'Audio',
            scope: 'Audio sources.',
            assumptions: [],
            questions: [],
            options: [],
            items: [{ ...line, room: 'Loft', productId: amp.id, citations: [cite(start)] }],
            searches: [{ room, evidence: cite(offer), quantity: 1, query: 'North SA-245' }],
            requirements: [],
            clientInstallations: [],
            prewire: [],
          },
  };
  const previous = await estimateAI(opts);
  expect(previous.plan.lines.map((l) => l.sku)).toEqual([amp.sku]);
  const { id, name, manufacturer, sku, category, model, unit, preferredFor } = source;
  const corrected = await estimateAI(opts, {
    previous,
    products: [{ id, name, manufacturer, sku, category, model, unit, preferredFor }],
    feedback: [],
    specialtyOnly: true,
  });
  return corrected.plan.lines.filter((l) => l.sku === source.sku).map((l) => [l.room, l.quantity]);
}

it('uses one room for a confirmed offer even though the sibling lookup lacks its own room mention', async () => {
  expect(await price('Installer: ' + start + ' ' + offer + '\nCustomer: ' + choice)).toEqual([['Loft', 1]]);
  expect(await price('Installer: ' + start + ' The unit slides in easily. ' + offer + '\nCustomer: ' + choice)).toEqual(
    [['Loft', 1]],
  );
  expect(await price('Sam  0:12\n' + start + ' ' + offer + '\n\nTaylor  0:25\n' + choice)).toEqual([['Loft', 1]]);
  expect(await price('Speaker 2: ' + start + ' ' + offer + '\nSpeaker 1: ' + choice)).toEqual([['Loft', 1]]);
});

it.each([
  'Please include both if there is room.',
  'Maybe order both.',
  'Please include both as an option.',
  'I will supply both.',
  'Yes, that sounds good.',
  'Please include the amplifier.',
  'Order both instead of the streamer.',
  'Order all of the amplifiers.',
])('does not transfer the room without an approval of the entire offer (%s)', async (reply) => {
  expect(await price('Installer: ' + start + ' ' + offer + '\nCustomer: ' + reply, reply)).toEqual([]);
});

it('requires both citations, the same installation, an independent buyer and no hidden change', async () => {
  const proposal = 'Installer: ' + start + ' ' + offer;
  const answer = '\nCustomer: ' + choice;
  expect(await price(proposal + answer, choice, 'Loft', false)).toEqual([]);
  expect(await price(proposal + '\nInstaller: ' + choice)).toEqual([]);
  expect(await price('Jo  0:01\n' + start + ' ' + offer + '\nJo  0:13\n' + choice)).toEqual([]);
  expect(await price(proposal + ' No, that price is too high.' + answer)).toEqual([]);
  expect(await price('The Library is blue. ' + proposal + answer, choice, 'Library')).toEqual([]);
  expect(await price('Installer: ' + start + ' We are moving into the Office. ' + offer + answer)).toEqual([]);
  expect(await price('Installer: ' + start + ' This next part is for the Office. ' + offer + answer)).toEqual([]);
  expect(await price('Installer: ' + start + ' We can add a display. ' + offer + answer)).toEqual([]);
  expect(await price('Installer: ' + start + ' This next one is optional. ' + offer + answer)).toEqual([]);
  expect(await price('Installer: ' + start + ' This next part is for Reception. ' + offer + answer)).toEqual([]);
  expect(await price('Installer: ' + start + ' At Home Office now. ' + offer + answer)).toEqual([]);
  expect(await price('Installer: ' + start + ' In Reception now. ' + offer + answer)).toEqual([]);
  expect(await price(proposal + answer + ' Cancel the streamer.')).toEqual([]);
});
