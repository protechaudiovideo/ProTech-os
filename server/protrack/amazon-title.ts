import { withItemQuantity } from '@shared/protrack-titles';
// Only for individual Amazon listing lines at intake. Never rewrite a person's
// edit or parse a combined shipment name as if it were a single product.
function productName(title: string, quantity: number): string {
  const lead = title.split(/,\s*|\s+\|\s+|:\s+/)[0];
  // Keep size and pack information when the next phrase is listing copy.
  const bin = /^(.{2,45}?\bstorage bins?)\b.*?(\d+(?:\.\d+)?)"L\s*x\s*(\d+(?:\.\d+)?)"W\s*x\s*(\d+(?:\.\d+)?)"H\s+(\d+)[ -]pack\b/i.exec(lead);
  if (bin) return bin[1] + ' (' + bin.slice(2,5).join(' × ') + ' in, ' + bin[5] + '-pack)';
  const steamer = /^(.{2,26}) steamer for clothes,.*?handheld.*?\b(\d+)\s*ml\b/i.exec(title);
  if (steamer) return steamer[1] + ' Handheld Clothes Steamer (' + steamer[2] + ' mL)';
  const pack = lead.match(/^(\d{1,3})[ -]pack\b/i)?.[1];
  // Keep units per pack distinct from the number of packs ordered.
  const packed = (name: string) => pack && quantity > 1 ? name + ' (' + pack + '-pack)' : withItemQuantity(name, Number(pack));
  const ink = lead.match(/\bHP\s*(\d{2,4}(?:XL)?)\b/i);
  if (ink && /\bink cartridges?\b/i.test(lead) &&
      !/\b(?:refill|kit|holder|organizer|cyan|magenta|yellow|gray|photo black)\b/i.test(lead)) {
    const models = [...lead.matchAll(/\b(?:HP\s*)?(\d{2,4})(XL)?\b/gi)];
    const family = ink[1].replace(/xl$/i, '');
    if (models.every(m => m[1] === family)) {
      const model = family + (models.some(m => m[2]) ? 'XL' : '');
      const colors = [/\bblack\b/i.test(lead) && 'Black', /\b(?:tri[- ]?)?colou?r\b/i.test(lead) && 'Color'].filter(Boolean);
      return packed('HP ' + model + ' Ink' + (colors.length ? ' (' + colors.join(' & ') + ')' : ''));
    }
  }

  if (pack && /\bcombination (?:pad)?locks?$/i.test(lead) && !/\b(?:bike|cable|door|luggage)\b/i.test(lead)) {
    return Number(pack) > 1 ? packed('Combination Locks') : 'Combination Lock';
  }
  const cord = lead.match(/\bextension cord\s+(\d+(?:\.\d+)?)\s*(?:ft|foot|feet)\b/i);
  if (cord && /\b(?:outdoor|waterproof)\b/i.test(lead) && !/\b(?:reel|cover|holder|splitter)\b/i.test(lead)) {
    return packed(cord[1] + ' ft Extension Cord');
  }

  // Strip advertising and compatibility lists only after a useful product
  // phrase. Keep short titles, model numbers and unfamiliar item types intact.
  const core = title.split(/\s+\|\s+|\s+(?:works with|compatible with|designed for)\s+/i)[0];
  return core.length >= 12 ? core : title;
}

export function amazonItemName(title: string, subjectLength = 0, quantity = 1): string {
  const product = productName(title, quantity);
  const first = product.split(/,\s*|:\s+/)[0];
  // Commas inside dimensions or model options do not end a product name.
  const name = first.length >= Math.max(12, subjectLength + 8) &&
    !/[(][^)]*$/.test(first) ? first : product;
  return atWordBoundary(withItemQuantity(name, quantity), 95);
}

function atWordBoundary(name: string, limit: number) {
  if (name.length <= limit) return name;
  const space = name.lastIndexOf(' ', limit);
  return name.slice(0, space > 0 ? space : limit).trim();
}

export function amazonBoxTitle(names: string[]): string | undefined {
  if (!names.length) return;
  // Reserve space for later items instead of losing them to a long first title.
  const items = names.slice(0, 4);
  const suffix = names.length > items.length ? ' +' + (names.length - items.length) + ' more' : '';
  const budget = 180 - suffix.length - (items.length - 1) * 3;
  const limit = Math.floor(budget / items.length);
  return items.map(name => atWordBoundary(name, limit)).join(' + ') + suffix;
}
