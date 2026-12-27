import { PgDialect } from 'drizzle-orm/pg-core';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_BUSINESS_RULES } from '@shared/business-rules';
import type { Db } from '../../server/db';
import { estimateAI, type EstimateOptions } from '../../server/proposals/consultations/estimate-ai';
import { cleanTranscript, speakerChanges } from '../../server/proposals/consultations/design';
import { catalogUpc, excerpts } from '../../server/proposals/consultations/openai-draft';

vi.mock('../../server/rules/store', () => ({ getBusinessRule: async () => DEFAULT_BUSINESS_RULES.proposalPricing }));

const equipment = {
  id: 'p1', name: 'Studio ceiling speaker', model: 'S-8', sku: 'S-8', manufacturer: 'Studio', category: 'Speakers',
  priceCents: 38099, costCents: 19040, taxable: true, labor: 0.35, image: 'https://private.test/', unit: 'ea',
  supplier: 'PrivateVendor', pricingStatus: 'verified', active: true, discontinued: false, description: 'internal notes',
};
const location = 'Two in the dining room.';
const purpose = 'Use ceiling speakers.';
const transcript = '[00:01:22.020] Speaker 3: ' + purpose + '\n[00:02:12.235] Speaker 1: ' + location +
  ' Dealer margin is 40%. Call 222-333-4545 or email sales@example.com.';
const item = { productId: 'p1', quantity: 2, room: 'Dining room', system: 'Music', basis: 'requested', citations: [purpose, location], reason: '' };
const draft = {
  title: 'Multi-room music', summary: 'Music for the dining room.', scope: 'Dining room — fit a pair of ceiling speakers.',
  items: [item], questions: [] as string[], assumptions: [] as string[],
};
function fixture(output: unknown = draft, first = [equipment], second = first) {
  const execute = vi.fn().mockResolvedValueOnce({ rows: first }).mockResolvedValueOnce({ rows: second });
  const fetch = vi.fn(async (_url: string, _req?: RequestInit) => Response.json({
    status: 'completed', output: [{ type: 'reasoning' }, { type: 'message', content: [{ type: 'output_text', text: JSON.stringify(output) }] }],
    usage: { input_tokens: 245, output_tokens: 53, input_tokens_details: { cached_tokens: 120 } },
  }));
  return { db: { execute } as unknown as Db, transcript, fetch, apiKey: 'fake', signal: AbortSignal.timeout(5000),
    rulesText: 'Preferred product: ceiling speaker = Studio | S-8\nDealer markup 50%.', onUsage: vi.fn(async () => {}) };
}

describe('ProTech Estimating', () => {
  const speaker = (id: string, model: string) => ({
    ...equipment, id, model, sku: 'ST-' + id, name: 'Studio ' + model, category: 'Speakers > Portable',
  });
  async function shortlisted(text: string, rows: typeof equipment[]) {
    const options = fixture({ ...draft, items: [] }, rows);
    options.transcript = text;
    const { plan } = await estimateAI(options);
    expect(plan.lines).toEqual([]);
    const { products } = JSON.parse(JSON.parse(String(options.fetch.mock.calls[0][1]?.body)).input);
    return products.map((p: { id: string }) => p.id) as string[];
  }

  it.each(['eight terabyte', '8-TB', 'eight-terabyte', '8TB'])('retains a matching storage capacity in a crowded catalog (%s)', async size => {
    const other = Array.from({length:180}, (_, n) => ({
      ...speaker('mount-' + n, 'Nova 200'), name:'Studio full motion speaker mount for Nova 200',
    }));
    const disks = [18,8,10].map(n => ({...speaker('disk-' + n, 'Drive'),
      name: 'StorageCo Video Hard Drive (' + n + ' TB)', manufacturer: 'StorageCo', category: 'Storage'}));
    const phrase = 'Discuss full motion Studio speaker mounts for Nova 200.';
    const ids = await shortlisted(phrase+' Get a '+size+' disk for the recorder.', [...other,...disks]);
    expect(ids.slice(0,1)).toEqual(['disk-8']);
    expect(ids).toHaveLength(160);
    expect((await shortlisted(phrase+' I need an eight port switch.', [...other,...disks]))[0]).not.toBe('disk-8');
  });

  it('retains distinct spoken models among competing mounts without adding purchases or bypassing availability', async () => {
    const mounts = Array.from({ length: 180 }, (_, n) => ({
      ...speaker('mount-' + n, 'Nova 200 | Black'), name: 'Studio full motion speaker mount for Nova 200',
    }));
    const nova = speaker('nova', 'Nova 200 | Black');
    const rows = [
      ...mounts, nova, speaker('alto', 'Alto-350 (White)'), speaker('wave', 'Wave Max - Black'),
      { ...nova, id: 'retired', discontinued: true }, { ...nova, id: 'inactive', active: false },
      { ...nova, id: 'owned', supplier: 'Client supplied' },
      { ...nova, id: 'unpriced', priceCents: 0 }, { ...nova, id: 'sample', pricingStatus: 'sample' },
    ];
    const ids = await shortlisted('Discuss full motion Studio speaker mounts. We own the Nova two hundred. ' +
      'Compare the Alto 350 and Wave Max. No new purchases.', rows);
    expect(ids).toHaveLength(160);
    expect(ids.slice(0, 3).sort()).toEqual(['alto', 'nova', 'wave']);
    expect(ids).not.toContain('retired');
    expect(ids).not.toContain('inactive');
    expect(ids).not.toContain('owned');
    expect(ids).not.toContain('unpriced');
    expect(ids).not.toContain('sample');
  });

  it.each([
    ['Compare the white Studio Nova 200 with a black mount.', 'white'],
    ['Check the Nova-200 in black and the white bracket.', 'black'],
  ])('prioritizes a finish attached to the spoken model — %s', async (text, first) => {
    const ids = await shortlisted(text, [speaker('black', 'Nova 200 | Black'), speaker('white', 'Nova 200 | White')]);
    expect(ids[0]).toBe(first);
  });

  it('finds a late plain-language stock name among similar row names without growing the prompt or billing it',async () => {
    const rows = Array.from({length:190}, (_,i) =>
      ({...speaker('mount-'+i,'Amplifier '+i),name:'Amplifier wall mount for Studio monitor '+i}));
    const target = {...speaker('stock','Solar'),name:'Solace hollow wall bracket',manufacturer:'Solace'};
    const first = Array.from({length:205}, (_,i) => 'filler'+String.fromCharCode(97+Math.floor(i/26),97+i%26)).join(' ');
    const speech = 'Our old Studio monitor has an amplifier wall mount. '+first+'. '+first+'. Include one Solace hollow wall bracket.';
    const options = fixture({...draft,items:[]},[...rows,target]);
    options.transcript = speech;
    const { plan } = await estimateAI(options);
    const statement = vi.mocked(options.db.execute).mock.calls[0][0];
    if (typeof statement === 'string') throw new Error('Expected a parameterized catalog query.');
    expect(new PgDialect().sqlToQuery(statement.getSQL()).params).toContain('%solace%');
    const {products} = JSON.parse(JSON.parse(String(options.fetch.mock.calls[0][1]?.body)).input);
    expect(products).toHaveLength(160);
    expect(products[0].id).toBe('stock');
    expect(plan.lines).toEqual([]);
    expect(options.fetch).toHaveBeenCalledTimes(1);
  });

  it('keeps multiple finishes available when the spoken product name leaves the finish open',async () => {
    const rows = Array.from({length:180}, (_,i) => ({
      ...speaker('accessory-'+i,'Mini accessory '+i),name:'Wave Mini enclosure for Studio audio speakers '+i,
    }));
    const models = ['Bronze','Pearl'].map((finish,i) => ({...speaker('choice-'+i,'VX-1'+i),
      manufacturer:'Anise',name:'Anise Wave Mini ('+finish+')'}));
    const ids = await shortlisted('The Studio audio speakers are already installed. Order one Wave Mini.',[...rows,...models]);
    expect(ids.slice(0,2).sort()).toEqual(['choice-0','choice-1']);
  });

  it('searches for a late separated model despite the transcript token limit', async () => {
    const options = fixture({ ...draft, items: [] }, [speaker('alto', 'Alto-350 | White')]);
    options.transcript = Array.from({ length: 210 }, (_, n) => 'word' + n).join(' ') + '. Try Alto three hundred and fifty.';
    await estimateAI(options);
    const statement = vi.mocked(options.db.execute).mock.calls[0][0];
    if (typeof statement === 'string') throw new Error('Expected a parameterized catalog query.');
    const { params } = new PgDialect().sqlToQuery(statement.getSQL());
    expect(params).toEqual(expect.arrayContaining(['%alto 350%', '%alto-350%', '%alto350%']));
  });

  it.each(['camera 100', 'Era 1000', 'Era 100X', 'Era. 100 feet away', 'Era speakers under 100',
    'Era one hundred and twenty five', 'portable speaker'])(
    'does not treat partial or disconnected words as a named model — %s', async (other) => {
      const ids = await shortlisted('Discuss the Studio ' + other + ' and the Alto 350.', [
        speaker('a', 'Era 100 | Black'), speaker('b', 'Portable Speaker - Black'), speaker('z', 'Alto 350 | White'),
      ]);
      expect(ids[0]).toBe('z');
    },
  );

  it('keeps a small named product family available in a long visit without selecting a finish', async () => {
    const crowded = Array.from({length:260}, (_,i) => ({
      ...speaker('mount-' + i, 'Studio reference ' + i), name: 'Studio amplifier and speaker mount ' + i,
    }));
    const models = ['Birch','Walnut'].map((finish,i) => ({
      ...speaker('rare-' + i, 'ZB-38' + i), manufacturer: 'West', name: 'West Lyric console (' + finish + ')',
    }));
    const old = 'The Studio amplifier and speaker mounts are all staying. ';
    const ids = await shortlisted(old + 'We need to purchase a Lyric for the music room.', [...crowded,...models]);
    expect(ids).toHaveLength(160);
    expect(ids.slice(0,2).sort()).toEqual(['rare-0','rare-1']);
    // A similar word must not get the special ordering priority.
    const similar = await shortlisted(old + 'We need to purchase a lyrical piece.', [...crowded,...models]);
    const ordinary = await shortlisted(old + 'We need to purchase a musical piece.', [...crowded,...models]);
    expect(similar).toEqual(ordinary);
    expect(similar.slice(0,2).sort()).not.toEqual(['rare-0','rare-1']);
  });

  it('uses a public drive label without disclosing restricted data or changing the catalog SKU', async () => {
    const sku = '12TB StorageCo Internal Hard Drive HDD';
    const drive = {...equipment, model:sku,sku, name:'StorageCo Hard Drive (12 TB)', category:'Storage'};
    const order = 'Order a twelve-terabyte StorageCo hard drive.';
    const opts=fixture({...draft, items:[{...item, citations:[order], quantity:1}]}, [drive,
      {...drive,id:'private-id',sku:sku+' internal list'},
      {...drive,id:'bad-model',model:sku+' costs'},
      {...drive,id:'bad-category',category:'Internal Hard Drive'},
      {...drive,id:'bad-name',name:'Internal hard drive, internal notes'},
      {...drive,id:'bad-sku',sku:sku+' 222-333-4545'},
    ]);
    opts.transcript = order+' Internal hard drive discount and costs are private.';
    const {plan}=await estimateAI(opts);
    expect(plan.lines.map(p => p.sku)).toEqual([sku]);
    const input = JSON.parse(String(opts.fetch.mock.calls[0][1]?.body)).input;
    expect(input).not.toMatch(/internal|discount|private|222-333-4545/i);
    expect(JSON.parse(input).products.map((p:{sku:string})=>p.sku)).toEqual(['12TB StorageCo hard drive HDD']);
  });

  it.each([
    ['Order a twelve terabyte hard drive.',1,1],
    ['Order a ten-terabyte hard drive.',1,0],
    ['Order a twelve terabyte hard drive.',12,0],
    ['Supply two twelve-terabyte hard drives.',2,1],
    ['Give me a twelve TB hard drive or an eight TB hard drive.',1,0],
    ['Use my existing twelve TB hard drive.',1,0],
    ['Do not include a new twelve TB hard drive.',1,0],
    ['Buy a new twelve terabyte hard drive for the recorder.',1,1],
  ])('does not treat capacity as quantity or swap capacities (%s)', async (order, quantity, count) => {
    const drive = {...equipment, sku:'HD12', model:'H12', name:'StorageCo Hard Drive (12 TB)', category:'Storage'};
    const opts=fixture({...draft,items:[{...item,citations:[order],quantity}]},[drive]);
    opts.transcript = order;
    expect((await estimateAI(opts)).plan.lines).toHaveLength(count);
  });

  it('accepts public catalog units while keeping contact and financial details out of the request', async () => {
    const names = ['3,500-Lumen projector','1,600 VA rack UPS','1,200 lb door lock',
      '2,000 VA work order $1,234','1,000 lb door lock 222-333-4545','Price 1,299','Monitor 3,200.00'];
    const rows = names.map((name, i) => ({ ...speaker('part-' + i, 'XR-' + i), name }));
    const ids = await shortlisted('I need a new UPS, projector and door lock for the studio.', rows);
    expect(ids.sort()).toEqual(['part-0','part-1','part-2']);
  });

  it('separates a purchased accessory from a retained device and a tested cable', async () => {
    async function choose(name:string, lines:string[]) {
      const part={...equipment, name,category:'Video',manufacturer:'Vista',model:'VT31',sku:'VT31'};
      const options=fixture({ ...draft, items:[{ ...item, quantity:1, room:'Office', system:'Video', citations:lines }] },[part]);
      options.transcript=lines.join('\n');
      return (await estimateAI(options)).plan.lines.map(p => p.sku);
    }
    const driver='Vista receiver driver';
    expect(await choose(driver,['Keep the old receiver and order a Vista receiver driver.'])).toEqual(['VT31']);
    expect(await choose(driver,['Keep the Vista receiver driver and order a new receiver.'])).toEqual([]);
    expect(await choose(driver,['Keep the receiver but maybe order a Vista receiver driver later.'])).toEqual([]);
    expect(await choose(driver,['Keep the receiver but do not include a Vista receiver driver.'])).toEqual([]);
    const mount='Vista display bracket';
    expect(await choose(mount,['Order one Vista display bracket.', 'We checked that bracket and the existing HDMI cable works.']))
      .toEqual(['VT31']);
    expect(await choose(mount,['Use the existing Vista display bracket and the existing HDMI cable works.'])).toEqual([]);
  });

  it('keeps a confirmed order separate from a failed feature, in either sentence order',async () => {
    const device={...equipment,name:'Vista wall light switch',manufacturer:'Vista',model:'VS12',sku:'VS12',category:'Lighting'};
    const order='Supply a Vista wall light switch in the entry';
    for (const [clause,count] of [
      [order+' because those lights do not dim.',1],
      ['Those lights do not dim so supply a Vista wall light switch in the entry.',1],
      ['Do not '+order.toLowerCase()+' because those lights do not dim.',0],
      [order+' because those lights do not dim unless it is optional.',0],
      [order+' because those lights do not dim?',0],
      [order+' but do not put it on the order.',0],
    ]as const) {
      const options=fixture({ ...draft, items:[{ ...item,quantity:1,room:'Entry',system:'Lighting',citations:[clause] }] },[device]);
      options.transcript=clause;
      expect((await estimateAI(options)).plan.lines,clause).toHaveLength(count);
    }
  });

  it('keeps distributor codes local on first and revised drafts and checks all other fields', async () => {
    const product = {...equipment, name:'Orchard Room Amplifier', manufacturer:'Orchard', sku:'552171-68903', model:'OA-2047-31-325R'};
    const unsafe = [{...product, id:'bad-a', name:'Room Amplifier 4107772727'},
      {...product,id:'bad-b', sku:'private-559003-8755'}, {...product, id:'bad-c', model:'Call 6664448520'}];
    const text = 'Supply one Orchard Room Amplifier in the Gallery.';
    const current = {...draft,items:[{...item,room:'Gallery',quantity:1,citations:[text]}]};
    const options = fixture(current,[product,...unsafe]);
    options.transcript = text;
    const first = await estimateAI(options);
    expect(first.plan.lines).toMatchObject([{sku:product.sku,model:product.model}]);
    const {id,name,sku,model,manufacturer,category} = product;
    const next = {...options,db:fixture(current,[product]).db};
    await estimateAI(next,{previous:first,products:[{id,name,sku,model,manufacturer,category,preferredFor:[]}],feedback:[]});
    expect(options.fetch).toHaveBeenCalledTimes(2);
    for (const call of options.fetch.mock.calls) {
      const body = String(call[1]?.body);
      expect(body).not.toMatch(/552171|2047-31|410777|559003|666444|bad-[abc]/);
      const input = JSON.parse(JSON.parse(body).input);
      expect(input.products).toHaveLength(1);
      expect(input.products[0]).toMatchObject({id:'p1',sku:'',name:product.name});
      expect(input.products[0]).not.toHaveProperty('model');
    }
  });

  it('keeps verified products with a real barcode or public measurements, omitting numeric vendor identifiers', async () => {
    const sku = '887276999203';
    expect(catalogUpc(sku)).toBe(true);
    expect(catalogUpc('887276999204')).toBe(false);
    const projector = { ...equipment, name:'Laser projector 3,300 lumens', sku, model:'PX-300', category:'Projectors' };
    const ups = {...equipment, name:'Rack UPS 1.44 kVA', id:'p2', model:'UPS-15', sku:'U-15', category:'Power'};
    const privateInfo = {...ups, id:'p3', name:'Rack UPS 1.44 kVA Call 2223334545'};
    const citation = 'Provide a laser projector and a rack UPS in the Studio.';
    const options = fixture({ ...draft, items:[{...item,quantity:1,room:'Studio',system:'Video',citations:[citation]}]},
      [projector,ups,privateInfo]);
    options.transcript = citation;
    const result = await estimateAI(options);
    expect(result.plan.lines[0]?.sku).toBe(sku);
    const body = String(options.fetch.mock.calls[0][1]?.body);
    expect(body).not.toMatch(/887276999203|2223334545|PrivateVendor|38099|19040/);
    const {products} = JSON.parse(JSON.parse(body).input);
    expect(products).toEqual(expect.arrayContaining([expect.objectContaining({id:'p1',sku:'',model:'PX-300'}),
      expect.objectContaining({id:'p2',name:ups.name})]));
    expect(products).toHaveLength(2);
  });

  it.each([
    ['Actually omit that television.',0],
    ['Never mind.',0],
    ['Hold off.',0],
    ['01:03 [B] Hold off for now.',0],
    ['[B] Cancel that.',0],
    ['[speaker 2] Please cancel that.',0],
    ['[B] Hold off on the remote.',1],
    ['[A] Wait until I tell you about the kitchen.',1],
    ['Please cancel it.',0],
    ['Omit the TV in the garage.',1],
    ['Omit the TV mount.',1],
    ['Skip the speaker.',1],
  ])('checks a direct uncited reversal without removing a different device or room — %s', async (later,expected) => {
    const tv={...equipment, name:'LG 65-inch C6 television', manufacturer:'LG', sku:'OLED65C6PUA', model:'OLED65C6PUA',category:'TVs'};
    const citation='Please supply the LG C6 television in the den.';
    const options=fixture({...draft,items:[{...item,quantity:1,room:'Den',system:'Video',citations:[citation]}]},[tv]);
    options.transcript=citation+'\n'+later;
    const result=await estimateAI(options);
    expect(result.plan.lines).toHaveLength(expected);
    if (!expected) expect(result.plan.finished).toBe(false);
  });
  it.each([
    ["We're looking at a new fifty five inch TV.", "We'll get maybe one or two steps down from that.", '', 1],
    ["Please include a 55-inch OLED TV.", 'Maybe a tier down.', '', 1],
    ["Please include a 55-inch OLED TV.", 'Maybe a tier down.', 'Actually omit that television.', 0],
    ["Please include a 55-inch OLED TV.", 'Maybe a tier down or skip it.', '', 0],
    ['Maybe buy a new 55-inch TV.', 'Maybe a tier down.', '', 0],
    ['The existing 55-inch TV is staying.', 'Maybe a tier down.', '', 0],
    ['Please include a 65-inch TV.', 'Maybe a tier down.', '', 0],
    ['Please include a 55-inch TV.', 'Maybe the TV in a later phase.', '', 0],
  ])('separates grade choices from the display order — %s %s %s', async (order, grade, later, expected) => {
    const tv = { ...equipment, name:'Samsung 55" S90F OLED TV', manufacturer:'Samsung', sku:'QN55S90FAFXZA', model:'S90F', category:'TVs' };
    const options = fixture({...draft, items:[{...item, quantity:1, room:'Den', system:'Video',
      basis:'recommendation', reason:'Base display choice.', citations:[order, grade]}]}, [tv]);
    options.transcript = [order, grade, later].join(' ').trim();
    const result = await estimateAI(options);
    expect(result.plan.lines).toHaveLength(expected);
    if (expected) expect(result.evidence[0].quote).toBe(order);
  });

  it.each([
    ['Keep our television and supply a new wall bracket.', 'bracket'],
    ['The customer owns the TV, but please add one wall bracket.', 'bracket'],
    ['The client will provide the bracket and we will supply a new television.', 'display'],
    ['Supply a new television and keep the existing bracket.', 'display'],
    ['The owner supplies the television and wall bracket.', ''],
    ['If we keep our television and supply a wall bracket, would that work?', ''],
    ['Keep our television and supply a new wall bracket. Actually omit the bracket.', ''],
  ])('applies ownership to the device actually named — %s', async (speech, expected) => {
    const catalog = [
      { ...equipment, id:'display', name:'LG 65-inch C6 television', manufacturer:'LG', sku:'OLED65C6PUA', model:'OLED65C6PUA',category:'TVs' },
      { ...equipment, id:'bracket', name:'Wall bracket', manufacturer:'Studio', sku:'WB-ART', model:'ART',category:'Mounts' },
    ];
    const citation = speech.split(' Actually')[0];
    const opts = fixture({...draft, items:catalog.map(p=>({...item,productId:p.id,room:'Den',system:'Video',quantity:1,citations:[citation]}))}, catalog);
    opts.transcript = speech;
    const { plan } = await estimateAI(opts);
    expect(plan.lines.map(l=>l.productId)).toEqual(expected ? [expected] : []);
  });

  it('distinguishes alternating use from an alternative purchase',async()=>{
    const phrase = 'Supply one Studio ceiling speaker for the dining room.';
    for (const [reason,amount] of [['To alternate using two sources.',1],['An alternate speaker.',0]] as const) {
      const opts = fixture({...draft,items:[{...item,citations:[phrase],quantity:1,reason}]});
      opts.transcript = phrase;
      expect((await estimateAI(opts)).plan.lines).toHaveLength(amount);
    }
  });

  it('counts equivalent reference sets once without treating new evidence as the same order', async () => {
    const part = { ...equipment, name:'Studio digital source', model:'SRC-1', sku:'SRC-1', category:'Sources' };
    const line = { ...item, quantity:1, room:'Music Room' };
    const opts = fixture({ ...draft, items: [['[1]', '[2]'], ['[2]', '[1]']].map(citations=>({...line,citations})) }, [part]);
    opts.transcript = 'This is the Music Room. Supply one Studio SRC-1 digital source.';
    const result = await estimateAI({ ...opts, standards:{text:'',skus:[],topics:[],hold:false} });
    expect(result.plan.lines.map(l=>l.quantity)).toEqual([1]);
  });

  it('uses the catalog sale unit, discloses only the pack size and holds a changed sale unit', async () => {
    for (const [initial, actual, count, size] of [
      ['Each', 'Each', 2, undefined], ['Pair', 'Pair', 1, 2], ['Pack', 'Pack', 0, null],
      ['Pair', 'Each', 0, 2], ['Each', 'Pair', 0, undefined],
    ] as const) {
      const phrase = 'Order two Studio ceiling speakers in the dining room.';
      const opts = fixture({...draft, items:[{...item,citations:[phrase]}]},
        [{...equipment,unit:initial}], [{...equipment,unit:actual}]);
      opts.transcript = phrase;
      const result = await estimateAI(opts);
      const { products } = JSON.parse(JSON.parse(String(opts.fetch.mock.calls[0][1]?.body)).input);
      expect(products[0].unitsPerSale).toBe(size);
      expect(products[0]).not.toHaveProperty('unit');
      expect(result.plan.lines.map(l=>l.quantity), initial + '/' + actual).toEqual(count ? [count] : []);
    }
  });

  it('collapses identical numbered readings once but holds conflicting amounts or evidence', async () => {
    const one = { ...item, citations:['[1]'], quantity:1, room:'Music Room' };
    const part = { ...equipment, name:'Studio digital source', model:'SRC-1', sku:'SRC-1', category:'Sources' };
    for (const [other, expected] of [[one,1],[{...one, quantity:2},0],[{...one, citations:['[2]']},0]] as const) {
      const opts = fixture({...draft, items:[one,other]}, [part]);
      opts.transcript = 'Supply a Studio SRC-1 digital source in the Music Room. Add an SRC-1 in that room.';
      const selection: NonNullable<EstimateOptions['selection']> =
        {model:'test',passes:0,lookups:0,items:[],requirements:[]};
      const result = await estimateAI({...opts,selection,standards:{text:'',skus:[],topics:[],hold:false}});
      expect(selection.repeatedRows ?? 0).toBe(expected);
      expect(result.plan.lines.map(l=>l.quantity)).toEqual(expected ? [1] : []);
    }
  });

  it('resolves only the explicitly named size within a single offered display series', async () => {
    const tv = (size:number,series='A80L')=>({...equipment, id:String(size), manufacturer:'Sony',
      name:'Sony ' + size + '-inch ' + series + ' OLED TV', model:series, sku:'XR-' + size + series, category:'TVs' });
    const instruction = 'Please order one Sony 77-inch A80L OLED television for the den.';
    for (const [speech,rows,expected] of [
      [instruction,[tv(65),tv(77)],'77'],
      [instruction,[tv(65),tv(77,'A95L')],''],
      [instruction,[tv(65),tv(77),{...tv(77),id:'alternative',sku:'XR-77A80L-B'}],''],
      [instruction.replace('A80L ',''),[tv(65),tv(77)],''],
      [instruction.replace('order','avoid'),[tv(65),tv(77)],''],
      [instruction+' Actually cancel that TV.',[tv(65),tv(77)],''],
    ] as const) {
      const opts = fixture({...draft, items:[{...item,productId:'65',quantity:1,room:'Den',citations:['[1]']}]}, [...rows]);
      opts.transcript = speech;
      const selection: NonNullable<EstimateOptions['selection']> =
        {model:'test',passes:0,lookups:0,items:[],requirements:[]};
      const result = await estimateAI({...opts,selection,standards:{text:'',skus:[],topics:[],hold:false}});
      expect(selection.items[0].cites).toEqual([1]);
      if (expected) expect(selection.sizeCorrections).toEqual([{from:'XR-65A80L',to:'XR-77A80L'}]);
      expect(result.plan.lines.map(l=>l.productId)).toEqual(expected?[expected]:[]);
    }
  });

  it('recognizes a withdrawn device by spoken type even when the product name is only its model', async () => {
    const speaker = {...equipment,name:'Studio X100', model:'X100',sku:'ST-X100',category:'Speakers'};
    for(const [last,n] of [['Cancel that speaker.',0],['Omit the speaker in the den.',1],
      ['Actually skip the bracket.',1],['Can we skip the speaker?',1]] as const) {
      const speech = 'Add one Studio X100 speaker for the dining room.';
      const opts = fixture({...draft, items:[{...item,quantity:1,citations:[speech]}]}, [speaker]);
      opts.transcript = speech+' '+last;
      expect((await estimateAI(opts)).plan.lines).toHaveLength(n);
    }
  });

  it('indexes equipment lists in the middle of a long conversation without creating orders or triggering a second call', async () => {
    const note = 'We can meet the electrician on Wednesday.';
    const inventory = ['We have two speakers.', 'A receiver and two amplifiers.', 'There is a TV above the cabinets.',
      'Three old cameras and a doorbell out front.', 'Leave those alone.'];
    const opts = fixture({...draft, items:[]}, [equipment]);
    const transcript = [...Array(35).fill(note), ...inventory, ...Array(30).fill(note)];
    opts.transcript = transcript.join('\n');
    const result = await estimateAI({...opts, standards:{text:'',skus:[],topics:[],hold:false}});
    const input = JSON.parse(JSON.parse(String(opts.fetch.mock.calls[0][1]?.body)).input);
    expect(input.transcript).toHaveLength(transcript.length);
    expect(input.reviewRanges).toHaveLength(1);
    expect(input.reviewRanges[0].from).toBeLessThanOrEqual(36);
    expect(input.reviewRanges[0].through).toBeGreaterThanOrEqual(40);
    expect(opts.fetch).toHaveBeenCalledTimes(1);
    expect(result.plan.lines).toEqual([]);
  });

  it('supplies a closed list of product IDs and flags room recaps without authorizing sales', async () => {
    const opts = fixture({...draft,items:[]},[equipment]);
    opts.transcript = [
      'Let us recap the plans for the lodge.', 'Keep that TV.', 'Reuse our speakers.',
      'Leave the soundbar in place.', 'The doorbell belongs to the landlord.',
      ...Array.from({length:28},()=> 'There was also a discussion about a porch.'),
      'Here is the total.', 'Add a receiver and speakers.', 'Please order a new display.', 'We need a bracket for the TV.',
    ].join('\n');
    const result = await estimateAI({...opts,standards:{text:'',skus:[],topics:[],hold:false}});
    const body = JSON.parse(String(opts.fetch.mock.calls[0][1]?.body));
    const input = JSON.parse(body.input);
    expect(input.reviewRanges).toHaveLength(2);
    expect(input.transcript.length).toBe(37);
    expect(input.reviewRanges[1].through).toBe(37);
    const schema = body.text.format.schema;
    expect(schema.properties.searches.items.properties.evidence).toEqual({
      type:'string', pattern:String.raw`^\[[1-9][0-9]{0,5}\]$`,
    });
    expect(schema.$defs.catalogId.enum).toEqual(input.products.map((p:{id:string}) => p.id));
    for (const list of ['items','clientInstallations'])
      expect(schema.properties[list].items.properties.productId).toEqual({$ref:'#/$defs/catalogId'});
    expect(result.plan.lines).toEqual([]);
  });

  it('keeps the cited occurrence of an unresolved order and its own follow-up count', async () => {
    const order = 'Order the Studio garden lantern for the patio.';
    const searches = [{query:'Studio garden lantern',room:'Patio',quantity:3,evidence:'[3]'}];
    const opts = fixture({...draft,items:[],searches}, [{...equipment,name:'Studio patio speaker'}]);
    opts.transcript = [order, 'Two of those.', order, 'Three of those.'].join('\n');
    const { plan } = await estimateAI({...opts, standards:{text:'',skus:[],topics:[],hold:false}});
    expect(plan.pendingProducts).toMatchObject([{ room:'Patio', quantity:3, evidence:order, status:'needs_match' }]);
    expect(plan.lines).toHaveLength(0);
  });

  it('follows a revised order only with a matching family, room, unit count and one unambiguous alternative', async () => {
    const tv = (n:number,series='Cove Plus') => ({...equipment,id:String(n),manufacturer:'North',
      name:'North '+n+'" '+series+' TV',model:'Outdoor '+n,sku:'CO-'+n,category:'Displays'});
    const initial = 'Order one North 55 inch Cove Plus TV for the studio.';
    const revised = 'Make it one North 65 inch Cove Plus TV in the studio instead.';
    const cancel = 'Scratch the 55 inch TV in the studio.';
    for (const [withdraw,change,expected] of [
      [cancel,revised,'65'],
      [cancel,revised.replace('one','two'),''],
      [cancel,revised.replace('65','77'),''],
      [cancel,revised.replace('studio','loft'),''],
      [cancel,revised.replace('Cove Plus','Cove'),''],
      [cancel,revised+' Cancel that television.',''],
      [cancel,'Maybe order one North 65 inch Cove Plus TV for the studio.',''],
      [cancel.replace('studio','loft'),revised,'55'],
      [cancel.replace('55','42'),revised,'55'],
      [cancel.replace('TV','TV bracket'),revised,'55'],
      ['If we scratch the 55 inch TV in the studio we could lower the cost.',revised,'55'],
    ]) {
      const opts = fixture({...draft,items:[{...item,productId:'55',room:'Studio',quantity:1,citations:[initial]}]},[tv(55),tv(65)]);
      opts.transcript = ['Buyer: '+initial,'We should check wall width.','Buyer: '+withdraw,'Buyer: '+change].join('\n');
      const selection:NonNullable<EstimateOptions['selection']> = {model:'test',passes:0,lookups:0,items:[],requirements:[]};
      const result = await estimateAI({...opts,selection,standards:{text:'',skus:[],topics:[],hold:false}});
      expect(result.plan.lines.map(l=>l.productId),withdraw+' '+change).toEqual(expected ? [expected] : []);
      if (expected === '65') {
        expect(result.evidence[0].quote).toContain(revised);
        expect(selection.items[0].cites).toEqual([4]);
      }
    }
  });

  it('respects a later explicit removal across turns while protecting unrelated orders',async () => {
    const part = {...equipment,name:'Studio Edge receiver',model:'Edge',sku:'S-R1',category:'AV Receivers'};
    const first = 'Include one Studio Edge receiver in the kitchen.';
    for (const [last,expected] of [
      ['Take the receiver off this quote and keep my current receiver in the kitchen.',0],
      ['Take the receiver off this quote in the office.',1],
      ['Remove the receiver in the kitchen.',0],
      ['Cancel that.',1],
      ['Can you remove the receiver in the kitchen?',1],
      ['Do not remove the receiver from this order.',1],
      ['Cancel the speakers in the kitchen.',1],
    ] as const) {
      const opts=fixture({...draft,items:[{...item,room:'Kitchen',quantity:1,citations:[first]}]},[part]);
      opts.transcript=first+' There is enough ventilation. '+last;
      expect((await estimateAI(opts)).plan.lines,last).toHaveLength(expected);
    }
  });

  it('separates an explicitly ordered accessory from its retained host',async () => {
    const kit = {...equipment,name:'Studio R10 rack kit',model:'R10',sku:'ST-R10',category:'Accessories'};
    for (const [text,count] of [
      ['Order one Studio R10 rack kit to install in the existing cabinet.',1],
      ['Do not order one Studio R10 rack kit for the existing rack.',0],
      ['Keep the existing Studio R10 rack kit in the cabinet.',0],
      ['Order one Studio R10 rack kit if it fits in the existing cabinet.',0],
    ] as const) {
      const opts=fixture({...draft,items:[{...item,quantity:1,citations:[text]}]},[kit]);
      opts.transcript=text;
      expect((await estimateAI(opts)).plan.lines,text).toHaveLength(count);
    }
  });

  it('combines split purchases only when an explicit same-room total resolves the repeated rows',async () => {
    const product={...equipment,name:'Studio Connect',model:'Connect',sku:'ST-C1',category:'Players'};
    const first='Supply one Studio Connect in the hub for the library.';
    const second='Include another Studio Connect in the hub for the lounge.';
    const final='Order two Studio Connects in total for the hub.';
    for (const [end,expected] of [
      [final,2],[final.replace('two','three'),0],[final.replace('hub','office'),0],
      ['Order two in total.',0],['Maybe order two Studio Connects in total for the hub.',0],
      ['Order two Studio Connects in total including the existing one for the hub.',0],
    ] as const) {
      const items=[first,second].map(x=>({...item,quantity:1,room:'Hub',citations:[x,end]}));
      const opts=fixture({...draft,items},[product]);
      opts.transcript=[first,second,end].join('\n');
      const {plan}=await estimateAI({...opts,standards:{text:'',skus:[],topics:[],hold:false}});
      expect(plan.lines.map(l=>l.quantity),end).toEqual(expected ? [expected] : []);
    }
  });

  it('connects split references with approved preferences and uses current local pricing', async () => {
    const options = fixture(draft, [equipment], [{ ...equipment, priceCents: 42000 }]);
    const { plan, evidence } = await estimateAI(options);
    expect(plan.lines).toMatchObject([{ productId: 'p1', quantity: 2, room: 'Dining room', laborHoursPerUnit: 0.35, priceCents: 42000 }]);
    expect(plan.scope).toEqual(draft.scope);
    expect(evidence).toEqual([{ lineKey: 'L1', quote: purpose }]);
    expect(options.onUsage).toHaveBeenCalledExactlyOnceWith({ inputTokens: 245, outputTokens: 53, cachedTokens: 120 });
    expect(options.fetch).toHaveBeenCalledTimes(1);
    const body = String(options.fetch.mock.calls[0][1]?.body);
    expect(body).not.toMatch(/19040|38099|42000|PrivateVendor|222-333|example.com|Dealer markup|40%|https:\/\/private/);
    const payload = JSON.parse(body);
    expect(payload).toMatchObject({ store: false, prompt_cache_options: { mode:'explicit' }, text: { format: { type: 'json_schema', strict: true } } });
    expect(payload.tools).toBeUndefined();
    expect(JSON.parse(payload.input)).toMatchObject({ transcript: [purpose, location], products: [{ id: 'p1', preferredFor: ['ceiling speaker'] }] });
  });

  it('matches a catalog cable box with a thousands separator but never supplies a private vendor or price', async () => {
    const wire = { ...equipment, manufacturer: 'Cable', model: 'C6BX', sku: 'C6BX', category: 'Data cables', name: 'Cat6 cable (1,000 ft)' };
    const citation = 'Run data cables back to the office.';
    const options = fixture({ ...draft, items: [{ ...item, room: 'Office', system: 'Data', quantity: 1, citations: [citation] }] }, [wire]);
    options.transcript = citation;
    const result = await estimateAI(options);
    expect(result.plan.lines[0]?.sku).toBe('C6BX');
    expect(String(options.fetch.mock.calls[0][1]?.body)).not.toMatch(/PrivateVendor|38099|19040/);
  });

  it('uses a numbered purchase decision without inheriting an unrelated option or selling declined work', async () => {
    const modem = { ...equipment, name: 'Studio cable modem', sku:'CM-2', model:'CM-2', category:'Modem' };
    for (const [cite, expected] of [['[1]',1],['[2]',0],['[3]',0],['[99]',0]] as const) {
      const opts = fixture({...draft, items:[{...item, citations:[cite], quantity:1, room:'Office',system:'Network'}]}, [modem]);
      opts.transcript = "Install a new modem in the office. Optional modem for the loft. Don't buy a modem for the den.";
      const result = await estimateAI({...opts, standards:{text:'',skus:[],topics:[],hold:false}});
      expect(result.plan.lines).toHaveLength(expected);
      if (expected) expect(result.evidence[0].quote).toBe('Install a new modem in the office.');
    }
  });

  it('keeps the correct display size and ISP device in a crowded shortlist', async () => {
    const rows = Array.from({length:180}, (_,n) => ({...speaker('bracket'+n, 'Bracket'),name:'Full motion TV mount'}));
    const ids = await shortlisted('A fifty-five inch TV with a full motion mount. Supply a cable modem.', [
      ...rows, {...equipment,id:'tv',name:'Samsung 55" QLED TV'}, {...equipment,id:'modem',name:'Cable Modem'},
    ]);
    expect(ids).toEqual(expect.arrayContaining(['tv','modem']));
  });

  it('filters stale, invented, duplicate, ungrounded and miscounted requests and their associated scope', async () => {
    for (const items of [
      [item, item], [{ ...item, productId: 'not-in-catalog' }], [{ ...item, citations: ['I would really like a pool.'] }],
      [{ ...item, quantity: 3 }], [{ ...item, citations: ['Two in the dining'] }],
    ]) {
      const options = fixture({ ...draft, items });
      const { plan } = await estimateAI(options);
      expect(plan.lines).toEqual([]);
      expect(plan.openQuestions.length).toBeGreaterThan(0);
      expect(plan.scope).not.toContain('ceiling speakers');
    }
    for (const overrides of [{ pricingStatus: 'sample' }, { discontinued: true }, { model: 'Z8' }, { priceCents: 0 }, { active: false }]) {
      const { plan } = await estimateAI(fixture(draft, [equipment], [{ ...equipment, ...overrides }]));
      expect(plan.lines).toEqual([]);
    }
  });

  it('excludes explicitly negated equipment even if the quoted words omit the negation', async () => {
    const options = fixture({ ...draft, items: [{ ...item, citations: ['two ceiling speakers'] }] });
    options.transcript = 'Do not install two ceiling speakers in the dining room.';
    expect((await estimateAI(options)).plan.lines).toEqual([]);
  });

  it('flags inferred dependencies for review and withholds unsafe prose', async () => {
    const options = fixture({ ...draft, summary: 'Our margin is 50%.', items: [{
      ...item, citations: [purpose], basis: 'recommendation', reason: 'Recommended stereo pair.',
    }] });
    const { plan } = await estimateAI(options);
    expect(plan.openQuestions.join(' ')).toContain('Recommended stereo pair');
    expect(plan.summary).not.toContain('margin');
    expect(plan.finished).toBe(false);
  });

  it.each([
    ['in-wall', 'keep the four overhead', '', 1],
    ['in-wall', 'keep the two side speakers', '', 0],
    ['in-wall', 'keep the four overhead and the side pair', '', 0],
    ['in-wall', 'keep the four overhead', 'Actually, leave those out.', 0],
    ['in-wall', 'keep the four overhead', 'We own the side speakers.', 0],
    ['in-wall', 'keep the four overhead', 'The side speakers are owner supplied.', 0],
    ['in-wall', 'keep the four overhead', 'Make the side speakers optional.', 0],
    ['ceiling', 'keep the four overhead', '', 0],
  ] as const)('separates speaker layout from ownership — %s, %s, %s', async (type, keep, hold, expected) => {
    const pair = { ...equipment, name: 'Studio Array ' + type + ' speakers (Pair)', model: 'Array S-85 (Pair)' };
    const layout = "The way you've got it laid out, we can do a seven speaker setup and then " + keep + '.';
    const decision = "For the sides we'll do the pair of the Array eighty-fives.";
    const citations = [decision, layout, ...(hold ? [hold] : [])];
    const options = fixture({ ...draft, items: [{ ...item, citations, quantity: 1,
      basis: 'recommendation', reason: 'One pair for the sides.' }] }, [pair]);
    options.transcript = citations.join('\n');
    const { plan, evidence } = await estimateAI(options);
    expect(plan.lines).toHaveLength(expected);
    if (expected) {
      expect(plan.lines[0]).toMatchObject({ productId: pair.id, quantity: 1, priceCents: pair.priceCents });
      expect(evidence[0].quote).toEqual(decision);
      const wrong = fixture({ ...draft, items: [{ ...item, citations, quantity: 1, basis: 'recommendation',
        reason: 'One pair for the sides.' }] }, [{ ...pair, model:'Array S-65 (Pair)' }]);
      wrong.transcript = options.transcript;
      expect((await estimateAI(wrong)).plan.lines).toHaveLength(0);
    }
  });

  it('does not substitute a Halo Touch or a white turret during specialty recovery', async () => {
    const touch = { ...equipment, id: 'touch', manufacturer: 'Control4', name: 'Halo Touch Black', model: 'Halo Touch', sku: 'C4-HALO-TS-BL' };
    const turret = { ...equipment, id: 'turret', manufacturer: 'UniFi', name: 'G6 Turret White', model: 'G6 Turret', sku: 'UVC-G6-Turret-W' };
    const tv = { ...equipment, id: 'tv', manufacturer: 'Samsung', name: '77-inch S95H OLED TV', model: 'S95H', sku: 'QN77S95HAFXZA' };
    const citations = ['Use a Halo remote.', 'Install a black turret camera.', 'Use the 77-inch S95H in the living room.'];
    const products = [touch, turret, tv];
    const empty = await estimateAI(fixture({ ...draft, items: [] }));
    const options = fixture({ ...draft, items: products.map((p, index) => ({
      ...item, productId: p.id, quantity: 1, room: 'Living room', citations: [citations[index]],
    })) }, products);
    options.transcript = citations.join(' ');
    const { plan } = await estimateAI(options, {
      previous: empty,
      specialtyOnly: true,
      feedback: [],
      products: products.map(({ id, name, manufacturer, model, sku, category }) =>
        ({ id, name, manufacturer, sku, model, category, preferredFor: [] })),
    });
    expect(plan.lines.map((line) => line.sku)).toEqual(['QN77S95HAFXZA']);
    expect(plan.openQuestions).toHaveLength(3);
  });

  it('limits a follow-up to pending purchases, with original citations and no second scope or summary', async () => {
    const offer = {...equipment, id:'modem', manufacturer:'Studio', sku:'CM-22', name:'Studio cable modem', model:'CM-22', category:'Modems'};
    const { id, manufacturer, sku, name, model, category } = offer;
    const sentence = 'Install one cable modem in the office.';
    const first = await estimateAI(fixture({ ...draft, items: [] }));
    first.plan.pendingProducts = [{ name:'Cable modem', query:'cable modem', status:'needs_match', evidence:sentence, quantity:1, room:'Office' }];
    const correction = { previous:first, specialtyOnly:true, feedback:[], products:[{ id, manufacturer, sku, name, model, category, preferredFor:[] }] };
    const chosen = { ...item, productId:id, room:'Office', system:'Network', quantity:1, request:1, citations:['[22]'] };
    for (const [choice, count] of [[chosen,1],[{...chosen,citations:['[22],']},1],
      [{...chosen,citations:['[2],[22]']},0],[{...chosen,citations:['[22]','[200],']},0],
      [{...chosen,citations:['[22] unclear']},0],[{...chosen, quantity:2},0],[{...chosen,room:'Guest'},0],
      [{...chosen, request:2},0],[{...chosen, citations:['[1]']},0]] as const) {
      const opts = fixture({items:[choice]}, [offer]);
      opts.transcript = 'Unrelated design discussion. ' + 'We enjoy music here. '.repeat(20) + sentence;
      const result = await estimateAI({...opts, recorderSummary:'Long private recorder recap.', standards:{text:'',skus:[],topics:[],hold:false}},correction);
      const request = JSON.parse(String(opts.fetch.mock.calls[0][1]?.body));
      const body = JSON.parse(request.input);
      expect(request.input).not.toContain('Unrelated design discussion');
      expect(body.recorderSummary).toBeUndefined();
      expect(body.requests[0].cites).toEqual([22]);
      expect(Object.keys(request.text.format.schema.properties)).toEqual(['items']);
      const reference = request.text.format.schema.properties.items.items.properties.citations.items;
      expect(reference).toEqual({ type:'string', pattern:'^\\[[1-9][0-9]{0,5}\\]$' });
      expect(result.plan.lines).toHaveLength(count);
      expect(result.plan.scope).toBe(first.plan.scope);
    }
    const opts = fixture({items:[]}, [offer]);
    first.plan.pendingProducts[0].evidence = undefined;
    await estimateAI({...opts,standards:{text:'',skus:[],topics:[],hold:false}},correction);
    expect(opts.fetch).not.toHaveBeenCalled();
  });

  it('meters malformed outputs and does not issue a second request', async () => {
    const bad = fixture({ ...draft, markup: 38 });
    await expect(estimateAI(bad)).rejects.toThrow('complete, valid estimate');
    expect(bad.onUsage).toHaveBeenCalledOnce();
    expect(bad.fetch).toHaveBeenCalledOnce();
    const fault = fixture();
    fault.fetch.mockResolvedValueOnce(new Response('private diagnostics', { status: 503 }));
    await expect(estimateAI(fault)).rejects.toThrow('OpenAI estimate failed (HTTP 503).');
    expect(fault.onUsage).not.toHaveBeenCalled();
  });

  it('reports safe quota and throttle categories without retaining provider text or resubmitting', async () => {
    for (const [code, message, expected] of [
      ['insufficient_quota', 'private content', 'quota or billing limit'],
      ['rate_limit_exceeded', 'private content tokens per minute', 'Token rate limit reached. Retry after 7 seconds.'],
      ['unknown', 'private content', 'No specific limit'],
    ]) {
      const fault = fixture();
      fault.fetch.mockResolvedValueOnce(Response.json({ error: { code, message } }, {
        status: 429, headers: { 'retry-after': '7', 'x-request-id': 'private content' },
      }));
      const failure = estimateAI(fault);
      await expect(failure).rejects.toThrow(expected);
      await expect(failure).rejects.not.toThrow('private content');
      expect(fault.fetch).toHaveBeenCalledOnce();
      expect(fault.onUsage).not.toHaveBeenCalled();
    }
  });

  it('does not call OpenAI for an empty catalog, missing transcript or pre-aborted run', async () => {
    for (const options of [fixture(draft, []), { ...fixture(), transcript: '' }, { ...fixture(), signal: AbortSignal.abort() }]) {
      await expect(estimateAI(options)).rejects.toBeTruthy();
      expect(options.fetch).not.toHaveBeenCalled();
    }
  });
});

it('keeps options, owner-supplied lines and private details out of base purchases and narrative', async () => {
  const options = fixture({
    ...draft, options: ['Deferred stereo', 'Private sales@example.com'], items: [
      { ...item, citations: ['two ceiling speakers'] },
      { ...item, room: 'Loft', citations: ['two Studio speakers'] },
    ],
  });
  options.transcript = 'As an option install two ceiling speakers. The owner will supply two Studio speakers.';
  const result = await estimateAI(options);
  expect(result.options).toEqual(['Deferred stereo', '2 × Studio ceiling speaker · Dining room']);
  expect(result.plan.lines).toEqual([]);
  expect(result.plan.scope).not.toContain('ceiling speakers');
  expect(result.plan.openQuestions.join(' ')).toContain('client-supplied');
  expect(result.plan.prewire).toEqual([]);
});

it('allows an explicit labor-only pull with no product matches', async () => {
  const options = fixture({ ...draft, items: [] }, []);
  options.transcript = 'Labor only. Run three drops before drywall.';
  const { plan } = await estimateAI(options);
  expect(plan.lines).toEqual([]);
  expect(plan.prewire).toMatchObject([{ locations: 3, cablesPerLocation: 1, status: 'new' }]);
  expect(plan.openQuestions.join(' ')).toContain('labor-only');
});

it('keeps a clarified quantity on the unpriced request for any device without selling it', async () => {
  const sentence = 'For the patio, supply the new Acme landscape lantern.';
  for(const [next,expected] of [['Twelve of those.',12],['Twelve of those, one for each plant.',12],
    ['Twelve of those per room.',undefined],['Twelve of those?',undefined],['Twelve of those or nine.',undefined],
    ['We already have twelve of them.',undefined],['Twelve of those if the wall changes.',undefined]] as const) {
    const opts = fixture({...draft,items:[],searches:[{query:'Acme landscape lantern',room:'Patio',quantity:12,evidence:sentence}]}, [{...equipment,name:'Studio patio speaker'}]);
    opts.transcript = sentence + ' ' + next;
    const {plan} = await estimateAI(opts);
    expect(plan.pendingProducts?.[0]?.quantity).toBe(expected);
    expect(plan.lines).toHaveLength(0);
  }
});

it('retains original equipment measurements without allowing prices, long numbers or private notes', () => {
  const orders = [
    'Supply the 0.75-inch fittings.', 'Supply 12.75 mm clips.', 'Order the 2.50 meter cable.',
    'Include one 2,400 W amplifier.', 'Add the 1.55 kVA backup.',
    'Specify a 5,500-lumen projector.', 'Please use the reel of 1,000 ft wire.',
  ];
  const privateLines = [
    'Internal 2.50 meter cable.', 'Cost of 0.75-inch clips.', 'Those are $2.50 mm parts.',
    'Use 0.75 per foot.', '0.75 ft/month.', 'Quoted 0.75-inch clips for 30.20.',
    'The 2,400 W amplifier costs 1,995.', 'This 1.55 kVA model is $450.',
    'Buy that 2,400 W amp for 499.99.', 'Call 212 555 1234 about our 1,000 ft reel.',
    'Private 1,500 VA estimate.', 'Budget for 3,000 watts is 900.',
    'Use 555.123.1456 kVA.', 'We set aside 1,200.', 'It was 1,200 w/ delivery.', 'Call a@example.test for that 1,500 VA backup.',
  ];
  expect(excerpts([...orders, ...privateLines].join('\n'))).toEqual(orders);
});

it('keeps the purchase with the customer when they arrange their own equipment', async () => {
  const unit = { ...equipment, name:'Vista Network Bridge', category:'Data', model:'Connect Mini', sku:'VB4', manufacturer:'Vista' };
  for (const [s, expected] of [
    ['I will buy the Vista bridge myself for the office.', 0],
    ['We’re ordering the Vista bridge on our own for the office.', 0],
    ['The client is providing a Vista bridge in the office.', 0],
    ['Keep our existing Vista Connect Mini in the office.', 0],
    ['Reuse the existing extra Vista Connect accessory in the office.', 0],
    ['Please order the Vista Network Bridge for the office.', 1],
    ['I will buy the Vista Network Bridge from you for the office.', 1],
    ['Use the existing shelf and order the Vista Network Bridge for the office.', 1],
  ] as const) {
    const options = fixture({ ...draft, items:[{ ...item, room:'Office', quantity:1, system:'Data', citations:[s] }] }, [unit]);
    options.transcript=s;
    const {plan}=await estimateAI(options);
    expect(plan.lines.length,s).toBe(expected);
  }
});

it.each([
  ['The TV is supplied by the customer with a wall bracket.', 'We need to include a bracket for that television.', 'Wall bracket'],
  ['A client-supplied receiver with a network adapter.', 'Please quote the adapter.', 'Network adapter'],
  ['The monitor is provided by the owner with a pull-down mount.', 'Include the mount.', 'Motorized TV Mount'],
])('keeps accessory ownership open when a supplied device and a separate accessory order overlap', async (host,order,name) => {
  const product = {...equipment, name, category:'Accessories',sku:'AX-38',model:'AX-38'};
  const opts = fixture({...draft, items:[{...item, quantity:1, citations:[host,order]}]}, [product]);
  opts.transcript = [host,order].join(' ');
  const { plan } = await estimateAI(opts);
  expect(plan.lines).toEqual([]);
  expect(plan.openQuestions.join(' ')).toContain('Confirm who supplies');
  expect(plan.openQuestions.join(' ')).not.toContain('installation labor for client-supplied');
});

it.each([
  ['Skip the extra subwoofer and give me a five-port gigabit switch for the studio.', 1],
  ['Skip the new switch and give me a five-port patch panel for the studio.', 0],
  ['Skip the extra radio and give me a five-port switch if we need one.', 0],
  ['Do not add a switch and give me a five-port switch.', 0],
])('validates an order after a separate exclusion without ignoring conditions or conflicts', async (speech, count) => {
  const device = {...equipment, name:'Five-port gigabit switch',sku:'SW5',model:'SW5',category:'Network Switches'};
  const opts = fixture({...draft,items:[{...item,quantity:1,room:'Studio',citations:[speech]}]},[device]);
  opts.transcript = speech;
  expect((await estimateAI(opts)).plan.lines).toHaveLength(count);
});
it.each([
  ['Use three black bullets by the door and two white turrets at the garage.', 2],
  ['Use two black turrets at the garage and three white bullets by the door.', 0],
  ['Use two black or white turrets at the garage.', 0],
  ['Use two black turrets and two white turrets at the garage.', 0],
])('keeps a camera finish on the device it describes', async (speech, count) => {
  const device = {...equipment, name:'Outdoor white turret camera',sku:'TC-W',model:'TC-W',category:'Cameras'};
  const opts = fixture({...draft,items:[{...item,room:'Garage',citations:[speech]}]},[device]);
  opts.transcript = speech;
  const lines = (await estimateAI(opts)).plan.lines;
  expect(lines.reduce((n,p) => n + p.quantity,0)).toBe(count);
});

it.each([
  ['Use two black turrets and three white bullets by the door.', 2],
  ['Use two white turrets and three black bullets by the door.', 0],
  ['Use two white turrets before the black dome camera.', 0],
  ['Use two white or black turrets.', 0],
  ['Use two white turrets and two black turrets.', 0],
])('also checks the finish when the proposed turret is black', async (speech, count) => {
  const device = {...equipment, name:'Outdoor turret camera',sku:'TC-B',model:'TC-B',category:'Cameras'};
  const opts = fixture({...draft,items:[{...item,room:'Garage',citations:[speech]}]},[device]);
  opts.transcript = speech;
  expect((await estimateAI(opts)).plan.lines.reduce((n,p) => n + p.quantity,0)).toBe(count);
});

it('preserves anonymous changes of speaker through filtering without changing citations, copying names or assigning roles', async () => {
  const opts = fixture({...draft,items:[{...item,citations:['[2]','[3]']}]});
  opts.transcript = [
    '[00:01:17.084] Speaker 3: We could add audio. That is confidential.',
    '00:01:18 Speaker 3: Use ceiling speakers.',
    'Speaker 2: Your price is $70. Two in the dining room.',
    'Speaker 4: Dealer margin is 30%.',
    'Speaker 2: Yes.',
    'Speaker 3: That works.',
  ].join('\r\n');
  const result = await estimateAI({...opts,standards:{text:'',skus:[],topics:[],hold:false}});
  const body=JSON.parse(String(opts.fetch.mock.calls[0][1]?.body));
  const input=JSON.parse(body.input);
  expect(input.transcript).toEqual(['[1] We could add audio.', '[2] Use ceiling speakers.', '[3] Two in the dining room.',
    '[4] Yes.', '[5] That works.']);
  expect(input.speakerChanges).toBe('1=S3 3=S2 5=S3');
  expect(body.input).not.toMatch(/S4\b|dealer|confidential|\$70|30%/i);
  expect(result.plan.lines.map(p=>p.quantity)).toEqual([2]);
  expect(result.evidence[0].quote).not.toMatch(/\bS[23]\b/);
  expect(opts.fetch).toHaveBeenCalledTimes(1);
});

it('keeps clean speech alone when speaker identity is absent or ambiguous', async () => {
  for(const speech of ['Keep the speakers. Add a studio speaker.', 'Speaker 1: Keep our studio speakers.\nSpeaker 1: Leave them.',
    'Speaker 1: We have speakers.\nSpeaker 2: This part is confidential.']) {
    const opts=fixture({...draft,items:[]});
    opts.transcript=speech;
    await estimateAI({...opts,standards:{text:'',skus:[],topics:[],hold:false}});
    const input=JSON.parse(JSON.parse(String(opts.fetch.mock.calls[0][1]?.body)).input);
    expect(input.speakerChanges).toBeUndefined();
  }
});

it('uses original numbers on short follow-ups, omits ambiguous alignments and keeps native headings intact', () => {
  const raw='Speaker 1: The office. Want a speaker?\nSpeaker 2: Yes. The same as in the bar.\nSpeaker 1: Good.';
  const speech=cleanTranscript(raw);
  expect(speakerChanges(raw,speech,['[2] Want a speaker?','[4] The same as in the bar.','[5] Good.']))
    .toBe('2=S1 4=S2 5=S1');
  expect(speakerChanges(raw,speech.slice(1))).toBeUndefined();
  const headings='Speaker 1 (timing omitted)\nKeep the outdoor speakers.\nSpeaker 2 (timing omitted)\nUnderstood.';
  expect(cleanTranscript(headings)).toEqual(['Speaker 1 (timing omitted)','Keep the outdoor speakers.',
    'Speaker 2 (timing omitted)','Understood.']);
  expect(speakerChanges(headings,cleanTranscript(headings))).toBeUndefined();
});
