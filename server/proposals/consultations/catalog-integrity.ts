type Stock = { manufacturer:string; name:string; model:string; sku:string };

// Keep ambiguous stock visible to the reader so a nearby part is not
// silently substituted. Block billing only when the same unit is explicit
// in the cable label and one stock code segment. Bare numbers can be a
// series, rating, or connector count. Mixed units can be rounded.
export function conflictingCableLength(p: Pick<Stock, 'name' | 'sku'>) {
  const label = /\b(?:cable|cord|lead) \((\d+(?:,\d{3})*(?:\.\d+)?)\s*(ft|m)\)$/i.exec(p.name.trim());
  if (!label) return false;
  const code = [...p.sku.trim().matchAll(/-(\d+(?:\.\d+)?)(ft|m)(?=-|$)/gi)];
  return code.length === 1 && code[0][2].toLowerCase() === label[2].toLowerCase() &&
    Number(code[0][1]) !== Number(label[1].replaceAll(',', ''));
}

// Published dimensions and quantities, independent of the local price
// list. A contradiction requires review. Never overwrite the dealer's
// price, guess a different stock number or silently change the quantity.
const published = new Map([
  // https://www.snapav.com/shop/en/snapav/es-core-36-awic
  ['episode:ES-CORE-36-AWIC', {inches:6}],
  // https://www.snapav.com/shop/en/snapav/architectural-speakers/es-core-38-awic
  ['episode:ES-CORE-38-AWIC', {inches:8}],
  // https://docs.control4.com/docs/product/vibrant-universal-extrusion/data-sheet/english/latest/
  ['control4:C4-LEEL5-U-3F', {pack:5}],
]);

export function catalogConflict(p: Stock) {
  if (conflictingCableLength(p)) return 'Verify the conflicting lengths in its catalog name and stock code.';
  const spec = published.get(p.manufacturer.trim().toLowerCase()+':'+p.sku.trim().toUpperCase());
  if (!spec) return;
  const label = p.name+' '+p.model;
  if (spec.inches && [...label.matchAll(/\b(\d+(?:\.\d+)?)[ -]?(?:["″]|inch(?:es)?\b)/gi)].some(m=>Number(m[1])!==spec.inches))
    return 'Check the speaker size. The manufacturer identifies this stock number as '+spec.inches+' inches.';
  if (spec.pack && [...label.matchAll(/\b(\d+)[ -]pack\b/gi)].some(m=>Number(m[1])!==spec.pack))
    return 'Confirm the sale unit. The manufacturer lists '+spec.pack+' per pack for this stock number.';
}
