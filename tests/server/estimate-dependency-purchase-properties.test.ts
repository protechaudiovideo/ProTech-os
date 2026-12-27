// Deterministic cross-product of independent device families, quantities and speaker labels.
// No source recordings, database, model or app setup is used.
import { expect, test } from 'vitest';
import { checkDependencies } from '../../server/proposals/consultations/estimate-dependencies';
const devices = [
  ['projectors', 'projector'],
  ['door locks', 'smart lock'],
  ['cameras', 'camera'],
  ['speakers', 'speaker'],
  ['subwoofers', 'subwoofer'],
  ['displays', 'TV'],
  ['access points', 'access point'],
  ['soundbars', 'soundbar'],
] as const;

type Line = { name: string; quantity: number; sku: string };
type State = Record<string, number>;
function check(group: string, text: string, expected: State = {}, lines: Line[] = []) {
  const gaps = checkDependencies({ summary: '', scope: '', lines }, text).filter(g => g.key.startsWith('scope.'));
  const actual = Object.fromEntries(gaps.map(g => [g.key.slice(6), Number(g.question.match(/indicates (\d+)/)?.[1])]));
  expect(actual, group + ' — ' + text).toEqual(expected);
  for (const gap of gaps) {
    expect(gap.critical, group).toBe(true);
    expect(gap.searches.length > 0, group).toBe(lines.length === 0);
  }
}
for (const [i, [key, noun]] of devices.entries()) {
  const [other, alt] = devices[(i + 3) % devices.length];
  test('Distinguish equipment orders from other mentions of ' + key, () => {
    for (const [j, n] of [2, 4, 7].entries()) {
      const prefix = ['', 'Customer: ', '[03:27] Speaker 2: '][j];
      const item = n + ' ' + noun + 's';
      const order = 'Order ' + item + '.';
      const expected = {[key]: n};
      const various = {[key]: n, [other]: 3};
      const list = (qty: number) => [{ sku: 'FIXTURE', name: noun, quantity: qty }];
      for (const [reason, background] of [
        ['app pairing', 'Please add my ' + item + ' to the app.'],
        ['support', 'I need help reconnecting my ' + item + '.'],
        ['accessory', 'I need a replacement remote for my ' + item + '.'],
        ['past install', 'We put in ' + item + ' last year.'],
        ['owner purchase', 'Install the ' + item + ' I bought.'],
        ['prefix condition', 'If the owner approves, add ' + item + '.'],
        ['then condition', 'If the budget allows then install ' + item + '.'],
        ['suffix condition', 'Order ' + item + ' only if the board approves.'],
        ['alternative', 'We can either order ' + item + ' or 3 ' + alt + 's.'],
        ['already owned', 'Install the ' + item + ' we already own.'],
      ]) {
        check('negative ' + reason, prefix + background);
        check('control after ' + reason, prefix + background + ' ' + order, expected);
        check('control before ' + reason, order + '\n' + prefix + background, expected);
        check('control independent ' + reason, prefix + background + ' Add 3 ' + alt + 's.', {[other]: 3});
      }
      check('order quantity', prefix + 'Place an order for ' + item + '.', expected);
      check('condition immaterial', prefix + 'Even if the price changes, order ' + item + '.', expected);
      check('order missing', prefix + order, expected);
      check('order covered', prefix + order, {}, list(n));
      check('order short', prefix + order, expected, list(n - 1));
      check('app vs quote', prefix + 'Please add ' + item + ' to the quote.', expected);
      check('replacement', prefix + 'Replace the ' + item + ' I bought.', expected);
      check('two purchases', prefix + 'Order ' + item + ' and install 3 ' + alt + 's.', various);
      check('alternate colors', prefix + 'Order ' + item + ' in either white or black.', expected);
      check('independent conditional', prefix + 'Order ' + item + ' even if the price changes.', expected);
      check('correction down', prefix + order + ' Actually, install just 1 ' + noun + '.', {[key]:1});
      check('correction up', prefix + 'Order 1 ' + noun + '. Correction, install ' + item + '.', expected);
      check('withdrawal', prefix + order + ' Take the ' + noun + 's off the order.');
      check('withdrawal unrelated', prefix + order + ' Order 3 ' + alt + 's. Leave the ' + alt + 's off the quote.', expected);
      check('negated withdrawal', prefix + order + " Don't take the " + noun + 's off the order.', expected);
      check('hypothetical withdrawal', prefix + order + ' If the board objects, take the ' + noun + 's off the order.', expected);
      check('swap', prefix + order + ' Order 3 ' + alt + 's instead of the ' + noun + 's.', {[other]:3});
      check('choice later chosen', prefix + 'We can either order ' + item + ' or 3 ' + alt + 's. Order 3 ' + alt + 's.', {[other]:3});
      check('room quantities', prefix + 'Order ' + item + ' in the garage. Order 1 ' + noun + ' in the office.', {[key]:n+1});
      check('mixed conditional', prefix + 'Order ' + item + ' but add 3 ' + alt + 's only if the board approves.', expected);
      check('direct install', prefix + 'Install ' + item + '.', expected);
    }
  });
}

for (const [key, noun] of [['cameras','camera'],['projectors','projector'],['door locks','smart lock'],['speakers','speaker']]) {
  test('Apply only explicit, bounded revisions to ' + key, () => {
  const request = 'Order three '+noun+'s. ';
  const rooms = 'Order two '+noun+'s in the office. Order one '+noun+' in the garage. ';
  const cases: [string,number][] = [
    [request+'Take one '+noun+' off the order.',2],
    [request+'Take two '+noun+'s off the order.',1],
    [request+'If the budget changes take one '+noun+' off the order.',3],
    [request+'Do not take one '+noun+' off the order.',3],
    [request+'Take four '+noun+'s off the order.',3],
    [request+'Make that two.',2],
    [request+'Actually, make that four.',4],
    [request+'We are talking about lamps now. Make that two.',3],
    [request+'The client said to take the '+noun+'s off the order.',0],
    [request+'The client did not say to take the '+noun+'s off the order.',3],
    [request+'The client might take the '+noun+'s off the order.',3],
    [rooms+'Actually, install two '+noun+'s in the garage.',4],
    [rooms+'Take the '+noun+' in the garage off the quote.',2],
    [rooms+'Take the '+noun+' in the kitchen off the quote.',3],
    [rooms+'Take one '+noun+' in the office off the quote.',2],
    [rooms+'Take the '+noun+'s in the office off the quote.',1],
    [rooms+'Take the '+noun+' in the office off the quote.',3],
    [rooms+'Do not take the '+noun+' in the garage off the quote.',3],
    [rooms+'If approval fails, take the '+noun+' in the garage off the quote.',3],
    [rooms+'Take the '+noun+' in the garage off the quote if the client declines.',3],
  ];
  for (const [text, n] of cases) check('bounded change', text, n ? {[key]: n} : {});
  });
}

test('confirmed equipment series numbers are independent of the ordered count', () => {
  const listed = [{ name:'Fairview Studio 18 Speakers (Pair)', sku:'FV18', quantity:1 }];
  check('numeric series','Order a pair of Fairview Studio 18 speakers.',{},listed);
  check('multiple numeric series','Order three pairs of Fairview Studio 18 speakers.',{speakers:6},listed);
  check('retained explicit demand','Supply 18 speakers.',{speakers:18},listed);
  check('one model among several rooms','Supply two Fairview Studio 18 speakers in the kitchen. Add two speakers in the bedroom.',
    {speakers:4},listed);
  check('confirmed hold','Buy a camera. Hold the camera until we agree.');
  check('unrelated hold','Buy three cameras. Hold the camera in the garage until after wiring.',{cameras:3});
  check('new order after hold','Buy a projector. Hold the projector for now. Actually order two projectors.',{projectors:2});
});

test('a retained network gateway is not a new order, but a later replacement still matters', () => {
  const gaps = (text:string) => checkDependencies({summary:'',scope:'',lines:[
    {name:'Wireless Access Point',sku:'AP',quantity:4}
  ]},text).some(g=>g.key==='network.router');
  expect(gaps('Keep our gateway and existing Wi-Fi controller.')).toBe(false);
  expect(gaps('Keep our gateway and existing Wi-Fi controller. Actually add a new router.')).toBe(true);
  expect(gaps('Keep our alarm gateway and Wi-Fi controller.')).toBe(true);
});
