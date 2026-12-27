import { expect, it } from 'vitest';
import { cleanTranscript } from '../../server/proposals/consultations/design';
import { packagedQuantity } from '../../server/proposals/consultations/order-units';

const shelf = { manufacturer: 'Vale', name: 'Vale North Bookshelf Speakers (Pair)', sku: 'VN', model: 'North', unit: 'Each' };
const wall = { ...shelf, manufacturer:'Vale Commercial', name: 'Vale Tone 45 Speakers (White, Pair)', sku: 'T45-W', model: 'Tone 45' };
function check(stock: typeof shelf, transcript: string[], room: string, quantity: number, rooms = [room], quotes = transcript, raw?: string) {
  // Readers often cite the decision before its context.
  return packagedQuantity(stock, quantity, [...quotes].reverse(), {
    room, transcript, raw, byQuote: new Map(quotes.map(q => [q, new Set(rooms)])),
  });
}

const offer = 'Installer: How about a pair of walnut Vale North bookshelf speakers for the rear channels?';
const placement = 'One on each shelf behind the sofa.';
const wire = 'The old speaker wires are already there.';
const yes = "Client: Those will fit, let's do that.";

it('counts a cited, accepted pair once and retains the exact product offer', () => {
  for (const quantity of [1, 2])
    expect(check(shelf, [offer, placement, wire, yes], 'Loft', quantity))
      .toMatchObject({ quote:offer, confirmedOffer:offer, physical:2, sales:1 });
  expect(check({ ...shelf, model:'North | White' }, [offer,yes], 'Loft', 1)).toBeNull();
  expect(check(shelf, [offer, 'Yes, go ahead with that pair.'], 'Loft', 3)).toBeNull();
});

it.each([
  [offer], [yes, offer], [offer, yes, yes], [offer, 'Would that fit?'], [offer, "Let's do that if the price is right."],
  [offer, 'We already own a pair.', yes], [offer, 'I will bring those.', yes],
  [offer, 'One in the loft and one in the study.', yes], [offer, 'Or would you prefer the towers?', yes],
  [offer, 'Make that four instead.', yes], [offer, 'Add a second pair.', yes],
  [offer.replace('North', 'North Plus'), yes], [offer.replace('rear channels', 'loft annex'), yes],
  [offer.replace('rear channels', 'study'), yes], [offer.replace('walnut', 'our old'), yes],
  [offer.replace('channels?', 'channels and a new subwoofer?'), yes],
])('holds ambiguous or unsupported offers (%s)', (...transcript) => {
  expect(check(shelf, transcript, 'Loft', 1)).toBeNull();
});

it('does not skip an uncited change between an offer and a response', () => {
  expect(check(shelf, [offer, 'Or we could do the outdoor version.', yes], 'Loft', 1, ['Loft'], [offer,yes])).toBeNull();
});

const choice = 'We liked the white Vale Tone 45 speakers at the shop.';
const split = 'Two of those in the Reading Room would give us better coverage, with four more across the Gallery.';
const decision = "Let's order those six white Tone 45s as proposed.";
const rooms = ['Gallery', 'Reading Room'];

it('reconciles one approved physical total with every room before selling complete packages', () => {
  const exchange = [choice,split,decision];
  expect(check(wall, exchange, 'Gallery', 2, rooms)).toMatchObject({ quote:split, physical:4, sales:2 });
  expect(check(wall, exchange, 'Reading Room', 2, rooms)).toMatchObject({ quote:split, physical:2, sales:1 });
  expect(check(wall, exchange, 'Gallery', 6, rooms)).toBeNull();
  expect(check(wall, exchange, 'Gallery', 2)).toBeNull();
});

it.each([
  [choice,split], [choice,decision,split], [choice,split,decision.replace('six','eight')],
  [choice,split,decision.replace('six','zero')], [choice,split,decision.replace('45s','46s')], [choice,split,decision.replace('white','black')],
  [choice,split,decision.replace('as proposed', 'if the wiring works')],
  [choice,split.replace('Gallery','Reading Room'),decision], [choice,split.replace('Gallery','Gallery Annex'),decision],
  [choice,split.replace('four','three').replace('Two','Three'),decision],
  [choice,split.replace('with','or'),decision], [choice,split.replace('more','existing'),decision],
  [choice,split,'We already have two of them.',decision],
  [choice,split,decision, 'Actually order two more speakers.'],
])('requires unambiguous room counts, ownership and a matching final order (%s)', (...transcript) => {
  for (const room of rooms) expect(check(wall, transcript, room, 2, rooms)).toBeNull();
});

it('checks a different product, a direct destination and a short immediate reply', () => {
  const stock = { ...shelf, manufacturer:'Aldo', name:'Aldo GR8 Patio Speakers', unit:'Pair', model:'GR8', sku:'GP8' };
  const question = 'Would you like one pair of Aldo GR8 patio speakers on the west terrace?';
  const approval = 'Please include them.';
  expect(check(stock, [question,approval], 'West Terrace', 2)).toMatchObject({ sales:1, physical:2, quote:question });
  expect(check(stock, [question,approval], 'Terrace', 1)).toBeNull();
  expect(check(stock, [question,approval], 'West Terrace', 1, ['West Terrace','Roof'])).toBeNull();
});

it('uses each room once when a later order confirms three zones of a different speaker', () => {
  const stock = { ...shelf, manufacturer:'Aspen', name:'Aspen OX2 Speakers (Pair)', model:'OX2', sku:'O-2' };
  const exchange = ['I like the Aspen OX2 speakers.', 'We could put six in the showroom, four in the lobby and two in the hall.', 'Please buy twelve Aspen OX2s.'];
  const zones = ['Lobby', 'Showroom', 'Hall'];
  for (const [i,room] of zones.entries()) {
    const sales = [2,3,1][i];
    expect(check(stock, exchange, room, sales, zones)).toMatchObject({ sales, physical:2*sales, quote:exchange[1] });
  }
  expect(check(stock, exchange, 'Lobby', 2, zones.slice(0,2))).toBeNull();
  expect(check(stock, exchange, 'Hall', 1, [...zones,'Booth'])).toBeNull();
});

it.each(["I'll buy those myself.", "I don't want those.", 'Only if they fit.', 'We own those speakers.', "We'll purchase them ourselves.", 'Actually, skip those.', 'Cancel that.', 'Make that four instead.', 'Add another pair.', "We'll bring our own.", 'We already have those.'])(
  'holds a purchase when the next uncited statement reverses it (%s)', change => {
    const citedPair = [offer,placement,yes];
    const citedSplit = [choice,split,decision];
    expect(check(shelf, [...citedPair,change], 'Loft', 1, ['Loft'], citedPair)).toBeNull();
    expect(check(wall, [...citedSplit,change], 'Gallery', 2, rooms, citedSplit)).toBeNull();
  },
);

it('leaves a separate declined accessory out of the speaker decision', () => {
  const cited = [offer,yes];
  expect(check(shelf, [...cited, 'Skip the subwoofer.'], 'Loft', 1, ['Loft'], cited))
    .toMatchObject({ sales:1, physical:2 });
});


it.each(['Installer', 'Designer', 'Integrator', 'Estimator', 'Sales rep'])(
  'does not treat an instruction from %s as customer acceptance', actor => {
    expect(check(shelf, [offer, actor + ": Let's order them."], 'Loft', 1)).toBeNull();
    expect(check(wall, [choice,split,actor + ': ' + decision], 'Gallery', 2, rooms)).toBeNull();
  },
);

function readPair(raw: string) {
  const transcript = cleanTranscript(raw);
  return check(shelf, transcript, 'Loft', 1, ['Loft'], [transcript[0], transcript.find(q => q.includes("let's do that"))!], raw);
}

it('rejects a same-voice instruction even when numbered speakers disappear from evidence', () => {
  const question = offer.replace('Installer:', 'Speaker 1:');
  const answer = yes.replace('Client:', 'Speaker 1:');
  expect(readPair(question + '\n' + answer)).toBeNull();
  expect(readPair(question + '\n' + answer.replace('1:', '2:'))).toMatchObject({ sales:1 });
  expect(readPair(offer + " Yes, let's do that.")).toBeNull();
});

it.each([
  [offer, 'Only if that is within our budget.', yes],
  [offer, yes, "At that price I'll buy those myself."],
  [offer, yes, 'Only if the price comes down.'],
  [offer, yes, "I don't want those at that price."],
  [offer, yes, 'If the price goes up, skip those.'],
  [offer, yes, 'The chairs will stay.', 'Skip the Vale North bookshelf speakers at that price.'],
])('uses hidden or subsequent reversals only to veto (%j)', (...lines) => {
  const raw = lines.join('\n');
  expect(cleanTranscript(raw)).not.toContain(lines.find(s => /budget|price/.test(s)));
  expect(readPair(raw)).toBeNull();
});

it.each([
  'We already have that receiver.',
  'We already have our own receiver.',
  'Should we get stands for those?',
  'I already have speaker wire for them.',
  "I don't want new cables for the speakers.",
  "I don't want those ceiling speakers.",
  "I'll buy the subwoofer myself.",
  'If the price goes up, skip the projector.',
  'Should we order those little outdoor speakers too?',
])('keeps an approved pair when the next remark concerns another device (%s)', other => {
  expect(readPair([offer, placement, wire, yes, other].join('\n'))).toMatchObject({ quote:offer, sales:1 });
});

it('does not use unscreened words as the missing acceptance', () => {
  expect(check(shelf, [offer], 'Loft', 1, ['Loft'], [offer], offer + '\n' + yes)).toBeNull();
});


it.each([
  'Those are mine.',
  "Those aren't on the order.",
  'Leave those off.',
  'Cancel those for now.',
  "I'll buy those from someone else.",
  'We will supply the bookshelf speakers.',
  "I don't want the speakers.",
  'No, skip the pair.',
  "Actually, we'll supply the speakers ourselves.",
])('treats a withdrawal of the speaker purchase as a veto (%s)', change => {
  expect(readPair([offer,yes,change].join('\n'))).toBeNull();
});

it('checks for filtering between the model and the suggested room allocation', () => {
  const stated = [choice, split, decision];
  const hidden = 'We already ordered those at a different price.';
  const raw = [choice, hidden, split, decision].join('\n');
  expect(cleanTranscript(raw)).toEqual(stated);
  expect(check(wall, stated, 'Gallery', 2, rooms, stated, raw)).toBeNull();
});
