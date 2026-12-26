import { describe, expect, it } from 'vitest';
import { confirmedCrawlSpace } from '../../server/proposals/consultations/prewire-crawl-access';

type Row = Parameters<typeof confirmedCrawlSpace>[0];
const evidence = "We'll fish three dedicated Ethernet cables to the triple";
const row: Row = {
  room:'Library console', endpoint:'data', status:'new', access:'unknown', locations:1, cablesPerLocation:3,
  path:'', cuts:false, transition:false, evidence, cites:[4,6,7,8,9,11],
};
const transcript = [
  'Installer: I see two open conduits.', 'Owner: The first goes to the attic.',
  'There is a string in it.', 'The other one runs down into our crawlspace.', 'I can open the hatch.',
  'Technician: Let me inspect the wall in that library.', 'Owner: Put the plate behind the console.',
  'Technician: We can bring them up from below.', evidence + ' and run a fourth line upstairs.',
  'Owner: Can we do it all today?', "Technician: I'll pull those three from underneath.", 'Owner: Good.',
];
const check = (changes: Partial<Row> = {}, text = transcript, safe = text) =>
  confirmedCrawlSpace({...row,...changes},safe,text);
describe('destination-specific crawl space access', () => {
  it('separates a lower outlet group from work in a different space', () => {
    expect(check()).toBe(true);
    expect(check({access:'basement', endpoint:'display'})).toBe(true);
    expect(check({room:'Library desk'})).toBe(false);
    expect(check({room:'Study console'})).toBe(false);
    expect(check({room:'Upstairs desk',access:'attic', cablesPerLocation:1, evidence:'run a fourth line upstairs'})).toBe(false);
  });
  it('checks an alternative count, station and directly named chase', () => {
    const change = (s:string) => s.replace('three','two').replace('triple','double').replace('console','desk')
      .replace('other one','pipe').replace('library','television room');
    expect(check({room:'TV room desk',cablesPerLocation:2,evidence:change(evidence)},transcript.map(change))).toBe(true);
  });
  it.each([4,6,7,8,9,11])('requires cited proof at line %i', n => {
    expect(check({cites:row.cites!.filter(x=>x!==n)})).toBe(false);
  });
  it.each([1,4,5,6,7,8,9,11])('never takes positive evidence from redacted sentence %i', n => {
    expect(check({},transcript,transcript.map((s,i)=>i===n-1?'':s))).toBe(false);
  });
  it.each([
    ['two open conduits','two spools'],
    ['crawlspace','basement'],
    ['other one runs','other one might run'],
    ['I can open','I might open'],
    ['I can open','I cannot open'],
    ['Technician: We can bring','Customer: We can bring'],
    ['from below','from overhead'],
    ['behind the console','by the table'],
    ['behind the console','behind the other console'],
    ['pull those three','pull those two'],
    ['from underneath','from above'],
    ["I'll pull","I could pull"],
    ['Technician: I', 'Client: I'],
  ])('does not rely on %s when changed to %s', (before,after) => {
    expect(check({},transcript.map(t=>t.replace(before,after)))).toBe(false);
  });
  it.each(['The hatch is locked.', 'Actually this is a different building.', 'This is for a previous job.',
    'The electrician will run those lines.', 'Maybe use the attic for those cables.', "Don't use that route.",
    'The crawl space is too tight.', 'Cancel those runs.', 'There is a second crawl space.',
    'The hatch only serves the garage.', "Owner: I'll pull those cables myself."])(
    'respects even uncited or redacted reversals including %s', change => {
      expect(check({},[...transcript,change],[...transcript,''])).toBe(false);
    },
  );
  it('cannot authorize new work, a user-selected access category or a different quantity', () => {
    const changes: Partial<Row>[] = [
      {access:'open'}, {access:'blocked'}, {access:'finished'}, {status:'others'}, {status:'reuse'},
      {transition:true}, {cuts:true}, {endpoint:'speaker'}, {provisional:true}, {locations:2}, {cablesPerLocation:2},
    ];
    for (const change of changes) expect(check(change)).toBe(false);
  });
});
