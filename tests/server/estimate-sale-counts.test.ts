import { expect, it } from 'vitest';
import { cleanTranscript } from '../../server/proposals/consultations/design';
import { packageSize, packagedQuantity } from '../../server/proposals/consultations/order-units';

const speakers = { name:'Linden R85 Alto Tower Speakers (Oak, Pair)', manufacturer:'Linden Audio',
  sku:'LND-R85-O', model:'R85 Alto 3-Way Tower | Oak', unit:'Each' };
const parts = { name:'Aspen Wall Anchors (12-Pack)', manufacturer:'Aspen', model:'AW12', sku:'ASP-AW12', unit:'Pack' };
const room = 'Music Hall';

function read(stock: typeof parts, quantity:number, raw:string, indices?:number[], rooms = [room]) {
  const transcript = cleanTranscript(raw);
  const quotes = indices ? indices.map(i => transcript[i]) : [...transcript].reverse();
  return packagedQuantity(stock, quantity, quotes, { room, raw, transcript,
    byQuote:new Map(quotes.map(q => [q, new Set(rooms)])) });
}

const offer = 'Installer: In the Music Hall the front left and right would be a single pair of oak Linden R85 Alto tower speakers.';
const reply = 'Customer: Yes, bring that pair of R85 Altos and the one C90 center.';
const context = 'One tower on either side. We can add a C90 for the center.';

it('ties a named pair to its own order, separately from another item in the same exchange', () => {
  const raw = offer + ' ' + context + '\n' + reply;
  for (const quantity of [1, 2]) {
    expect(read(speakers, quantity, raw, [3,0,1])).toMatchObject({ sales:1, physical:2, quote:offer, confirmedOffer:offer });
    const variant = { ...speakers, name:'Linden R85 Alto Tower Speakers (Oak)', unit:'Pair' };
    const alternative = offer.replace('front left and right', 'rear channels');
    expect(read(variant, quantity, alternative+'\nOwner: Please include the pair of Linden R85 Alto.'))
      .toMatchObject({ sales:1, physical:2, quote:alternative });
  }
  expect(read(speakers, 3, raw, [3,0])).toBeNull();
  expect(read(speakers, 1, raw, [0])).toBeNull();
  expect(read(speakers, 1, raw, [0,3], [room,'Loft'])).toBeNull();
});

it('keeps incompatible offers, conflicting counts and unconfirmed or withdrawn orders on hold', () => {
  for (const source of [
    offer.replace('Music Hall','Music Hall Annex'), offer.replace('Linden','Poplar'), offer.replace('oak','white'),
    offer.replace('Alto','Alto Plus'), offer.replace('tower speakers','tower speakers if approved'),
    offer+' We could also get the white model.', offer+' We need two pairs.',
  ]) expect(read(speakers, 1, source+'\n'+reply), source).toBeNull();
  for (const answer of [
    reply.replace('R85','R58'), reply.replace('Customer','Installer'), reply.replace('C90','R85'),
    reply.replace('that pair','two pairs'), reply.replace('bring','skip'), reply.replace('Altos','Altos if available'),
    'Owner: Sounds good.', 'Owner: I will order that pair of R85 Altos.',
  ]) expect(read(speakers, 1, offer+'\n'+answer), answer).toBeNull();
  for (const change of ['Actually make that two pairs.', 'Just one speaker.', "We'll supply those ourselves.", 'Only if approved.', 'Cancel that.']) {
    expect(read(speakers, 1, offer+'\n'+reply+' '+change, [0,1]), change).toBeNull();
    expect(read(speakers, 1, offer+' '+change+'\n'+reply, [0,2]), change).toBeNull();
  }
});

it('does not read a part number suffix as a plural', () => {
  const stock = { ...speakers, name:'Linden R85 Tower Speakers (Oak, Pair)', model:'R85' };
  const line = offer.replace('R85 Alto','R85')+'\nOwner: Order that pair of ';
  expect(read(stock, 1, line + 'R85.')).toMatchObject({ sales:1, physical:2 });
  expect(read(stock, 1, line + 'R85S.')).toBeNull();
});

it('recognizes a channel assignment after the complete destination only for speakers', () => {
  const order = 'One pair of oak Linden R85 Alto tower speakers for the Music Hall surrounds, please.';
  expect(read(speakers, 1, order+' Keep our stands.')).toMatchObject({ sales:1, quote:order });
  expect(read(speakers, 2, order.replace('surrounds','rear channels'))).toMatchObject({ sales:1 });
  for (const bad of [order.replace('Music Hall','Hall'), order.replace('Hall','Hall Annex'), order.replace('please','if approved'),
    order.replace('Linden','Maple'), order.replace('R85','R86'), order+' Just one speaker.',
    order+' Cancel those.', order+' I will provide the speakers.'])
    expect(read(speakers, 1, bad, [0]), bad).toBeNull();
  expect(read(parts, 1, 'One pack of Aspen wall anchors for the Music Hall surrounds.')).toBeNull();
});

const buy = 'Please include three full packs of the Aspen wall anchors, twelve in a pack.';
const use = 'Install twenty-nine and leave the other seven.';
it('keeps the ordered sales count distinct from the installed and spare pieces', () => {
  for (const quantity of [3,36]) {
    for (const stock of [parts,{...parts,unit:'Each'}]) {
      expect(read(stock, quantity, buy+' '+use)).toMatchObject({ sales:3, physical:36, quote:buy, rounding:undefined });
      expect(read(stock, quantity, 'Get three complete cartons of Aspen wall anchors, 12 per carton.'))
        .toMatchObject({ sales:3, physical:36 });
    }
  }
  expect(read(parts, 1, 'Order one whole box of Aspen wall anchors.')).toMatchObject({ sales:1, physical:12 });
  for (const n of [1,7,12,29]) expect(read(parts, n, buy+' '+use)).toBeNull();
});

it('does not infer a sale from conflicting pack sizes, responsibility, counts or destinations', () => {
  for (const bad of [
    buy.replace('twelve', 'six'), buy.replace('twelve', 'eight in a pack, twelve'), buy+' No more than one.', buy.replace('Aspen','Juniper'), buy.replace('full','partial'),
    buy.replace('include','skip'), buy.replace('Please include','I will supply'), buy.replace('pack.','pack if approved.'),
    buy.replace('anchors,','anchors for the Loft,'), buy+' '+use.replace('seven','six'), buy+' Cancel those.',
    buy+' Make that two packs.', buy+' I will bring those.', buy+' That makes four cartons.',
  ]) expect(read(parts, 3, bad, [0]), bad).toBeNull();
  expect(read(parts, 3, buy, [0], [room,'Loft'])).toBeNull();
  for (const unit of ['Pair','Meter','Per quote']) expect(packageSize({...parts,unit})).toBeNull();
  expect(packageSize({name:'Aspen Wall Anchors',unit:'Pack'})).toBeNull();
  expect(packageSize({name:'Aspen Wall Anchors',unit:'Each'})).toBeUndefined();
});

it('keeps the confirmed package count when a relative clause refers to a separate declined item', () => {
  for (const skip of [
    'Skip the extra stands that were originally included.',
    'Remove our old bracket that was in the storage closet and reuse the shelf.',
  ]) {
    expect(read(parts, 3, buy+' '+skip, [0]), skip).toMatchObject({ sales:3, physical:36 });
  }
  for (const veto of [
    'Skip the anchors that were downstairs.', 'Remove the three packs that were included.',
    'Cancel that.', 'Drop the order that was just approved.',
    'Skip the extra stands that were originally included and cancel those too.',
  ]) expect(read(parts, 3, buy+' '+veto, [0]), veto).toBeNull();
});
