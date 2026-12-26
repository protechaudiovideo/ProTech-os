import { describe, expect, it } from 'vitest';
import type { EngineeringContext, EngineeringLine, EngineeringSource } from '@shared/engineering';
import { catalogPart, MODEL, MAX_SEARCHES, localReview, research } from '../../server/engineering/research';
import { displayEquipment } from '../../server/engineering/research-checks';

it('pairs only the actual television and load-bearing mount when sources, brackets and rack indicators coexist', () => {
  const tv = item('LG', 'C6', '65-inch OLED TV');
  const mount = item('Sanus', 'V', 'TV Wall Mount');
  const other = [item('WattBox', 'WB', 'Rack Display'), item('Apple', 'ATV', 'Apple TV 4K'),
    item('Mount', 'T', 'Apple TV holder'), item('Sonos', 'A', 'Soundbar TV bracket'),
    item('UniFi', 'G', 'Ceiling camera mount'), item('C', 'P', 'Projector mount')];
  expect(displayEquipment([tv, ...other, mount])).toEqual({ displays: [tv], mounts: [mount] });
  expect(displayEquipment(other)).toEqual({ displays: [], mounts: [] });
});

function item(manufacturer: string, model: string, name: string, description = ''): EngineeringLine {
  return {
    id: model, productId: 'product-' + model, manufacturer, model, name, sku: '', description,
    system: '', category: '', quantity: 1, location: 'Client Room', manualIds: [], selected: true, optional: false, optionGroup: '',
  };
}
const context = (lines: EngineeringLine[], sources: EngineeringSource[] = []): EngineeringContext => ({
  quoteId: 'private-id', tenantId: 'private-tenant', title: 'Private Customer', jobId: null, version: 1, opportunityId: 'private-opp',
  lines, sources, warnings: [],
});
const source = (text: string): EngineeringSource => ({ kind: 'designer', text, id: 'notes', title: 'Private note' });
const status = (ctx: EngineeringContext, title: string) => localReview(ctx).findings.find(f => f.title === title)?.status;

describe('Advisory equipment checks', () => {
  it('uses a verified catalog SKU for descriptive models and ignores incidental brand words', () => {
    const ap={...item('Araknis Networks','Wireless indoor access point','Access point'),sku:'AN-123-I'};
    expect(catalogPart(ap)?.model).toBe(ap.sku);
    expect(catalogPart({...ap,sku:'call 555-555-0100'})).toBeUndefined();
    expect(catalogPart({...ap,productId:null})).toBeUndefined();
    const accessory=item('Sample Audio','Panel','Sample Audio custom panel');
    expect(status(context([accessory],[source('Whole house painting this weekend.')]),'Audio transport')).toBeUndefined();
  });

  it('separates the five audio promises and never treats an integration label as proof', () => {
    const results = localReview(context([item('Episode', 'Link', 'Audio streamer', 'Control4 enabled')],
      [source('Existing Control4 downstairs, synchronized music upstairs without pulling cable.')]));
    expect(results.findings.map(f => f.title)).toEqual(['Source selection', 'Audio transport', 'Synchronization', 'Zone volume', 'Equalization']);
    expect(results.findings.every(f => f.status === 'testing_required')).toBe(true);
    expect(results.findings.filter(f => f.critical).map(f => f.title)).toEqual(['Source selection', 'Audio transport', 'Synchronization']);
    expect(results.requirements[0].sourceIds).toEqual(['notes']);
    expect(results.requirements[0].text).toMatch(/Control4.*without/);
    const explicit = localReview(context([item('Episode', 'Link', 'Audio streamer')], [source('Control4 whole-house audio with independent volume and EQ.')]));
    expect(explicit.findings.every(f => f.critical)).toBe(true);
  });

  it('keeps room constraints separate and does not infer an audio integration for unrelated gear', () => {
    const ctx = context([
      { ...item('Origin Acoustics', 'D85', 'Speakers'), location: 'Bedroom' },
      { ...item('Origin Acoustics', 'D65', 'Speakers'), location: 'Kitchen' },
    ], [source('Bedroom needs synchronized Control4 audio without wiring. Kitchen uses a local amp.')]);
    const review = localReview(ctx);
    expect(review.findings.filter(f => f.title === 'Audio transport').map(f => f.lineIds)).toEqual([['D85']]);
    expect(review.requirements.find(r => r.room === 'Kitchen')?.text).not.toMatch(/Control4/);
  });

  it('detects TV mounting conflicts without mixing rooms or unselected options', () => {
    const tv = item('Sony', 'T1', 'TV', 'VESA 300x200. Weight 30 kg');
    const bracket = item('Chief', 'M1', 'Wall mount', 'VESA 400×400. Load capacity 50 lbs');
    const ctx = context([tv, bracket, { ...bracket, id: 'extra', selected: false }]);
    expect(status(ctx, 'VESA pattern')).toBe('incompatible');
    expect(status(ctx, 'Display weight')).toBe('incompatible');
    bracket.description = 'VESA 300 x 200 mm. Load capacity 70 lbs';
    expect(status(ctx, 'Display weight')).toBe('verified');
    expect(status(ctx, 'VESA pattern')).toBe('verified');
    expect(status(ctx, 'Hardware and clearance')).toBe('needs_information');
    expect(localReview(ctx).findings.filter(f => f.status === 'verified').every(f => f.evidence.length === 2)).toBe(true);
    bracket.description = 'VESA up to 400x400. Max load 40 kg';
    expect(status(ctx, 'VESA pattern')).toBe('needs_information');
    bracket.location = 'Other room';
    expect(localReview(ctx).findings.some(f => f.status === 'verified')).toBe(false);
  });

  it('compares explicit lock dimensions, handles fractions and does not trust a meeting summary', () => {
    const lock = item('Yale', 'Y1', 'Smart lock', 'Door thickness: 1-3/8 to 1-3/4 in. Backset: 60 mm');
    const note = source('Door thickness: 2 in. Backset: 6 cm');
    const ctx = context([lock], [note]);
    expect(status(ctx, 'Door thickness')).toBe('incompatible');
    expect(status(ctx, 'Backset')).toBe('verified');
    expect(status(ctx, 'Bore diameter')).toBe('needs_information');
    note.text = 'Door thickness: 1 1/2 inches';
    expect(status(ctx, 'Door thickness')).toBe('verified');
    note.kind = 'meeting';
    note.leadOnly = true;
    expect(status(ctx, 'Door thickness')).toBe('needs_information');
    expect(localReview(ctx).warnings.length).toBeGreaterThan(0);
  });

  it('keeps a designer answer attached to its configuration only', () => {
    const ctx = context([item('Yale', 'Y1', 'Deadbolt', 'Door thickness: 40 mm')]);
    const id = localReview(ctx).findings.find(f => f.title === 'Door thickness')!.id;
    ctx.sources.push({ ...source('Door thickness: 40 mm'), id: 'answer:' + id });
    expect(status(ctx, 'Door thickness')).toBe('verified');
    ctx.lines[0].model = 'Y1A';
    expect(status(ctx, 'Door thickness')).toBe('needs_information');
  });

  it.each([['Origin Acoustics', 'ProA125.1', 'D85'], ['KGEAR', 'GA201', 'GH4']])('uses %s calculators without assuming wiring', (brand, amp, speaker) => {
    const ctx = context([item(brand, amp, 'Amplifier'), item(brand, speaker, 'Speaker')]);
    expect(status(ctx, 'Channel capacity')).toBe('needs_information');
    ctx.lines[1].model += '-other';
    expect(status(ctx, 'Channel capacity')).toBeUndefined();
  });
});

const cited = 'https://www.sony.com/support/manual.pdf';
const claim = {
  part: 0, title: 'Check spacers', url: cited, excerpt: 'T1 requires an additional spacer',
  detail: 'Check the specified spacer.', result: 'potential_conflict', nextStep: 'Confirm mounting depth.', alternatives: [],
};
const scenario = () => context([item('Sony', 'T1', 'TV', 'Private Customer')],
  [source('Require dual displays. Email Jane@example.org. PIN 1182.')]);
function fake(findings: unknown[], urls = [cited], count = 1) {
  const bodies: Record<string, unknown>[] = [];
  const fetch: typeof globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(String(init!.body));
    bodies.push(body);
    const answer = body.tools ? { findings } : { items: [{
      source: 0, lines: [0], kind: 'requirement', excerpt: 'Require dual displays.', critical: true, outcome: 'Two displays.', nextStep: 'Confirm the second screen.',
    }] };
    const calls = body.tools ? Array.from({ length: count }, () => ({
      type: 'web_search_call', status: 'completed', action: { sources: urls.map(url => ({ type: 'url', url })) },
    })) : [];
    return Response.json({ status: 'completed', usage: { input_tokens: 500, output_tokens: 50 },
      output: [...calls, { type: 'message', content: [{ type: 'output_text', text: JSON.stringify(answer) }] }] });
  };
  return { opts: { fetch, signal: new AbortController().signal, apiKey: 'fake' }, bodies };
}
describe('Research provider boundaries', () => {
  it('separates private extraction from de-identified public research and counts usage', async () => {
    const { opts, bodies } = fake([claim]);
    const result = await research(scenario(), opts);
    expect(bodies[0].tools).toBeUndefined();
    expect(bodies[0].input).toContain('Require dual displays');
    expect(bodies[0].input).not.toMatch(/Jane|1182/);
    expect(bodies[1]).toMatchObject({ model: MODEL, store: false, reasoning: { effort: 'high' }, max_tool_calls: MAX_SEARCHES });
    expect(bodies[1].input).toContain('Sony');
    expect(bodies[1].input).not.toMatch(/Private|Client Room|Jane|dual displays|1182/i);
    expect(result).toMatchObject({ inputTokens: 1000, outputTokens: 100, searches: 1 });
    expect(result.findings.find(f => f.title === claim.title)?.evidence[0].url).toBe(cited);
    expect(result.findings.some(f => f.status === 'verified')).toBe(false);
    expect(result.requirements.find(r => r.text === 'Two displays.')?.sourceIds).toEqual(['notes']);
    expect(bodies[1].include).toEqual(['web_search_call.action.sources']);
    expect(bodies[1].text).toMatchObject({ format: { type: 'json_schema', strict: true, schema: { type: 'object', additionalProperties: false } } });
  });

  it('keeps manual passages private, discards stale answers and limits public intent to fixed technical questions', async () => {
    const ctx = context([item('Episode', 'Link', 'Episode Link')], [
      { kind: 'manual', id: 'manual:2', title: 'Product guide', text: 'Unique manual excerpt from page 10.' },
      { ...source('Discard me after edits.'), id: 'answer:old' },
      source('Bedroom needs wireless audio from Control4.'),
    ]);
    const { opts, bodies } = fake([]);
    await research(ctx, opts);
    expect(bodies[0].input).toContain('Unique manual excerpt');
    expect(bodies[0].input).not.toContain('Discard me');
    expect(bodies[0].tools).toBeUndefined();
    expect(bodies[1].input).not.toMatch(/Unique manual|Bedroom|Discard me/);
    expect(bodies[1].input).toContain('Control4 source selection');
  });

  it('drops hallucinated, unsafe and wrong-variant references even when a provider returned them', async () => {
    const forged = 'https://other.org/forged.pdf', unsafe = 'javascript:alert(1)';
    const { opts } = fake([{ ...claim, url: forged }, { ...claim, url: unsafe }, { ...claim, excerpt: 'T1-XL requires a spacer' }], [cited, unsafe]);
    const result = await research(scenario(), opts);
    expect(result.findings.some(f => f.evidence.some(e => e.url))).toBe(false);
  });

  it('never exposes custom items to search', async () => {
    const { opts, bodies } = fake([]);
    const ctx = scenario();
    ctx.lines[0].productId = null;
    await research(ctx, opts);
    expect(bodies).toHaveLength(1);
    expect(bodies[0].tools).toBeUndefined();
  });

  it('fails closed on tool overruns and rejected requests without leaking details', async () => {
    const { opts } = fake([claim], [cited], MAX_SEARCHES + 1);
    await expect(research(scenario(), opts)).rejects.toThrow('could not validate');
    opts.fetch = async () => new Response('private order data', { status: 429 });
    await expect(research(scenario(), opts)).rejects.toThrow('Engineering research failed (HTTP 429).');
  });
});

describe('Web results with multiple response phases', () => {
  const say = (phase:string|null,text:string)=>({
    type:'message',status:'completed',phase,content:[{type:'output_text',text}],
  });
  const final=say('final_answer',JSON.stringify({findings:[claim]}));
  const tool={type:'web_search_call',status:'completed',action:{sources:[{type:'url',url:cited},{type:'api',name:'feed'}]}};
  const run=(output:unknown[],status='completed')=>research(context([item('Sony','T1','TV')]),{
    signal:new AbortController().signal,apiKey:'fake',
    fetch:async()=>Response.json({status,output,usage:{input_tokens:38242,output_tokens:2251}}),
  });

  it('uses only the final JSON after four searches and ignores commentary and unrelated null fields',async()=>{
    const urls=Array.from({length:41},(_,i)=>({url:'https://example.com/ref-'+i}));
    const result=await run([
      {type:'reasoning',content:null,status:null},
      say('commentary','Checking equipment'),tool,
      say(null,'Progress'),{...tool,action:{sources:urls}},tool,tool,
      say('commentary','This is not a finding.'),final,
    ]);
    expect(result).toMatchObject({searches:4,inputTokens:38242,outputTokens:2251});
    expect(result.findings.flatMap(f=>f.evidence.map(e=>e.url).filter(Boolean))).toEqual([cited]);
  });
  it('preserves a strict final answer and complete search evidence boundary',async()=>{
    await expect(run([tool,say('commentary',JSON.stringify({findings:[claim]}))])).rejects.toThrow('unambiguous');
    await expect(run([tool,final,final])).rejects.toThrow('unambiguous');
    await expect(run([tool,final],'incomplete')).rejects.toThrow('did not complete');
    await expect(run([{...tool,status:'failed'},final])).rejects.toThrow('incomplete');
    await expect(run([tool,say('final_answer','private provider error')])).rejects.toThrow('not valid JSON');
    await expect(run([tool,say('final_answer','{"findings":[{}]}')])).rejects.toThrow('required fields');
    const result=await run([{...tool,action:{sources:null}},final]);
    expect(result.findings.some(f=>f.evidence.some(e=>e.url))).toBe(false);
  });
});
