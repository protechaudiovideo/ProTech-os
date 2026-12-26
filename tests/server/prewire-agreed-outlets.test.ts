import { describe, expect, it } from 'vitest';
import type { DraftPlan, PrewireRoute } from '@shared/schema/consultations';
import { completeRoutes, verifyPrewire } from '../../server/proposals/consultations/prewire-extraction';
import { prewireAllowance, routeDemand } from '../../server/proposals/consultations/prewire';
import { compileDesign } from '../../server/proposals/consultations/design';

const pair = 'Actually, make that two lines in the same plate.';
const ceiling = "I'll pull one up there and terminate it in a jack at the ceiling.";
const single = 'I need a single data outlet.';
const talk = [
  'Owner: My patch panel has ports available for the new cables.', 'This is my Cat6.',
  'Installer: Shall we start in the lounge?', 'Owner: I drew one line.', pair,
  'Installer: The bottom of my stairs?', 'Owner: The access point is for later.',
  'The attic walkway goes there.', 'Installer: ' + ceiling, 'Should we mount the access point too?',
  "Owner: No, I'll do it myself.",
  'Installer: Walk me through the studio.', 'Owner: We are leaving that wall open.', single,
  "Installer: That's four cables coming back to your panel.",
  "We'll finish both ends, mark each end and test every cable.",
  'Owner: Please quote labor only.', "Installer: We'll use your materials for the whole job.",
  "Owner: Let's proceed with all four.",
];
type Req = NonNullable<Parameters<typeof verifyPrewire>[4]>[number];
type Reading = PrewireRoute & { cites: number[] };
const row = (room: string, evidence: string, count: number, endpoint: Reading['endpoint'], access: Reading['access']): Reading => ({
  room, evidence, status: 'new', endpoint, locations: 1, cablesPerLocation: count,
  access, transition: false, cuts: false, path: '', cites: [],
});
const outlets = [
  row('Lounge', pair, 2, 'display', 'unknown'),
  row('Downstairs Landing', ceiling, 1, 'ap', 'attic'),
  row('Studio', single, 1, 'data', 'open'),
];
function read(lines: string[], rows = outlets, change?: (rows: Reading[], requirements: Req[]) => void) {
  const q = new Set<string>();
  const cites = lines.flatMap((s, i) => s.startsWith('Private') ? [] : [i+1]);
  const candidates = rows.map(r => ({ ...r, cites: [...cites] }));
  const requirements: Req[] = candidates.map(r => ({
    role: 'dataWire', state: 'include', room: r.room, quantity: r.cablesPerLocation, anchor: r.evidence, cites: [...cites],
  }));
  requirements.push({ role:'ap', room:'Downstairs Landing', state:'others', quantity:1, cites:[...cites] });
  change?.(candidates,requirements);
  const verified = verifyPrewire(candidates,lines,/Private/,q,requirements);
  const prewire = completeRoutes(verified,lines.map(s=>s.startsWith('Private')?'':s),q);
  const plan: DraftPlan = { lines:[], labor:[], prewire, assumptions:[], scope:'', openQuestions:[], summary:'', title:'', rooms:[], finished:false };
  const cost = prewireAllowance(plan, { eligible:0, matches:[], adjustments:[], accessories:[], notes:[] }, lines.join(' '), [], question => q.add(question));
  return { prewire, cost, demand:routeDemand(prewire), q };
}
describe('client-approved room schedule for labor-only data wiring', () => {
  it('counts the corrected pair and two singles with no device, extra panel or transition', () => {
    const { prewire, cost, demand } = read(talk);
    expect(prewire.map(r => [r.endpoint, r.status, r.access, r.cablesPerLocation])).toEqual([
      ['data','new','unknown',2], ['data','new','attic',1], ['data','new','open',1],
    ]);
    expect(demand).toMatchObject({ networkRuns:4, provisional:false });
    expect(cost).toMatchObject({ provisional:0, runs:4, target:2.55, materials:[] });
    expect([...cost.byRoom.keys()]).toEqual(['lounge','downstairs landing','studio']);
  });
  it('handles another accepted quantity and avoids sharing a path between unrelated plates', () => {
    const other = 'Please put both jacks together here.';
    const text = talk.map(t=>t.replaceAll('four','six'));
    text.splice(2,0,'Installer: What about the gallery?', 'Owner: '+other);
    const result = read(text,[...outlets,row('Gallery',other,2,'data','unknown')],rows=>{
      rows[0].path=rows[3].path='shared';
    });
    expect(result.cost).toMatchObject({ runs:6, provisional:0, target:3.65 });
  });
  it('does not replace a complete schedule with box quantities or a short customer cord', () => {
    const result = read(['Owner: I have eleven boxes.', "I'll run a short cord myself.",...talk]);
    expect(result.cost.runs).toBe(4);
  });
  it.each([
    ['client total', 'all four','all five'],
    ['installer total', "That's four", "That's eight"],
    ['omitted approval', 'proceed with all four','think about those'],
    ['uncertain approval', 'proceed with all four', 'proceed with all four if this works'],
    ['one end only','both ends','our end'],
    ['untested cable','test every cable','leave the test to my electrician'],
    ['ambiguous speaker','Installer: That', 'Client: That'],
    ['other assignment','No, I\'ll do it myself','No, we will pull the wire ourselves'],
    ['incomplete location','through the studio', 'through the bedroom'],
    ['different requirement','This is my Cat6.', 'This is my 14/2.'],
  ])('holds the group for %s',(_, before,after) => {
    expect(read(talk.map(s=>s.replace(before,after))).cost.runs).toBe(0);
  });
  it.each([
    'Cancel the lounge cable.', 'Actually, make that three.', 'Skip all wiring.', 'The electrician will pull the cables.',
    'The builder will finish both ends.', 'Private: defer the studio until next month.',
    "Owner: I'll pull them myself.", 'This was a different project.', 'The cables are by others.',
    'Let us do that next year.', 'Hold off.', 'Use separate pulls.',
  ])('does not preserve a charge after %s', conflict => {
    expect(read([...talk,conflict]).cost.runs).toBe(0);
  });
  it('checks citations, count, refusal, room and work independently', () => {
    expect(read(talk,outlets,rows=>{rows[2].cites.pop()}).cost.runs).toBe(0);
    expect(read(talk,outlets,(_,req)=>{req[0].quantity=1}).cost.runs).toBe(0);
    expect(read(talk,outlets,(_,req)=>{req[1].state='others'}).cost.runs).toBe(0);
    expect(read(talk,outlets,rows=>{rows[0].locations=2}).cost.runs).toBe(0);
    expect(read(talk,outlets,(_,req)=>{req[3].state='include'}).cost.runs).toBe(0);
    expect(read(talk,outlets,rows=>{rows[2].room=rows[0].room}).cost.runs).toBe(0);
    expect(read(talk, [outlets[0],outlets[1]]).cost.runs).toBe(0);
  });
});

describe('installer confirmation from underneath paired rooms', () => {
  const first = 'Please put both jacks together here.';
  const prior = 'Installer: We can follow the exposed floor joists to the wall.';
  const recap = 'Installer: The two cables in the lounge run like the gallery.';
  const below = 'We have a clear path beneath both rooms.';
  const lines = talk.map(s=>s.replaceAll('four','six'));
  lines.splice(2,0,'Installer: What about the gallery?', 'Owner: '+first, prior);
  lines.splice(8,0,recap,below);
  const rows = [...outlets,row('Gallery',first,2,'data','basement')];
  const names = (result: ReturnType<typeof read>) => result.prewire.filter(r => r.accessDetail).map(r=>r.room).sort();

  it('keeps each first pull and records access without assuming open walls', () => {
    const result = read(lines,rows);
    expect(names(result)).toEqual(['Gallery','Lounge']);
    expect(result.cost).toMatchObject({runs:6,target:3.65});
    expect(result.cost.basis.match(/open joists below/g)).toHaveLength(2);
    expect(result.cost.basis).toContain('attic access');
    expect(result.cost.basis).toContain('open framing');
    expect(result.cost.basis).not.toMatch(/unconfirmed access|basement access|shared pull/);
    for (const key of ['lounge','gallery'])expect(result.cost.byRoom.get(key)).toBeCloseTo(1.10);
    expect(result.prewire.filter(r=>r.accessDetail).every(r =>
      r.accessDetail==='open_joists' && r.access==='basement' && !r.path)).toBe(true);
  });
  it.each([
    [prior,'Owner: I saw the open joists over there.'],
    [prior,'Installer: If we can follow these exposed joists the work is easy.'],
    [prior,'Installer: We may be able to follow the open joists.'],
    [prior,'Installer: At our last house we followed open joists.'],
    [prior,'Installer: The electrical outlet is near the open joists.'],
    [prior,'Private: We can follow these exposed joists.'],
    [prior,'Installer: We can follow open joists above the studio.'],
    [recap,'Installer: Those cables run like the gallery.'],
    [recap,'Installer: Both cables run from the studio and the gallery.'],
    [recap,'Installer: The lounge has the same carpet as the gallery.'],
    [below,'Owner: There is a clear path below both rooms.'],
    [below,'Is there a clear path below both rooms?'],
    [below,'On the drawings we have a clear path below both rooms.'],
    [below,'On paper there is a clear path below both rooms.'],
    [below,'There is no clear path below both rooms.'],
    [below,'We might have a clear path below both rooms.'],
    [below,'There is a clear path below one room.'],
    [below,'I thought we had a clear path under both rooms but it is blocked.'],
  ])('does not extend %s based on %s', (from,to) => {
    expect(names(read(lines.map(s=>s===from?to:s),rows))).toEqual([]);
  });
  it.each(['The path is blocked.','Installer: The joists were open before, not anymore.',
    'Private: No access under the lounge.', 'Actually the joists are covered.', 'The joists are covered with drywall.', 'We might lose access.', 'Cancel them.'])(
    'honors even an uncited conflict, %s', last => {
      expect(names(read([...lines,last],rows,rs=>rs.forEach(r=>{r.cites=r.cites.filter(c=>c<=lines.length)})))).toEqual([]);
    });
  it('requires the route and recap on both outlets and ignores an unverified access detail', () => {
    for (const line of [prior,recap,below])for (const i of [0,3]) {
      const result = read(lines,rows,rs=>{rs[i].cites=rs[i].cites.filter(c=>c!==lines.indexOf(line)+1)});
      expect(names(result)).toEqual([]);
    }
    expect(names(read(talk,outlets,rs=>{rs[0].accessDetail='open_joists'}))).toEqual([]);
  });
});

describe('the two retained connections on replacement equipment', () => {
  const sound = 'I got music from both through the wires already in place.';
  const wire = 'Is the short Ethernet lead connected to the router?';
  const text = [
    'Technician: Do you mean the pair of speakers?', 'Customer: Right.', sound,
    'The cabinet is in the library.', 'Technician: '+wire, 'Customer: Yes.',
    'I tested it with a computer and it passed.',
    "Technician: We'll connect the lead and your existing speaker cables.",
    "We'll test audio in the courtyard.", 'Customer: Proceed with the replacement.',
  ];
  function inspect(words: string[], omit = '', room = 'Library') {
    const cites = words.flatMap((s,i)=>omit && s.includes(omit) ? [] : [i+1]);
    const rows: Reading[] = [
      { ...row('Courtyard',sound,1,'data','unknown'), status:'reuse', endpoint:'speaker', locations:2, cablesPerLocation:null, cites },
      { ...row(room,wire,1,'data','unknown'), status:'reuse', cites },
    ];
    const q = new Set<string>();
    const routes = verifyPrewire(rows,words,/Private/,q,[{role:'router',quantity:1,state:'existing',room:'House',cites}]);
    return { routes,q };
  }
  it('preserves verified speaker positions without inventing wires per speaker', () => {
    const { routes, q } = inspect(text);
    expect(routes).toMatchObject([
      { status:'reuse', locations:2, cablesPerLocation:null },
      { status:'reuse', locations:1, cablesPerLocation:1 },
    ]);
    expect(q.size).toBe(0);
    expect(routeDemand(routes).networkRuns).toBe(0);
  });
  it.each(['Yes.', 'computer', 'existing speaker', 'pair of speakers','Proceed', 'test audio', 'in the library'])(
    'needs independently cited evidence for %s', omit => {
      expect(inspect(text,omit).routes[1].status).toBe('unknown');
    },
  );
  it.each(['Actually one wire failed.', 'Cancel it.', 'The patch cord is intermittent.',
    'Replace both speakers.', 'Private: that network cable is broken.'])('respects late changes including %s', change => {
      expect(inspect([...text,change],change).routes[1].status).toBe('unknown');
    });
  it('does not rely on another room or an unsuccessful user test', () => {
    expect(inspect(text,'','Other room').routes[1].status).toBe('unknown');
    expect(inspect(text.map(t=>t.replace('it passed','it never passed'))).routes[1].status).toBe('unknown');
  });
});

describe('owned stock is independent from installed wiring', () => {
  const stock = ['Owner: I purchased three spools.', 'Bulk Cat6.', 'Please use my materials.'];
  function design(text: string[], quantity: number | null = null) {
    const {cites, ...drop} = row('Gallery','A single data outlet.',1,'data','open');
    const plan: DraftPlan = { lines:[], labor:[], prewire:[drop], assumptions:[], scope:'', openQuestions:[], summary:'', title:'', rooms:[], finished:false };
    compileDesign(plan,[{
      role:'dataWire',state:'existing',room:'Utility Room',model:'',anchor:'Bulk Cat6',
      quantity,cites:text.map((_,i)=>i+1),
    }],[],text.join('\n'),[],[]);
    return plan.prewire;
  }
  it('leaves a separate new installation intact without adding a route for the packaging location', () => {
    expect(design(stock)).toMatchObject([{room:'Gallery',status:'new'}]);
  });
  it.each(['The existing cable is still in service.', 'The electrician already pulled that line.',
    'The other feed is connected.', 'I tested the drop.'])('keeps separate reuse proof for %s', evidence => {
    expect(design([...stock,evidence])).toContainEqual(expect.objectContaining({room:'Utility Room',status:'reuse'}));
  });
  it('keeps an independently counted existing destination', () => {
    expect(design(stock,1)).toContainEqual(expect.objectContaining({room:'Utility Room',status:'reuse',locations:1}));
  });
});
