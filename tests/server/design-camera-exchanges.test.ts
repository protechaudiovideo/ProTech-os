import { expect, it } from 'vitest';
import type { DraftLine, DraftPlan } from '@shared/schema/consultations';
import { compileDesign, type Requirement } from '../../server/proposals/consultations/design';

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
