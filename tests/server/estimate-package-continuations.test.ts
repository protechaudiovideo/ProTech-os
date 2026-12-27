import { expect, it } from 'vitest';
import { cleanTranscript } from '../../server/proposals/consultations/design';
import { packagedQuantity } from '../../server/proposals/consultations/order-units';

const speakers = {
  name: 'Vale Echo 42 Speakers (Black, Pair)', manufacturer: 'Vale Commercial',
  sku: 'VE42-3-B', model: 'Echo 42-3 (Pair - Black)', unit: 'Each',
};
const parts = {
  name: 'Juniper Anchor Screws (8-Pack)', manufacturer: 'Juniper',
  sku: 'JA80', model: 'JA80', unit: 'Pack',
};
const location = 'North Gallery';
const declaration = 'The black Echo 42-3s come in pairs.';
const sale = 'Please order three pairs for the North Gallery.';
const inRoom = 'Get four black Vale Echo 42-3 speakers in here.';
const recap = "That'll be two pairs.";

function count(stock: typeof speakers, quantity: number, room: string, raw: string[], cites: string[], rooms = [room]) {
  const text = raw.join('\n');
  const transcript = cleanTranscript(text);
  return packagedQuantity(stock, quantity, cites, {
    room, raw: text, transcript, byQuote: new Map(cites.map(q => [q, new Set(rooms)])),
  });
}

it('uses a cited selling unit directly after its model, irrespective of citation order', () => {
  const spoken = [declaration, sale];
  for (const n of [3, 6]) {
    expect(count(speakers, n, location, spoken, [sale, declaration]))
      .toMatchObject({ sales:3, physical:6, quote:sale });
  }
  expect(count(speakers, 4, location, spoken, spoken)).toBeNull();
  expect(count(speakers, 3, location, spoken, [sale])).toBeNull();
  expect(count(speakers, 3, location, spoken, spoken, [location,'South Gallery'])).toBeNull();
});

it('uses the same rule for fixed-count hardware packs and a catalog unit of Pair', () => {
  const order = ['Juniper JA80 screws are sold in packs of eight.', 'Include two packs in the shed.'];
  const recap = ['JA80 screws ship in eight-packs.', order[1], "That's two packs."];
  expect(count(parts, 2, 'Shed', recap, recap)).toMatchObject({sales:2, physical:16});
  expect(count(parts, 16, 'Shed', order, order)).toMatchObject({sales:2, physical:16, quote:order[1]});
  for (const statement of ['Juniper JA80 screws are sold in packs of six.', 'Juniper JA80 screws are sold in pairs.']) {
    const bad = [statement, order[1]];
    expect(count(parts, 2, 'Shed', bad, bad)).toBeNull();
  }
  const unit = { ...speakers, name:'Vale Echo 42 Speakers', unit:'Pair' };
  expect(count(unit, 3, location, [declaration,sale], [declaration,sale])).toMatchObject({ sales:3, physical:6 });
});

it('checks a shortened destination against the full spoken room and the physical count', () => {
  const order = "We'll get three pairs here in North.";
  const six = 'Six should work.';
  const cites = [order, declaration, six];
  const full = 'The display is here in the North Gallery.';
  expect(count(speakers, 3, location, [six,declaration,order,full], cites)).toMatchObject({ sales:3, physical:6 });
  expect(count(speakers, 3, location, [six,declaration,order], cites)).toBeNull();
  expect(count(speakers, 3, location, [six,declaration,order,full.replace('Gallery','Gallery Annex')], cites)).toBeNull();
  const conflict = ['Eight should work.',declaration,order];
  expect(count(speakers, 3, location, [...conflict,full], conflict)).toBeNull();
});

it.each([
  [declaration, 'Order three pairs for the North Gallery Annex.'],
  [declaration.replace('42-3', '42-8'), sale],
  [declaration.replace('black', 'white'), sale],
  [declaration.replace('pairs', 'packs of six'), sale],
  [declaration, 'Maybe order three pairs for the North Gallery.'],
  [declaration, "I'll buy three pairs myself for the North Gallery."],
  [declaration, 'Those stands are sold in pairs.', sale],
  [declaration, 'We already bought those at a lower price.', sale],
  [declaration, sale, 'Only if the price is right.'],
  [declaration, sale, 'I will supply those.'],
  [sale, declaration],
])('holds incomplete or conflicting evidence in %j', (...speech) => {
  const cites = speech.filter(s => !/price|supply those|stands/.test(s));
  expect(count(speakers, 3, location, speech, cites)).toBeNull();
});

it('treats a recap as a cross-check rather than a second purchase', () => {
  const transcript = ['We are in the North Gallery.', inRoom, recap];
  for (const quantity of [2,4])
    expect(count(speakers, quantity, location, transcript, [recap,inRoom]))
      .toMatchObject({sales:2,physical:4,quote:inRoom});
  expect(count(speakers, 2, 'Gallery', transcript, [inRoom,recap])).toBeNull();
  expect(count(speakers, 2, 'South Gallery', transcript, [inRoom,recap])).toBeNull();
  expect(count(speakers, 2, location, [inRoom,recap], [inRoom,recap])).toBeNull();
  expect(count(speakers, 2, location, [transcript[0],'Now we are in the lobby.',inRoom,recap], [inRoom,recap])).toBeNull();
  expect(count(speakers, 2, location, [transcript[0],inRoom,'That is three pairs.'], [inRoom])).toBeNull();
  expect(count(speakers, 2, location, [...transcript,"Don't order those."], [inRoom,recap])).toBeNull();
});

it('will not borrow a count across rooms, a product change, a conflicting recap or an ownership reversal', () => {
  const here = 'Here in the North Gallery we have a cabinet.';
  for (const lines of [
    [here, 'Now head to the loft.', inRoom, recap],
    [here, 'Move to the loft to discuss pricing.', inRoom, recap],
    [here, inRoom.replace('black', 'white'), recap],
    [here, inRoom.replace('42-3', '42-8'), recap],
    [here, inRoom, recap.replace('pairs', 'pairs for the other room')],
    [here, inRoom, recap, 'We already have the speakers.'],
    [here, inRoom, recap, 'Add another pair.'],
  ]) {
    const order = lines.find(s => s.startsWith('Get'))!;
    expect(count(speakers, 2, location, lines, [order]), lines.join(' ')).toBeNull();
  }
});

it('preserves a single sale when one item contains a pair', () => {
  const command = 'Order one pair in the reading room.';
  const lines = [declaration, command];
  expect(count(speakers, 1, 'Reading Room', lines, lines)).toMatchObject({ sales:1, physical:2 });
  expect(count(speakers, 1, 'Reading Room', [...lines, 'Cancel the speakers.'], lines)).toBeNull();
  expect(count(speakers, 1, 'Reading Room', [...lines, 'Cancel the amplifier.'], lines))
    .toMatchObject({ sales:1, physical:2 });
});

it('checks the original intervening words and subsequent supply responsibility', () => {
  for (const speech of [
    [declaration, 'The white model is $199.', sale],
    [declaration, sale, 'Finish this room first.', 'Our electrician will supply all the speakers.'],
  ]) expect(count(speakers, 3, location, speech, [declaration, sale])).toBeNull();
});

it('distinguishes pack contents from the number of packs the buyer orders', () => {
  const info = 'Installer: Juniper anchor screws come in an eight pack.';
  const buy = 'Owner: Order three of those packs for the Shed.';
  const read = (...speech:string[]) => count(parts,3,'Shed',speech,speech);
  expect(read(info,buy)).toMatchObject({sales:3,physical:24,quote:buy});
  expect(read(info.replace('an eight pack','an 8-pack'),buy.replace('those','these')))
    .toMatchObject({sales:3,physical:24,quote:buy.replace('those','these')});
  expect(count(parts,1,'Shed',[info],[info])).toBeNull();
  for (const invalid of [
    [info.replace('eight','eleven'),buy], [info.replace('Juniper','Another'),buy],
    [info,buy.replace('Shed','Bedroom')], [info,'Hold off on those.',buy],
    [info,buy.replace('Owner','Installer')], [info,buy,'Actually, only one.'], [info,buy,'We already bought those.'],
  ]) expect(read(...invalid),invalid.join(' ')).toBeNull();
});

it('supports firm pack conversions with a matching physical count, never a suggested purchase alone', () => {
  const order = "We'll order two pairs in the North Gallery.";
  const check = (physical: string, from = 'Installer', request = order) => {
    const text = from+': ' + [physical, declaration, request].join(' ');
    const speech = cleanTranscript(text);
    return count(speakers, 2, location, [text], speech);
  };
  expect(check('Four fit that room.')).toMatchObject({sales:2, physical:4});
  expect(check('Four fit that room.', 'Customer', order.replace('order','get'))).toBeNull();
  expect(check('Five fit that room.')).toBeNull();
  expect(check('Would four fit that room?')).toBeNull();
  expect(check('Maybe four.')).toBeNull();
});
