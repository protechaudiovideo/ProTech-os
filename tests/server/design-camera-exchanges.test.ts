import { expect, it } from 'vitest';
import type { DraftLine, DraftPlan } from '@shared/schema/consultations';
import { cleanTranscript, compileDesign, type Requirement } from '../../server/proposals/consultations/design';

const bullet = 'UVC-G6-Bullet-W', dark = 'UVC-G6-Bullet-B', dome = 'UVC-G6-DOME-W';
const turret = 'UVC-G6-Turret-W', box = 'UACC-Camera-JB-W', darkBox = 'UACC-Camera-JB-B';
const stock = [bullet, dark, dome, turret, box, darkBox, 'UNVR', 'UACC-HDD-E-16TB'].map((sku): DraftLine => ({
  sku, name: sku, model: sku, manufacturer: 'UniFi', productId: sku, key: sku, source: 'pricelist',
  room: '', category: 'Surveillance', quantity: 1, system: '', priceCents: 21100, costCents: 11200,
  msrpCents: null, taxable: true, laborHoursPerUnit: 1, note: '', imageUrl: '',
}));
const order = (room: string, quantity: number, cites: number[], role: Requirement['role'] = 'camera'): Requirement =>
  ({ room, role, state: 'include', quantity, cites, model: '' });
function build(turns: string[], rows: Requirement[], catalog = stock) {
  const plan: DraftPlan = { title: '', rooms: [], lines: [], labor: [], assumptions: [], openQuestions: [],
    scope: '', summary: '', finished: false };
  const proof: { lineKey: string; quote: string }[] = [];
  compileDesign(plan, rows, catalog, turns.join(' '), proof, []);
  expect(proof.every(p => turns.includes(p.quote))).toBe(true);
  return { items: plan.lines.map(l => [l.sku, l.room, l.quantity]), questions:plan.openQuestions.join(' ') };
}

it('ties the offered quantity to a separately confirmed finish and location without assuming other equipment', () => {
  const intro = 'Client: The terrace is next.';
  const count = 'Installer: Three here.';
  const spec = 'Those white UniFi G6 bullets would match the soffit.';
  const reply = 'Client: Three, yes.';
  const row = order('Terrace',3,[2,3,4]);
  const lines = [intro,count,spec,reply];
  expect(build(lines,[row]).items).toEqual([[bullet,'Terrace',3]]);
  for (const change of [{0:'Client: The hall is next.'},{1:'Installer: Three gates here.'},
    {2:'Those G6 bullets would match the white wall.'},{2:spec.replace('UniFi','Luma')},
    {2:spec.replace('Those','Our existing')},{2:spec.replace('Those','Maybe those')},
    {3:'Installer: Three, yes.'},{3:'Client: Two, yes.'},{3:'Client: Three, if we can.'}])
    expect(build(Object.assign([...lines], change),[row]).items,JSON.stringify(change)).toEqual([]);
  for (const veto of ['We will provide those.', 'Hold off on the terrace cameras.', 'Scratch that for $200.',
    'Change them to black.', 'Drop the bullets.', 'Skip those this year.'])
    expect(build([...lines,veto],[row]).items,veto).toEqual([]);
  expect(build([...lines.slice(0,3),'Skip them for $300.',reply],[row]).items).toEqual([]);
  expect(build(lines,[row],stock.filter(p=>p.sku!==bullet)).items).toEqual([]);
  expect(build(lines,[row],[...stock,stock[0]]).items).toEqual([]);
});

it('accepts a buyer order followed by a matching installer model, with the same shape, finish and count', () => {
  const room = 'Homeowner: Here is the porch.';
  const need = "I'd do one of the white domes at the stairs.";
  const spec = 'Installer: A regular G6 dome, white, aimed at the landing.';
  const row = order('Porch',1,[1,2,3]);
  const lines = [room,need,spec];
  expect(build(lines,[row]).items).toEqual([[dome,'Porch',1]]);
  for(const change of [{0:room.replace('porch','garage')},{1:need.replace('one','two')},
    {1:need.replace('white','black')},{1:need.replace('domes','bullets')},
    {1:need.replace("I'd do",'I already have')},{2:spec.replace('regular','Pro')},
    {2:spec.replace('Installer','Homeowner')},{2:spec.replace('white','black')}])
    expect(build(Object.assign([...lines],change),[row]).items,JSON.stringify(change)).toEqual([]);
  expect(build(lines,[{...row,quantity:2}]).items).toEqual([]);
});

it('uses the approved count for the named destination and only the separately ordered compatible boxes',()=>{
  const offer = 'Tech: Another three of the black G6 bullets in the barn, with three black junction boxes.';
  const answer = 'Owner: Sounds good.';
  const camera = order('Barn',3,[1,2]), mount = order('Barn',3,[1,2],'junction');
  const lines = [offer,answer];
  expect(build(lines,[camera,mount]).items).toEqual([[dark,'Barn',3],[darkBox,'Barn',3]]);
  for (const alt of [offer.replace('barn','porch'),offer.replace('Another','Maybe another'),
    offer.replace('Another three','One more'),offer.replace('black G6','black Reolink G6')])
    expect(build([alt,answer],[camera,mount]).items,alt).toEqual([]);
  for (const alt of ['Tech: Sounds good.', 'Owner: Only if it fits.', 'Owner: No.', 'Owner: Let me think about it.'])
    expect(build([offer,alt],[camera,mount]).items,alt).toEqual([]);
  expect(build([...lines,'The builder is providing the junction boxes.'],[camera,mount]).items).toEqual([[dark,'Barn',3]]);
});

it('limits dealer commitments to independently approved, matching boxes for the cameras just ordered',()=>{
  const first = 'Owner: Supply two white G6 Bullet cameras for the plaza.';
  const offer = "Installer: I'll buy the matching white camera junction box for each camera.";
  const consent = 'Owner: Approved.';
  const more = 'Installer: Another three of the white G6 bullets at the kiosk, with three of those white boxes.';
  const answer = 'Owner: Good.';
  const rows = [order('Plaza',2,[1]), order('Plaza',2,[1,2,3],'junction'),
    order('Kiosk',3,[4,5]),order('Kiosk',3,[2,4,5],'junction')];
  const buildAt = (q: string, a: string, extra: string[]=[]) =>
    build([first,q,a,...extra],rows.slice(0,2)).items;
  const cameras = [[bullet,'Plaza',2]];
  expect(buildAt(offer,consent)).toEqual([...cameras,[box,'Plaza',2]]);
  expect(build([first,offer,consent,more,answer],rows).items).toEqual([...cameras,[bullet,'Kiosk',3],[box,'Plaza',2],[box,'Kiosk',3]]);
  for (const a of ['Owner: Possibly.', 'Installer: Approved.', 'Owner: Just the cameras.'])
    expect(buildAt(offer,a)).toEqual(cameras);
  for (const q of [offer.replace('Installer','Owner'),offer.replace('white','black'),
    offer.replace('for each camera','for another rack'),offer.replace('matching','compact')])
    expect(buildAt(q,consent)).toEqual(cameras);
  expect(buildAt(offer,consent,['The electrician will supply the junction boxes.'])).toEqual(cameras);
  expect(build([first,offer.replace('Installer','Contractor'),consent,'Installer: Understood.'],rows.slice(0,2)).items).toEqual(cameras);
  for (const s of [more.replace('three of those','two of those'),more.replace('white boxes','black boxes')])
    expect(build([first,offer,consent,s,answer],rows).items).not.toContainEqual([box,'Kiosk',3]);
});

it('withholds an inferred camera box when continuing a direct-mounted group, preserving a separate order',()=>{
  const lines = ['Put two white G6 turrets in the office.', 'No extra boxes, mount directly to the ceiling.',
    'Put one more of the same white turret in the library.', 'Add a white G6 turret in the kitchen.'];
  const rows = [order('Office',2,[1,2]),{...order('Office',2,[1,2],'junction'),state:'exclude' as const},
    order('Library',1,[1,3]),order('Kitchen',1,[4])];
  const result = build(lines,rows);
  expect(result.items).toEqual([[turret,'Office',2],[turret,'Library',1],[turret,'Kitchen',1],[box,'Kitchen',1]]);
  expect(build([...lines,'Include a white junction box in the library.'],[...rows,order('Library',1,[5],'junction')]).items)
    .toContainEqual([box,'Library',1]);
});

it('keeps the confirmed mirror quantity visible but does not price undersized or double-counted storage',()=>{
  const devices = 'Supply five white G6 turrets in the hall.';
  const host = 'Supply the original four-bay UNVR in the studio.';
  const drive = 'Order two UniFi enterprise eight terabyte disks as a mirror.';
  const record = 'Continuous recording is important.';
  const rows = [order('Hall',5,[1]),order('Studio',1,[2],'recorder'),order('Studio',2,[3],'drive')];
  const result = build([devices,host,drive,record],rows);
  expect(result.items.some(([sku])=>String(sku).includes('HDD'))).toBe(false);
  expect(result.questions).toContain('2 × 8 TB mirror provides at most 8 TB');
  expect(result.questions).toContain('62 days');
  expect(result.questions).toContain('39.39 TB');
  for(const request of ['Order two disks totaling 8 TB.', 'Use two 16 TB disks or two 8 TB disks as a mirror.',
    'Order two mirrored drives.', 'Order two UniFi enterprise 16 TB disks.']) {
    const other = build([devices,host,request,record],rows);
    expect(other.questions,request).not.toContain('mirror provides');
  }
});

it('a change of camera, another buyer choice, or a condition between proposal and approval defeats a generic yes',()=>{
  const spec = 'Installer: Three white G6 bullets for the garage.';
  const answer = 'Owner: Sounds good.';
  const row = order('Garage',3,[1,2,3]);
  for(const between of ['If the budget holds.', 'I can also quote the hall.', 'I could order them.',
    'We may need to reduce the number.', 'Would you like just one?', 'The electrician already bought the same ones.',
    'Or you can use the G5 bullets.', 'The white is backordered.', 'Only if available.']) {
    expect(build([spec,between,answer],[row]).items,between).toEqual([]);
  }
});

it('keeps an approved placement and one matching box per camera separate from TV controls', () => {
  const offer = 'Installer: What about three white UniFi G6 Domes at the terrace with a matching white junction box for each camera?';
  const aim = 'We can aim the last one toward the steps.';
  const yes = 'Owner: Yes.';
  const camera = order('Terrace', 3, [1, 3]);
  const mount = order('Terrace', 3, [1, 3], 'junction');
  const approved = [offer, aim, yes];
  const rows = [camera, mount];
  const expected = [[dome, 'Terrace', 3], [box, 'Terrace', 3]];
  expect(build(approved, rows).items).toEqual(expected);
  expect(build(approved, [{ ...camera, model: dome }, { ...mount, model: box }]).items).toEqual(expected);
  expect(build([...approved, 'You change the channel to watch the cameras.', 'No cameras indoors.'], rows).items).toEqual(expected);
  for (const change of [
    { 0: offer.replace('Domes', 'Domes Ultra') }, { 0: offer.replace('three', 'two') },
    { 0: offer.replace('terrace', 'atrium') }, { 0: offer.replace('white UniFi', 'our white UniFi') },
    { 0: offer.replace('matching white', 'matching black') }, { 0: offer.replace('white UniFi', '') },
    { 0: offer.replace('white UniFi', 'white Arlo') }, { 1: 'We can also order a switch.' },
    { 1: 'Tech: We can aim the last one toward the steps.' }, { 1: 'Can I turn on the TV?' }, { 1: 'We can turn the TV on.' },
    { 2: 'Installer: Yes.' }, { 2: 'Builder: Yes.' }, { 2: 'Owner: Yes, if it works.' },
    { 2: 'Owner: Probably.' }, { 2: 'Owner: No.' },
  ]) expect(build(Object.assign([...approved], change), rows).items, JSON.stringify(change)).toEqual([]);
  for (const stop of ['Drop the domes.', 'I will supply all the cameras.', 'Scratch that for $2400.',
    'Just two.', 'But only one.', 'Change the input and cancel those cameras.', 'Never mind.'])
    expect(build([...approved, stop], rows).items, stop).toEqual([]);
  for (const second of [{ ...mount, quantity: 2 }, { ...mount, model: darkBox }, { ...mount, room: 'Loading Dock' }])
    expect(build(approved, [camera, second]).items).toEqual(expected.slice(0, 1));
  for (const stop of ['The electrician will supply those boxes.', 'Skip the camera boxes.', 'No junction boxes.'])
    expect(build([...approved, stop], rows).items, stop).toEqual(expected.slice(0, 1));
  expect(build(approved, [mount]).items).toEqual([]);
  expect(build(approved, [{ ...camera, model: bullet }, mount]).items).toEqual([]);
  expect(build([offer, 'I changed my mind for $1234.', yes], rows).items).toEqual([]);
});

it('requires one supported model and a complete, reconciled purchase for multiple locations', () => {
  const spec = "Tech: We'll use white G6 turrets under the deck.";
  const move = 'Can we look at the driveway?';
  const same = 'Owner: I want the same white turrets there.';
  const confirmed = 'Please install all five, three at the deck and two in the driveway.';
  const lines = [spec, move, same, confirmed];
  const rows = [
    { ...order('Deck', 3, [1, 4]), model: turret }, { ...order('Driveway', 2, [1, 3, 4]), model: turret },
    { ...order('Deck', 3, [1, 4], 'junction'), state: 'exclude' as const },
    { ...order('Driveway', 2, [1, 3, 4], 'junction'), state: 'exclude' as const },
  ];
  const chosen = [[turret, 'Deck', 3], [turret, 'Driveway', 2]];
  expect(build(lines, rows).items).toEqual(chosen);
  expect(build([...lines, 'No indoor cameras.'], rows).items).toEqual(chosen);
  for (const change of [
    { 0: spec.replace('white', 'black') }, { 0: spec.replace('turrets', 'turrets Pro') },
    { 0: spec.replace('G6', 'G5') }, { 0: spec.replace('G6', 'Arlo G6') }, { 0: spec.replace('turrets', 'turrets Ultra') },
    { 0: spec.replace('white', 'our existing white') }, { 0: spec.replace('deck', 'garden') },
    { 1: 'Would you also like the same speakers?' }, { 1: 'We can use those if available.' },
    { 1: 'I would use three cameras from our stock.' }, { 2: same.replace('Owner', 'Installer') },
    { 2: same.replace('white', 'black') }, { 2: 'Owner: The electrician will supply those.' },
    { 3: confirmed.replace('five', 'six') }, { 3: confirmed.replace('two', 'one') },
    { 3: confirmed.replace('three', 'two').replace('two in', 'three in') }, { 3: confirmed.replace('driveway', 'deck') },
    { 3: confirmed.replace('all five', 'all five switches') }, { 3: confirmed.replace('.', ' if possible.') },
  ]) expect(build(Object.assign([...lines], change), rows).items, JSON.stringify(change)).toEqual([]);
  for (const veto of ['Skip all cameras.', 'Leave out the turrets.', 'Scratch that for $400.', 'Just two.',
    'Go with the black cameras.', 'Forget the cameras.', 'The owner supplies the cameras.'])
    expect(build([...lines, veto], rows).items, veto).toEqual([]);
  expect(build(lines, [rows[0], { ...rows[1], room: 'Garden' }, ...rows.slice(2)]).items).toEqual(chosen.slice(0, 1));
});

it('carries a single model into separately cited purchases without repeating the product or the room', () => {
  const model = "I'd put black G6 bullets at the loading dock.";
  const order = 'Order six bullets, two by the loading dock and four over the courtyard.';
  const exchange = [
    '01:02 [A] What about the outside?',
    '01:13 [B] ' + model + ' Can we see the courtyard?',
    '01:41 [A] Use the same black bullet there. ' + order,
  ];
  const run = (lines: string[], citeApproval = true) => {
    const source = lines.join('\n');
    const words = cleanTranscript(source);
    const base = stock.find(p => p.sku === dark)!;
    const first = { ...base, key: 'L', room: 'Loading Dock', quantity: 2 };
    const second = { ...base, key: 'C', room: 'Courtyard', quantity: 4 };
    const plan: DraftPlan = {
      title: '', rooms: [], lines: [first, second], labor: [], assumptions: [], openQuestions: [],
      scope: '', summary: '', finished: false
    };
    const proof = [first, second].map(item => ({ lineKey: item.key, quote: model }));
    const offer = words.indexOf(model) + 1;
    const answer = words.indexOf(order) + 1;
    const references = new Map([['L', [offer, answer]], ['C', citeApproval ? [offer, answer - 1, answer] : [offer]]]);
    compileDesign(plan, [], stock, source, proof, [], undefined, [], references);
    return plan.lines.map(p => [p.sku, p.room, p.quantity]);
  };
  const accepted = [[dark, 'Loading Dock', 2], [dark, 'Courtyard', 4]];
  expect(run(exchange)).toEqual(accepted);
  expect(run(exchange, false)).toEqual(accepted.slice(0, 1));
  expect(run([...exchange, '02:01 [A] Cancel the bullets.'])).toEqual([]);
  expect(run(['00:54 [C] I am the builder.', ...exchange])).toEqual([]);
  expect(run([exchange[0], exchange[1], '01:21 [C] Can we see the courtyard?', exchange[2]])).toEqual([]);
  expect(run([exchange[0], exchange[1], '01:24 [A] Skip them for $790.', exchange[2]])).toEqual([]);
});

it('distinguishes the ordered model from a declined alternate after configuration details', () => {
  const start = [
    'Customer: We need a camera in the Workshop.',
    'Designer: The UniFi G6 Bullet in white would fit above that door.',
    'Do you want notifications when you are away?',
    'Customer: Yes, just on my phone.',
    'One white G6 Bullet for the Workshop.',
  ];
  const request=order('Workshop',1,[1,2,4,5]);
  const alternate={...order('Workshop',1,[5,6]),state:'exclude' as const};
  const result=(s:string[], refusal='Skip the G6 Bullet Pro.')=>build([...s,refusal],[request,alternate]).items;
  for(const refusal of ['Skip the G6 Bullet Pro.','No G6 Pro Bullet.','Omit the G6 Mini Bullet.'])
    expect(result(start,refusal),refusal).toContainEqual([bullet,'Workshop',1]);
  for(const refusal of ['No G6 Bullet.','Skip that.','Skip the camera.','No cameras.',
     'Skip the G6 Mini Bullet and the regular one.','No G6 Bullet except in the Gallery.'])
    expect(result(start,refusal),refusal).not.toContainEqual([bullet,'Workshop',1]);
  for(const change of ['Two white G6 Bullets for the Workshop.', 'One black G6 Bullet for the Workshop.',
    'One white G6 Bullet for the Porch.', 'One white G6 Bullet for the Workshop?', 'One white G6 Bullet cover for the Workshop.'])
    expect(result([...start.slice(0,-1),change]),change).not.toContainEqual([bullet,'Workshop',1]);
  expect(result([...start.slice(0,2),'Do you already own one?',...start.slice(3)])).not.toContainEqual([bullet,'Workshop',1]);
  expect(result(start.map(s=>s.replace('Customer: Yes','Designer: Yes')))).not.toContainEqual([bullet,'Workshop',1]);
  expect(result([...start,'Hold off on that camera.'])).not.toContainEqual([bullet,'Workshop',1]);
});

it('separates property protection from ownership of the proposed equipment', () => {
  const instant='UVC-G6-INS-W';
  const products=[...stock,{...stock[0],sku:instant,name:'G6 Instant White',key:instant,productId:instant,model:instant}];
  const choose=(s:string)=>build([s,'Please order one white G6 Instant in the Sewing Room.'],
    [order('Sewing Room',1,[1,2])],products).items.some(l=>l[0]===instant);
  expect(choose('Keep the original cameras.')).toBe(false);
  expect(choose('Keep that one.')).toBe(false);
  expect(choose('We want to keep our walls intact.')).toBe(true);
  expect(choose('Please keep the drywall untouched.')).toBe(true);
});
