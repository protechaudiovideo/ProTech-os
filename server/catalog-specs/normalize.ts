import { reviewPorts } from './ports';
import type { ManufacturerSpecs } from '@shared/catalog-specs';
import type { PowerInfo } from '@shared/power-data/types';

export type Page = {
  fields: Record<string,string>;
  url: string;
  dataSheetUrl?: string;
  portReview?: ManufacturerSpecs['portReview'];
  // A linked document can supplement the port groups even when the page
  // already supplied power. Keep the wattage citation attached to its source.
  sheetFields?: string[];
};
type Candidate = { basis: 'rated' | 'standby' | 'typical' | 'base' | 'maximum'; watts: number; rank: number };

// Only explicit input/consumption labels describe the equipment load. In
// particular, the largest number in an amplifier or PDU table is often output.
function candidate(label: string, value: string): Candidate | undefined {
  const name = label.toLowerCase().replace(/\./g, '').replace(/\s+/g, ' ').trim();
  if (!/^(?:(?:typical|max(?:imum)?|rated|normal|idle|standby|operating|ac|total|average|active|input) )*(?:power (?:usage|draw|consumption|input)|(?:ac )?input power|consumption|wattage consumption)\b/.test(name)) return;
  const suffix = name.replace(/ in w(?:atts)?$/, '').replace(/^.*(?:consumption|usage|draw|input power|power input)/, '').replace(/[():,./-]/g,' ').trim();
  if (suffix && !/^(?:(?:w|watts|max(?:imum)?|typical|average|standby|idle|operating|rated|total|normal|without|excluding|with|including|poe|hdd|drives?)\s*)+$/.test(suffix)) return;
  const text = value.replace(/\s+/g,' ').trim();
  if (/adapter|supply|per port|speaker|amplifier output|per channel|budget|[×*]|(?:\d|\b)x\s*\d/i.test(text)) return;
  const n = String.raw`(\d{1,5}(?:\.\d+)?)\s*(?:w|watts?)\b`;
  const testLoad = text.match(/^\d+(?:\.\d+)?\s*W \(idle\)\s*(\d+(?:\.\d+)?)\s*W \(all channels driven at 1\/8 output power, 8 (?:Ohms|Ω)\)$/i);
  if (testLoad && Number(testLoad[1]) > 0 && Number(testLoad[1]) <= 100000)
    return { watts: Number(testLoad[1]), basis:'typical', rank:4 };
  const simple = text.match(new RegExp('^(?:up to|maximum|max|typical|rated|approx[.]?|[~≈≤<])?[: ]*' + n + '(?:[ (]+(?:maximum|max|typical|rated|idle|standby|excluding PoE|without PoE|with PoE)\\)?)?$', 'i'));
  const device = text.match(new RegExp('^Max(?:imum)?:? *' + n + ' +Device: *' + n + '(?: +BTU/h.*)?$', 'i'));
  const combined = text.match(new RegExp('^' + n + ' *\\(excluding PoE output\\) *' + n + ' *\\(including PoE output\\)$', 'i'));
  const bare = /(?:\(w\)| in w(?:atts)?)$/.test(name) && /^\d+(\.\d+)?$/.test(text) ? text : null;
  const watts = Number(combined?.[2] ?? device?.[1] ?? simple?.[1] ?? bare);
  if (!(watts > 0 && watts <= 100000)) return;
  const condition = name + ' ' + text;
  if (/\b(?:idle|standby)\b/i.test(condition)) return { watts, basis:'standby', rank:1 };
  const max = !!combined || /\b(max(?:imum)?|up to)\b|[≤<]/i.test(condition);
  if (!combined && /without|excluding/i.test(condition)) return { watts, basis:'base', rank:max ? 3 : 2 };
  if (/\b(?:average|typical|normal|approx)\b|[≈~]/i.test(condition)) return { watts, basis:'typical', rank:4 };
  return max ? { watts, basis:'maximum', rank:6 } : { watts, basis:'rated', rank:5 };
}

function load(page: Page): PowerInfo | undefined {
  const values = Object.entries(page.fields).flatMap(([name,text])=>{
    const entry = candidate(name,text);
    return entry ? [{ ...entry, name, text }] : [];
  }).sort((a,b)=>b.rank-a.rank);
  const best = values[0];
  if (!best || values.some(v=>v.rank===best.rank && v.watts!==best.watts)) return;
  return { watts: best.watts, basis: best.basis, needsReview: best.basis==='standby', derived:true,
    url: page.sheetFields && !page.sheetFields.includes(best.name) ? page.url : page.dataSheetUrl ?? page.url,
    note: (best.name + ' · ' + best.text).slice(0,240) };
}

// Keep all extracted fields for reference. Map only single-value physical
// specifications with unambiguous labels/units to planning defaults.
function dimensions(fields: Page['fields']) {
  const result: NonNullable<ManufacturerSpecs['rack']> = {};
  const seen = new Set<keyof typeof result>();
  function put(k: keyof typeof result, n: number, max: number) {
    if (!(n>0 && n<=max)) return;
    const rounded = Math.round(n*100)/100;
    if (seen.has(k) && result[k] !== rounded) delete result[k];
    else if (!seen.has(k)) result[k] = rounded;
    seen.add(k);
  }
  for (const [label, text] of Object.entries(fields)) {
    const key = label.toLowerCase().trim();
    const budget = /^(\d+)W \(\d+ ports?\s*@\s*\d+W\)$/i.exec(text);
    if (key==='poe budget' && budget) put('poeBudgetW',Number(budget[1]),100000);
    const weight = /^\d+(?:\.\d+)?\s*kg\s*\((\d+(?:\.\d+)?)\s*lbs?\)$/i.exec(text);
    if (key==='weight (chassis only)' && weight) put('weightLb',Number(weight[1]),5000);
    const parts = /^(\d+(?:\.\d+)?)\s*([a-z."″]*)$/i.exec(text.trim());
    if (!parts) continue;
    const value = Number(parts[1]), unit = parts[2].toLowerCase().replace(/\.$/, '');
    if (/^(?:chassis |product |unit )?depth$/.test(key)) {
      if (['in','inches','inch','"','″'].includes(unit)) put('depthIn',value,100);
      else if (unit==='mm') put('depthIn',value/25.4,100);
    }
    if (/^(?:net |product |unit )?weight$/.test(key)) {
      if (/^lbs?$/.test(unit)) put('weightLb',value,5000);
      else if (unit==='kg') put('weightLb',value*2.20462262,5000);
    }
    if (/^(?:total )?poe(?:\+{1,2})? (?:power )?budget$/.test(key) && unit==='w') put('poeBudgetW',value,100000);
    if (!Number.isInteger(value)) continue;
    if (/^(?:rack units|rack height|rack space|rack spacing|rack size|form factor)$/.test(key) && (/^r?u$/.test(unit) || (key==='rack units' && !unit))) put('rackUnits',value,60);
    if (!unit && /^(?:number of )?(?:ac outlets|outlets)$/.test(key)) put('outletCount',value,1000);
    if (!unit && /^(?:number of )?(?:ethernet|rj45|network) ports$/.test(key)) put('networkPorts',value,1000);
  }
  return result;
}

export function readPage(page: Page): ManufacturerSpecs {
  const power = load(page);
  const { sheetFields, ...evidence } = page;
  const portReview = page.portReview ?? reviewPorts(page.fields, undefined, !!page.dataSheetUrl);
  return { ...evidence, ...(portReview ? {portReview} : {}), status:!power || power.needsReview ? 'review' : 'ready', checkedAt:new Date().toISOString(), rack:dimensions(page.fields),
    ...(power ? { power } : {}),
    ...(!power || power.needsReview ? {reason:'No confirmed operating wattage. Check the specifications before planning the load.'} : {}) };
}
