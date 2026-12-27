import { expect, it } from 'vitest';
import { contradictsPurchase } from '../../server/proposals/consultations/installation-ownership';
import { verifySpecialtyMatches, type EstimateOptions, type EstimatePass } from '../../server/proposals/consultations/estimate-ai';

function article(name:string, model:string) {
  return { manufacturer:'Coast', name:'Coast ' + name, model, sku: model };
}
const player = article('Music Player', 'Player');
const monitor = article('60" Q82 TV', 'Q82');
const cord = article('Patch Cable (Black, 2 m)', 'PC-2');
const adapter = article('Wireless Adapter', 'WA24');
const timer = article('Digital Timer', 'DT20');
const clip = article('Desk Bracket', 'DB21');
const objection = (p: typeof player, ...lines: string[]) =>
  contradictsPurchase(p,lines,'Studio',undefined,lines.join('\n'));

it('keeps available wall clearance separate from the screen that is explicitly ordered', () => {
  const order = 'Owner: Buy the sixty for the Studio.';
  const size = 'Provider: The Coast Q82 series has a sixty.';
  expect(objection(monitor, 'Seventy inches clear.', size, order)).toBe(false);
  expect(objection(monitor, 'Seventy inches of clearance.', size, order)).toBe(false);
  for (const words of ['Seventy inches.', 'It should be a seventy-inch display.', 'Order the seventy inch screen.'])
    expect(objection(monitor,words,size,order),words).toBe(true);
  expect(objection(monitor,'Seventy inches clear.',size,'Order the fifty.')).toBe(true);
});

it('requires independent approval before excluding the host from an installation offer', () => {
  const offer = 'Installer: We can put a Coast Music Player below the existing Studio display.';
  const decision = 'Customer: Include the Player and cable.';
  expect(objection(player,offer,decision)).toBe(false);
  for (const q of [decision.replace('Player','speaker'), decision.replace('Customer','Installer'),
    decision.replace('Player','Player stand'), decision.replace('.', ' if it fits.')])
    expect(objection(player,offer,q),q).toBe(true);
  for (const q of [offer.replace('Studio','Workshop'),offer.replace('display','player'),offer.replace('a Coast','our existing Coast')])
    expect(objection(player,q,decision),q).toBe(true);
});

it('a declined accessory stays off the bill without canceling the separate cable order', () => {
  const order = 'Order one Coast patch cable for the console, no wireless adapters.';
  expect(objection(cord,order)).toBe(false);
  expect(objection(adapter,order)).toBe(true);
  expect(objection(cord,order.replace('adapters','cables'))).toBe(true);
  expect(objection(cord,order.replace('adapters','adapters or cables'))).toBe(true);
  expect(objection(cord,order.replace('Order one','We already have one'))).toBe(true);
});

it('distinguishes a seller offering a product to the buyer from a client-supplied order', () => {
  const offered = 'I can get you a Coast patch cable.';
  const reply = 'Customer: Include that cord in the Studio.';
  expect(objection(cord,'Speaker 2: '+offered,reply)).toBe(false);
  expect(objection(cord,'Customer: '+offered,reply)).toBe(true);
  expect(objection(cord,'Speaker 2: '+offered,'Speaker 2: Include that cable.')).toBe(true);
  expect(objection(cord,'Speaker 2: '+offered,reply.replace('cord','mount'))).toBe(true);
  expect(objection(cord,'Speaker 2: '+offered.replace('get you','get myself'),reply)).toBe(true);
});

async function quantity(stock:typeof player,speech:string[],cites:number[],n=2) {
  const p={...stock,id:'p',category:'Equipment',unit:'Each'};
  const rows=[{...p,supplier:'Test',priceCents:12000,costCents:5000,labor:0,image:'',coreImage:null,
    active:true,discontinued:false,pricingStatus:'verified',taxable:true}];
  const db={execute:async()=>({rows}),select:()=>({from:async()=>[]})};
  const opts={db,transcript:speech.join('\n'),standards:{},apiKey:'',rulesText:'',
    signal:new AbortController().signal,onUsage:async()=>{throw new Error('Offline only');}} as unknown as EstimateOptions;
  const prior:EstimatePass={plan:{title:'Sample',summary:'Studio',scope:'Install',assumptions:[],
    lines:[],rooms:[],openQuestions:[],labor:[],finished:false},evidence:[],searches:[]};
  const result=await verifySpecialtyMatches(opts,prior,[{...p,preferredFor:[]}],[{
    productId:p.id,quantity:n,room:'Studio',citations:cites.map(i=>'['+i+']'),basis:'requested',system:'Controls',reason:'',
  }]);
  return result.plan.lines.map(l=>l.quantity);
}

it('checks the two destinations of a repeated product against a separate purchase and the shared room',async()=>{
  const proposal = "Installer: We'd do a Coast Digital Timer for the lights and another for the fans.";
  const location = 'Both here in the Studio.';
  const yes='Owner: Get me those.';
  const read=(a=proposal,b=location,c=yes,n=2)=>quantity(timer,[a,b,c],[1,2,3],n);
  expect(await read()).toEqual([2]);
  for(const q of [proposal.replace('another','a different type'),proposal.replace('another','another relay'),proposal.replace('a Coast','your existing Coast')])
    expect(await read(q),q).toEqual([]);
  expect(await read(proposal,location,yes,1)).toEqual([]);
  expect(await read(proposal,location,'Owner: Maybe.')).toEqual([]);
  expect(await read(proposal,location,yes.replace('Owner','Installer'))).toEqual([]);
  expect(await read(proposal,location.replace('Studio','Office'))).toEqual([]);
});

it('distinguishes an explicitly counted accessory from the pair of products it supports',async()=>{
  const proposal='Installer: A Coast Desk Bracket under each device.';
  const gap='No wire to either one.';
  const yes='Customer: Please order both players with two brackets.';
  const read=(b=gap,c=yes,n=2)=>quantity(clip,[proposal,b,c],[1,3],n);
  expect(await read()).toEqual([2]);
  for(const q of [yes.replace('brackets','stands'),yes.replace('two','three'),yes.replace('Customer','Installer'),yes.replace('.', ' if available.')])
    expect(await read(gap,q),q).toEqual([]);
  expect(await read('No brackets needed.')).toEqual([]);
  expect(await read('We already own the brackets.')).toEqual([]);
  expect(await read(gap,yes,1)).toEqual([]);
});

it('binds acceptance to the same offer, speaker, room and surviving decision', () => {
  const offer = 'Consultant: We could do a Coast Music Player behind the existing Studio television.';
  const reply = 'Customer: Order the Coast Music Player.';
  expect(objection(player,offer,reply)).toBe(false);
  expect(objection(player,offer,reply.replace('.', ' for the Hall.'))).toBe(true);
  expect(objection(player,offer,'Owner: Keep the old one.',reply)).toBe(true);
  expect(objection(player,offer,reply.replace('Player.', 'Player if the wiring is ready.'))).toBe(true);
  expect(objection(player,offer,reply.replace('Player.', 'Player stand.'))).toBe(true);
  expect(objection(player,offer,reply.replace('Player.', 'Player Ultra.'))).toBe(true);
  const plan = "Installer: I'd use a Coast patch cable, no wireless adapters.";
  expect(objection(cord,plan,'Customer: Buy a step stool.')).toBe(true);
  expect(objection(cord,plan,'Customer: Include both cables.')).toBe(false);
  expect(objection(cord,plan,'Installer: Order the cable.')).toBe(true);
});

it('keeps a separate refusal and an explicit accessory count tied to their own subjects', async () => {
  const proposal='Installer: A Coast Desk Bracket over each monitor.';
  const yes='Owner: Include both displays with the two brackets.';
  const read=(gap:string)=>quantity(clip,[proposal,gap,yes],[1,3]);
  expect(await read('No new wiring is needed.')).toEqual([2]);
  for (const phrase of ['No power or brackets.', 'Maybe tomorrow.', 'No brackets.', 'No wiring and skip that order.', 'Hold the bracket order.'])
    expect(await read(phrase),phrase).toEqual([]);
});

it('does not use a count split between rooms or a later refusal as agreement for the first room', async () => {
  const proposal='Installer: I would put a Coast Digital Timer for the entrance and another for the closet.';
  const room='Both are in the Studio.';
  const buy='Customer: Buy both.';
  const read=(speech:string[])=>quantity(timer,speech,[1,2,3]);
  expect(await read([proposal,room,buy])).toEqual([2]);
  expect(await read([proposal,'One here in the Studio and the other in the Bar.',buy])).toEqual([]);
  expect(await read([proposal,room,buy,'Cancel both timers.'])).toEqual([]);
  expect(await read([proposal,room,buy,'Just one.'])).toEqual([]);
  expect(await read([proposal.replace('.', ' and another for the office.'),room,buy])).toEqual([]);
});

it('keeps a withdrawal after abbreviated approval even when the reader omits the withdrawal', () => {
  const offer='Consultant: We could put a Coast Music Player above the existing Studio display.';
  const decision='Owner: Buy the Player and the signal cable.';
  const check=(after:string) => contradictsPurchase(player,[offer,decision],'Studio',undefined,[offer,decision,after].join('\n'));
  expect(check('Owner: Do not order that ladder.')).toBe(false);
  for (const change of ['Owner: No, cancel it.', 'Owner: I will supply it.', 'Owner: Stop.',
    'Owner: Skip all players.', 'Owner: Hold off.', 'Owner: Change the count to three.'])
    expect(check(change),change).toBe(true);
});

it('reads a cancellation after an anonymous speaker approved an accessory count', async () => {
  const order=['[speaker 2] A Coast Desk Bracket beside each monitor.', '[speaker 1] Order both screens with two brackets.'];
  expect(await quantity(clip, order, [1,2])).toEqual([2]);
  for (const answer of ['No, cancel both.', 'Hold off.', 'Actually just one.'])
    expect(await quantity(clip,[...order,'[speaker 1] '+answer],[1,2]),answer).toEqual([]);
});

it('handles time-coded reversals equally for shortened approvals and two-piece purchases', async () => {
  const offer='We could put a Coast Music Player above the existing Studio display.';
  const decision='Buy the Player and the signal cable.';
  const text=['07:11 [speaker 2] '+offer,'07:21 [speaker 1] '+decision];
  expect(contradictsPurchase(player,[offer,decision],'Studio',undefined,text.join('\n'))).toBe(false);
  const stop='07:25 [speaker 1] Hold off.';
  expect(contradictsPurchase(player,[offer,decision],'Studio',undefined,[...text,stop].join('\n'))).toBe(true);
  const buy=['10:05 [speaker 2] A Coast Desk Bracket beside each monitor.', '10:06 [speaker 1] Order both screens with two brackets.'];
  expect(await quantity(clip, buy, [1,2])).toEqual([2]);
  expect(await quantity(clip, [...buy,'10:09 [speaker 1] Actually just one.'],[1,2])).toEqual([]);
});

it('does not attach a purchase of both to the wrong pair after a second offer', async () => {
  const offer = "Installer: I'd do a Coast Digital Timer for the lamps and another for the shades.";
  const location = 'Both here in the Studio.';
  const buy = 'Customer: Buy both.';
  for (const other of ['I would also do two remotes.', 'A pair of buttons by the door.', 'One black controller and one white.'])
    expect(await quantity(timer,[offer,location,'Installer: '+other,buy],[1,2,4]),other).toEqual([]);
});

it('does not apply a shortened purchase to an earlier component when another fits the same description', () => {
  const offer = 'Speaker 2: I can get you a Coast patch cable.';
  const yes = 'Speaker 1: Include that cord.';
  const read = (aside:string) => contradictsPurchase(cord, [offer,yes],'Studio',undefined,[offer,aside,yes].join('\n'));
  expect(read('Speaker 2: A different HDMI cable goes upstairs.')).toBe(true);
  expect(read('Speaker 2: A different power cord goes upstairs.')).toBe(true);
  expect(read('Speaker 2: Another key is downstairs.')).toBe(false);
  const proposal = 'Installer: We could put a Coast Music Player above the existing Studio display.';
  const approve = 'Customer: Include the Player.';
  const raw = [proposal,'Installer: There is a Westlink Player for the rack.',approve].join('\n');
  expect(contradictsPurchase(player,[proposal,approve],'Studio',undefined,raw)).toBe(true);
});
