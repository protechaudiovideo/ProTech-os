// Keep the job line, catalog item and measured instance distinct. Nothing here
// creates a product, changes a project quantity or treats a cutout as usable space.
import type { MediaBoxPart, MediaBoxPort, MediaBoxSpec, MediaBoxSignal } from './media-box';
import type { MediaCatalogRow } from './media-box-api';

const snap = 'https://www.snapav.com/shop/en/snapav/';
const onq = 'https://www.legrand.us/audio-visual/structured-wiring-enclosures/metal-enclosures/';
const strong = snap + 'mounts-versabox/sm-rbx-pro-20-blk';
const sa1 = 'https://docs.control4.com/docs/product/triad-sa1/installation-guide/english/latest/triad-sa1-installation-guide-rev-b.pdf';
const enclosures = [
  ['SM-RBX-PRO-20-BLK', 'Strong VersaBox Pro · 20″', 14.25, 20, 3.9, strong],
  ['SM-RBX-PRO-14-BLK', 'Strong VersaBox Pro · 14″', 14.25, 13.3, 3.9, snap + 'mounts-versabox/sm-rbx-pro-14-blk'],
  ['SPT513609', 'VEVOR · 20″ with cover', 15.08, 20.91, 3.74, 'https://www.vevor.com/electrical-enclosure-c_10749/structured-media-enclosure-20-in-recessed-in-wall-tv-media-box-with-cover-p_010813264531'],
  ['ENP1705NAV1', 'Legrand On-Q · 17″ with plate', 14.37, 17.02, 3.88, 'https://www.legrand.us/audio-visual/racks-and-enclosures/in-wall-storage/17-inch-dual-purpose-in-wall-enclosure-with-5-inch-mounting-plate/p/enp1705nav1'],
  ['EN1200', 'Legrand On-Q · 12″', 14.25, 12.13, 3.6, onq + '12-inch-enclosure-with-screw-on-cover/p/en1200'],
  ['EN2800', 'Legrand On-Q · 28″', 14.25, 28, 3.6, onq + '28-inch-enclosure-with-screw-on-cover/p/en2800'],
] as const;
function port(signal: MediaBoxSignal, label: string, direction: 'in' | 'out' | 'both', required = false): MediaBoxPort {
  return { id: label.toLowerCase().replace(/[^a-z0-9]+/g, '-'), label, signal, direction, required };
}
const power = port('power', 'Power', 'in', true);
const hdmi = port('hdmi', 'HDMI', 'both');
const network = port('network', 'LAN', 'both');
const amplifier = [power, port('speaker','Left','out'), port('speaker','Right','out')];
const balun = [hdmi,port('other','Category cable','both'),port('power','Power','in')];
const templates: MediaBoxPart[] = [
  { id:'frame', name:'Samsung Frame · One Connect', kind:'device', manufacturer:'Samsung',
    notes:'Check the One Connect model on this TV. Measure the box, cable exit and plug.', ports:[power,hdmi,network,port('other','One Connect','out',true)] },
  { id:'amp', name:'Mini amplifier', kind:'device', ports:amplifier },
  { id:'balun', name:'HDMI balun', kind:'adapter', ports:balun },
  { id:'outlet', name:'Decora GFI outlet', kind:'outlet', outlets:2, ports:[port('power','Outlet 1','out'),port('power','Outlet 2','out')] },
  { id:'entry-hdmi', name:'HDMI cable entry', kind:'entry', ports:[hdmi] },
  { id:'entry-cat', name:'Category cable entry', kind:'entry', ports:[port('other','Category cable','both')] },
  { id:'brick', name:'Power supply', kind:'adapter', ports:[power,port('power','DC','out',true)] },
  { id:'plate', name:'Mounting plate', kind:'bracket' },
  { id:'fastener', name:'Fastener', kind:'hardware' },
];
const binary = [
  ['B-360-1CAT-30', 2.76, 3.54, 0.6],
  ['B-540-EXT-70-SLIM', 4.28, 2.53, 0.61],
  ['B-660-EXT-444-40', 5.59, 3.35, 0.61],
] as const;

function inches(n: unknown) {
  return typeof n === 'number' && n > 0 && n <= 1000 ? n : undefined;
}
function dimension(fields: Record<string,unknown>, axis: string) {
  const key = Object.keys(fields).find(k => new RegExp('^(product )?' + axis + '( us)?$', 'i').test(k));
  const result = key ? String(fields[key]).trim().match(/^(\d+(?:\.\d+)?)\s*(in(?:ches)?\.?|"|″|mm|cm)$/i) : null;
  if (!result) return;
  return inches(+(Number(result[1]) / ({ mm:25.4, cm:2.54 }[result[2].toLowerCase()] ?? 1)).toFixed(4));
}
function record(value: unknown): Record<string,unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string,unknown> : {};
}

function base(row: MediaCatalogRow): MediaBoxSpec {
  const evidence = record(row.manufacturerSpecs);
  const fields = evidence.status === 'ready' ? record(evidence.fields) : {};
  const src = [evidence.dataSheetUrl, evidence.url, row.productUrl].find(s => typeof s === 'string' && /^https?:\/\//i.test(s));
  return {
    id: row.projectItemId || row.id, name: row.name.trim().slice(0,200),
    manufacturer: row.brand?.slice(0,500) || undefined,
    catalogId: row.projectItemId === row.id ? undefined : row.id, projectItemId: row.projectItemId,
    location: row.location?.slice(0,500) || undefined,
    model: (row.partNumber || row.model || '').slice(0,500) || undefined,
    source: typeof src === 'string' && src.length <= 2048 ? src : undefined,
    width: inches(row.width) ?? dimension(fields,'width'),
    height: inches(row.height) ?? dimension(fields,'height'),
    depth: inches(row.depth) ?? dimension(fields,'depth'),
  };
}

// AV components mount on their base. Map chassis depth to the vertical axis
// of the back panel, leaving chassis height as projection toward the lid.
function partFor(row: MediaCatalogRow, common: MediaBoxSpec, model: string): MediaBoxPart {
  const rack = record(record(row.manufacturerSpecs).rack);
  const stats = { watts: row.watts ?? undefined, btu: row.btu ?? undefined, weightLb: row.weightLb ?? inches(rack.weightLb),
    outlets: row.outlets ?? inches(rack.outletCount), quantity: row.quantity && row.quantity > 0 ? row.quantity : undefined };
  const matched = binary.find(([code]) => code === model);
  if (matched) {
    const [code,width,height,depth] = matched;
    return { ...common, ...stats, kind:'adapter', width,height,depth, ports:structuredClone(balun),
      source:snap + code.toLowerCase(), notes:'One extender, mounted flat. Allow for brackets and confirm the TX or RX end.' };
  }
  if (model === 'TS-SA1-200') return { ...common,...stats,model, kind:'device',width:8.5,height:10.25,depth:3,source:sa1,
    notes:'Base against the back panel. Check mounting and ventilation before installation.',
    ports:structuredClone([...amplifier,network,port('hdmi','HDMI ARC','both'),port('usb','USB','both'),
      port('audio','Analog input','in'),port('audio','Digital input','in'),port('audio','Stereo out','out'),
      port('audio','Sub out','out'),port('control','IR 1','out'),port('control','IR 2','out')]) };
  return { ...common,...stats,kind:'device',height:common.depth,depth:common.height,
    notes:common.depth || common.height ? 'Base against the back panel. Confirm installed orientation.' : undefined };
}

export function mediaBoxCatalog(rows: MediaCatalogRow[]) {
  const boxes: MediaBoxSpec[] = [];
  const parts: MediaBoxPart[] = [];
  const present = new Set<string>();
  for (const row of rows) {
    if (!row.name.trim()) continue;
    const common = base(row);
    const codes = [row.partNumber, row.model].map(s => s?.trim().toUpperCase()).filter(Boolean);
    const tokens = row.name.toUpperCase().split(/[^A-Z0-9-]+/);
    const known = [...enclosures.map(e => e[0]), ...binary.map(e => e[0]), 'TS-SA1-200'];
    const matches = known.filter(key => codes.includes(key));
    // A supplier stock code may differ from the manufacturer's model. Never
    // silently pick one of two contradictory known identities.
    const hinted = !codes.length ? known.filter(key => tokens.includes(key)
      || row.productUrl?.toUpperCase().split(/[/?#]/).includes(key)) : [];
    const model = matches.length === 1 ? matches[0]! : hinted.length === 1 ? hinted[0]! : '';
    if (matches.length > 1 || hinted.length > 1) {
      const ambiguous = { ...common, width: undefined, height: undefined, depth: undefined,
        notes: 'Conflicting model numbers. Verify the exact product and dimensions.' };
      if (enclosures.some(([key]) => [...matches, ...hinted].includes(key))) boxes.push(ambiguous);
      else parts.push({ ...ambiguous, kind: 'device' });
      continue;
    }
    if (model) common.model = model;
    const spec = enclosures.find(([key]) => key === model);
    if (spec) {
      const [key,name,width,height,depth,source] = spec;
      if (common.catalogId && !row.projectItemId) present.add(key);
      boxes.push({ ...common,model:key,name,width,height,depth,source });
    } else if (/\b(versabox|structured media enclosure|media box|in[- ]wall enclosure|recessed (?:av |media )?(?:box|enclosure)|on[- ]?q .*enclosure)\b/i.test([row.brand,row.name,row.category].join(' '))) {
      boxes.push(common);
    } else {
      parts.push(partFor(row,common,model));
    }
  }
  for (const [model,name,width,height,depth,source] of enclosures) if (!present.has(model)) {
    boxes.push({ id:'template-' + model, model, name:name + ' · template', width,height,depth,source });
  }
  const rank = (b: MediaBoxSpec) => {
    const order = enclosures.findIndex(([key]) => key === b.model);
    return (b.projectItemId ? 0 : 100) + (order < 0 ? 50 : order);
  };
  boxes.sort((a,b) => rank(a)-rank(b));
  return { boxes, parts:[...parts, ...structuredClone(templates)] };
}
