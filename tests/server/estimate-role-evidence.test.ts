import { expect, it } from 'vitest';
import type { DraftLine, DraftPlan } from '@shared/schema/consultations';
import { cleanTranscript, compileDesign, type Requirement } from '../../server/proposals/consultations/design';
import { adjacentTurns, selfApproval, voiceAt } from '../../server/proposals/consultations/order-veto';

function order(role: Requirement['role'], words: string, quantity = 1, room = 'Studio', cites?: number[]) {
  const catalog: DraftLine[] = [
    ['WB-800-IPVM-6', 'WattBox 800 6 outlet power strip'],
    ['WB-800-IPVM-12', 'WattBox 800 12 outlet power strip'],
    ['D89', 'Origin Acoustics Director Ceiling Speaker'],
    ['D101', 'Origin Acoustics Director Ceiling Speaker'],
  ].map(([sku,name]) => ({
    key:sku, productId:sku, name, sku, manufacturer:name.startsWith('Origin') ? 'Origin Acoustics' : 'WattBox', source:'pricelist',
    system:'', category:name, model:sku, quantity:1, room:'', note:'', priceCents:20000,
    costCents:10000, msrpCents:null, taxable:true, imageUrl:'', laborHoursPerUnit:1,
  }));
  const plan: DraftPlan = {
    title: '', scope: '', summary: '', rooms: [], lines: [], assumptions: [], openQuestions: [], labor: [], finished: false,
  };
  compileDesign(plan,[{role, room, state:'include', quantity, model:'', cites:cites ?? cleanTranscript(words).map((_,i)=>i+1)}],
    catalog,words,[],[]);
  return plan.lines.map(l => [l.sku,l.quantity]);
}

it('distinguishes avoiding a task from cancelling or conditioning a confirmed product', () => {
  const stem = 'Install the twelve outlet WattBox in the Studio';
  expect(order('power',stem+' so you can reset equipment without getting up.')).toContainEqual(['WB-800-IPVM-12',1]);
  expect(order('power',stem+' so they can connect without leaving the building.')).toContainEqual(['WB-800-IPVM-12',1]);
  for (const s of [
    'Use my WattBox so I can reset equipment without getting up.',
    'Install the old WattBox so I can reset equipment without getting up.',
    'The electricians will install the WattBox so they can work without leaving.',
    'We might install the WattBox so we can reset equipment without getting up.',
    'Do not add the WattBox so we can work without leaving the building.',
    stem+' so we can proceed without paying for it.',
    stem+' so we can finish without installing a power strip.',
    stem+' so I can work without leaving if it fits.',
    stem+' so you can work without leaving, but skip it for now.',
    'We have a WattBox so we can reset equipment without getting up.',
  ]) expect(order('power',s),s).toEqual([]);
});

it('keeps speaker evidence above the line separate from a timestamp or a skipped reply', () => {
  const offer = 'I can use a ceiling speaker.';
  const yes = 'Order that unit.';
  const text = 'Taylor  02:44\n'+offer+'\n\nChris Ray  03:09\n'+yes;
  expect(voiceAt(text,text.indexOf(offer),offer)).toBe('taylor');
  expect(voiceAt(text,text.indexOf(yes),yes)).toBe('chris ray');
  expect(adjacentTurns(text,offer,yes)).toBe(true);
  expect(selfApproval(text,offer,yes,true)).toBe(false);
  for (const label of ['Taylor', 'Installer', 'Speaker 1', 'No', '']) {
    expect(selfApproval(text.replace('Chris Ray',label),offer,yes,true)).toBe(true);
  }
  for (const insert of ['No.\n', 'Jess 03:04\nNot here.\n', 'Hold Off 02:46\n']) {
    expect(adjacentTurns(text.replace('Chris',insert+'Chris'),offer,yes)).toBe(false);
  }
  expect(adjacentTurns(text.replace('Chris Ray','No'),offer,yes)).toBe(false);
  expect(selfApproval(text.replace('03:09','03:69'),offer,yes,true)).toBe(true);
  expect(voiceAt('Ray 01:04\nDifferent line.\n'+yes, 'Ray 01:04\nDifferent line.\n'.length,yes)).toBeUndefined();
});

const offer = "I'd suggest ceiling speakers, D89, four of those.";
const subject = 'The studio is where we want the ceiling speakers.';
const decision = 'Include those four.';
const conversation = ['Installer  12:06',offer,'Buyer  12:29',subject+' '+decision].join('\n');
it('accepts a spoken count after the model confirmed by its buyer and room', () => {
  expect(order('ceilingSpeaker',conversation,4)).toContainEqual(['D89',4]);
  const namedRoom = conversation.replace(subject, 'We want ceiling speakers in the studio.');
  expect(order('ceilingSpeaker',namedRoom,4)).toContainEqual(['D89',4]);
  const direct = ['Installer: I recommend ceiling speakers D89, four of them.', 'Customer: Please install these four speakers in the Studio.'].join(' ');
  expect(order('ceilingSpeaker',direct,4)).toContainEqual(['D89',4]);
  expect(order('ceilingSpeaker',direct.replace('the Studio', 'the West Studio'),4)).toEqual([]);
  const next = conversation.replace('D89','D101').replaceAll('four','three').replace('studio','lobby');
  expect(order('ceilingSpeaker',next,3,'Lobby')).toContainEqual(['D101',3]);
});

it.each([
  conversation.replace('Buyer','Installer'),
  conversation.replace(' '+decision,'\n'+decision),
  conversation.replace('Buyer','Technician'),
  conversation.replace(subject,'The kitchen is where we want the ceiling speakers.'),
  conversation.replace(subject,'We also need the amplifiers for the Studio.'),
  conversation.replace(subject,'Put the ceiling speakers in the West Studio.'),
  conversation.replace(subject,'We want the ceiling speakers in the Studio Loft.'),
  conversation.replace(subject,'We want ceiling speakers in the Studio plus the den.'),
  conversation.replace(subject,'The Studio needs speaker brackets.'),
  conversation.replace(subject,'We need brackets for the speakers in the Studio.'),
  conversation.replace(subject,'The Studio has four speakers.'),
  conversation.replace(subject,'The Studio has new ceiling speakers.'),
  conversation.replace('Buyer  12:29','Instead use the Polk RC18i.\nBuyer  12:29'),
  conversation.replace(subject,'The speakers are going into the Studio and the Den.'),
  conversation.replace(subject,'We should use other speakers for the Studio.'),
  conversation.replace(decision,'Include those four and the three additional speakers.'),
  conversation.replace(decision,'Order those four and the one sub only if it fits.'),
  conversation+'\nBuyer 12:49\nChange that to two.',
  conversation+'\nCustomer: Take it off the order.',
  conversation+'\nMake it two instead.',
  conversation.replace(offer,"I suggest ceiling speakers for the pantry, D89, four of those."),
  conversation.replace(subject,'We will supply the speakers in the Studio.'),
  conversation.replace('four of those','five of those'),
  conversation.replace(decision,'Include those five.'),
  conversation.replace(decision,'Include those four only if they fit.'),
  conversation.replace(decision,'Include those four mounting rings.'),
  conversation.replace(decision,'We already own those four.'),
  conversation.replace(offer,"We could install my speakers, D89, four of those."),
  conversation.replace(offer,"We can use our speakers, D89, four of those."),
  conversation.replace(offer,'Last year we installed ceiling speakers, D89, four of those.'),
  conversation.replace('D89,','D89 brackets,'),
  conversation.replace(subject,'Cancel those. '+subject),
  conversation+'\nNever mind.',
  conversation+'\nI will supply those four speakers.',
])('does not infer an order or borrow a count from another decision (%#)', text => {
  expect(order('ceilingSpeaker',text,4)).toEqual([]);
});

it('applies immediate withdrawals to direct orders even across a recorded speaker change', () => {
  const stem = 'Install the twelve outlet WattBox in the Studio';
  for (const words of [stem+'.',stem+' so you can reset everything without leaving.']) {
    const withReply = (s: string) => order('power','Alex  1:07\n'+words+'\n\nJean  1:20\n'+s,1,'Studio',[2]);
    for (const s of ['Cancel that.', 'Never mind.', 'Do not include it.', 'I already have that.', 'Take it off the order.']) {
      expect(withReply(s),s).toEqual([]);
      expect(order('power',words+' '+s,1,'Studio',[1]),s).toEqual([]);
    }
    for (const other of ['Skip the television.', 'Do not add the pendant above it.',
      'No, she wants to install the television above it.', 'Do not include the amplifiers that were discussed yesterday.']) {
      expect(withReply(other),other).toContainEqual(['WB-800-IPVM-12',1]);
    }
    expect(withReply('How about a new television? Never mind.')).toContainEqual(['WB-800-IPVM-12',1]);
  }
});
