// Hints route obvious attachments. Never infer a manufacturer, color or quote
// number just from "Rumble": the same name can describe different systems.
export const projectLibraries = ['Vendor Quote', 'Rack Design', 'Report Source'] as const;
export type ProjectLibrary = typeof projectLibraries[number];
export function isProjectLibrary(value: string): value is ProjectLibrary {
  return projectLibraries.some(c => c === value);
}

export function documentHint(fileName: string): 'Manual' | ProjectLibrary | 'Floor Plan' | undefined {
  const text = fileName.normalize('NFKC').toLowerCase().replace(/[^a-z0-9]+/g, ' ');
  if (/\b(?:daily (?:project |job |field |site )?reports?|(?:job|field|site|visit|project) reports?|report transcript)\b/.test(text)) return 'Report Source';
  if (/\b(?:(?:vendor|dealer|supplier|distributor) (?:price|pricing|quote|estimate)|(?:k ?array |tv ?)2 1 r(?:um?ble|ombo|umbo) (?:sub|kz\d+\w*)|(?:sub|system) quote)\b/.test(text)) return 'Vendor Quote';
  if (/\b(?:manuals?|(?:installation|user|quick start|owner s?|owners|installer|setup) guide|data ?sheet|spec(?:ification)? sheet)\b/.test(text)) return 'Manual';
  if (/\brack (?:specs?|specification|design|layout|elevation)s?\b/.test(text)) return 'Rack Design';
  if (/\bfloor ?plans?\b/.test(text)) return 'Floor Plan';
}

const suffix = /\.[a-z0-9]{2,5}$/i;
export function suggestDocumentName(fileName: string, category: string): string {
  const ext = fileName.match(suffix)?.[0] || '';
  let name = fileName.slice(0, fileName.length - ext.length).replace(/_+/g,' ')
    .replace(/\s+/g, ' ').replace(/\bK ?ARRAY\b/gi,'K-array')
    .replace(/\b(?:RUBLE|ROMBO|RUMBLE) SUB\b/gi,'Rumble subwoofer')
    .replace(/\bRUMBLE\b/g,'Rumble').replace(/\bFLOORPLANS?\b/gi,'Floor plans')
    .replace(/\bRack Spec\b/gi, 'Rack design').trim();
  if (category === 'Vendor Quote') {
    name = name.replace(/\b(TV)\s*(2\.1)\b/i,'TV $2').replace(/\s+(\d{4,8})$/, ' · Quote $1');
    if (!/\bquote\b/i.test(name)) name += ' · Vendor quote';
  } else if (category === 'Rack Design' && !/\brack\b/i.test(name)) name += ' · Rack design';
  else if (category === 'Floor Plan' && !/\bfloor plans?\b/i.test(name)) name += ' · Floor plan';
  return name + ext;
}

export function documentDisplayName(original: string, category: string, requested?: string) {
  const ext = original.match(suffix)?.[0];
  if (!ext) return null;
  let name = (requested ?? suggestDocumentName(original,category)).normalize('NFKC').trim();
  if (!name || /[\p{Cc}\p{Cf}\\/<>:"|?*]/u.test(name) || /^\.|\.\./.test(name)) return null;
  if (!name.toLowerCase().endsWith(ext.toLowerCase())) {
    if (/\.[a-z]{2,5}$/i.test(name)) return null;
    name += ext;
  }
  const stem = name.slice(0,-ext.length).trim();
  if (!stem || name.length > 240 || !/[\p{L}]/u.test(stem)) return null;
  if (/^(?:scan(?:ned)?|img|image|untitled|download|file|attachment|pdf|doc)(?:[ _().-]*\d+)*$/i.test(stem)) return null;
  if (category === 'Vendor Quote' && (!/\bquote\b/i.test(stem) || !/[a-z]{2}/i.test(stem.replace(/\b(?:vendor|dealer|quote|rev|revision)\b/gi,'')))) return null;
  return name;
}
