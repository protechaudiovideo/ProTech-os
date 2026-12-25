import { cleanItemTitle } from '../../shared/protrack-titles';

export type InvoiceItem = { name: string; sku?: string; quantity: number };

const nonItem = /^(?:sub\s*total|grand total|total|tax|delivery|handling|freight|shipping|invoice|tracking|address|order|customer|postage|discount|bill to|ship to|qty|quantity|price|amount|description|sku|payment|ship via|sales order|purchase order|carrier|balance|credit|refund|contact us|view order|thank you|items? shipped|package contents)\b/i;
const privateText = /[@<>$]|https?:|www\.|\b(?:shipping address|billing address|tracking (?:number|id)|unsubscribe|invoice number|account number|phone|e-?mail)\b|\b\d{1,6} [^,]{1,50} (?:ave(?:nue)?|blvd|drive|dr|lane|ln|street|st|rd|road|suite)\b|\b\d{3}[.-]\d{3}[.-]\d{4}\b/i;

function item(description: string, count: string, sku?: string): InvoiceItem | undefined {
  const quantity = Number(count);
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 9999 || description.length > 350) return;
  const name = cleanItemTitle(description);
  if (sku && (!/^[\w./-]{1,60}$/.test(sku) || /\d{12,}/.test(sku))) return;
  if (!name || privateText.test(description) || nonItem.test(name) || !/[a-z]{2}/i.test(name)
    || (!name.includes(' ') && /[\d/_-]/.test(name)) || name === sku) return;
  return sku ? { name, sku, quantity } : { name, quantity };
}

// Read the shipped column, not the quantity ordered. Snap invoices wrap the
// SKU and product description independently, sometimes after both prices.
function shippedRows(table: string): InvoiceItem[] {
  const rows = [];
  const row = /^([\w./-]{2,60}) (.{2,250}?) ?\d{1,4}\.0{6} *(?:each|ea|pair|box|kit|pack|set) *(\d{1,4})\.0{6} *\d{1,4}\.0{6} *\$[\d,]+\.\d\d *\$[\d,]+\.\d\d/i;
  while (table && rows.length < 50) {
    const match = row.exec(table);
    if (!match) return [];
    let [, sku, name, quantity] = match;
    table = table.slice(match[0].length).trim();
    // pdf.js reads a wrapped model vertically before the description.
    const suffix = sku.endsWith('-') && /^([A-Z\d-]{1,20}) (.+)$/.exec(name);
    if (suffix) {
      sku += suffix[1];
      name = suffix[2];
    } else if (sku.endsWith('-')) {
      const wrap = /^([A-Z\d-]{1,20}) (.{2,120}?)(?= [A-Z0-9./-]{3,60} [A-Za-z]|$)/.exec(table);
      if (!wrap) return [];
      sku += wrap[1];
      name += ' ' + wrap[2];
      table = table.slice(wrap[0].length).trim();
    }
    if (Number(quantity) === 0) continue;
    const parsed = item(name, quantity, sku);
    if (!parsed) return [];
    rows.push(parsed);
  }
  return table ? [] : rows;
}

// Some readers emit an entire description column before the price columns.
// Convert only complete priced rows to the same layout as modelRows.
function verticalModels(table: string) {
  const result: string[] = [];
  const pattern = /^(\d{1,4} (?:Non-Inventory Parts for Sale|[\w./-]+)) (.{1,300}?) ((?:(?:ea|each|pr|pair|set|kit|box) )?\$[\d,]+\.\d\d \$[\d,]+\.\d\d)(?: |$)/i;
  while (table && result.length < 50) {
    const m = pattern.exec(table);
    if (!m || m[2].includes('$')) return;
    result.push(m[1] + ' ' + m[3] + ' ' + m[2]);
    table = table.slice(m[0].length);
  }
  if (!table) return result.join(' ');
}

function modelRows(table: string): InvoiceItem[] {
  // Origin puts the description on the next line, after both amounts.
  const rows = [];
  const row = /^(\d{1,4}) ([\w./-]+|Non-Inventory Parts for Sale|.{1,90}?\bKit\b.{0,35}?) (?:(ea|each|pr|pair|set|kit|box) *)?\$[\d,]+\.\d\d *\$[\d,]+\.\d\d */i;
  while (table && rows.length < 50) {
    const match = row.exec(table);
    if (!match) return [];
    const [, quantity, model, unit] = match;
    table = table.slice(match[0].length);
    // A priced kit can be followed by a breakdown of its unpriced components.
    const description = table.split(/ (?=\d{1,4} (?:[\w./-]+|Non-Inventory Parts for Sale) (?:ea|each|pr|pair|set|kit|box)? *\$)/i, 1)[0];
    table = table.slice(description.length).trim();
    if (/\bkit\b/i.test(model) && model.includes(' ')) {
      const kit = item(model, quantity);
      if (!kit) return [];
      rows.push(kit);
    } else if (/^non-inventory/i.test(model)) {
      const count = /^(\d{1,4})x (.+)$/i.exec(description);
      const extra = item(count?.[2] ?? description, quantity === '1' && count ? count[1] : quantity);
      if (!extra) return [];
      rows.push(extra);
    } else {
      if (!description) return [];
      const title = description.includes(model) ? description : model + ' ' + description;
      const parsed = item(/^(pr|pair)$/i.test(unit) ? title + ' (pair)' : title, quantity, model);
      if (!parsed) return [];
      rows.push(parsed);
    }
  }
  return table ? [] : rows;
}

function labelledRows(lines: string[]): InvoiceItem[] {
  const rows = [];
  for (let i = 0; i < lines.length; i++) {
    const field = /^(?:item|product)(?: name| description)?\s*:\s*(.+)$/i.exec(lines[i]);
    if (!field) continue;
    const next = [];
    for (const line of lines.slice(i + 1, i + 3)) {
      if (!/^(?:qty|quantity|sku)\s*[:#]/i.test(line)) break;
      next.push(line);
    }
    const metadata = [field[1], ...next].join(' ');
    const sku = /\bsku\s*[:#]\s*([\w./-]+)/i.exec(metadata)?.[1];
    const quantity = /\b(?:qty|quantity)\s*[:#]\s*(\S+)/i.exec(metadata)?.[1];
    if (quantity && !/^\d{1,4}(?:\.0+)?$/.test(quantity)) return [];
    const title = field[1].split(/\s+(?:(?:sku|qty|quantity|price|unit price)\s*[:#]|\$)/i, 1)[0];
    const parsed = item(title, quantity ?? '1', sku);
    if (!parsed || rows.length >= 50) return [];
    rows.push(parsed);
  }
  return rows;
}

/** Extract only product evidence. The caller must separately verify shipment ownership. */
export function invoiceItems(text: string): InvoiceItem[] {
  if (text.length > 250_000) return [];
  const lines = text.normalize('NFKC').split(/[\r\n]+/).map(line => line.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const flat = lines.join(' ');
  const section = (header: RegExp) => {
    const match = header.exec(flat);
    if (!match) return;
    return flat.slice(match.index + match[0].length).split(/\b(?:if you have questions|(?:order )?subtotal|grand total|amount due|upon receipt|to track your order|keep in mind|ship to|tracking #|box #|please remit|thank you for)(?=\W|\d|$)/i, 1)[0].trim();
  };

  const shipped = section(/\bitem *# *description *qty *units *shipped *back *(?:order *unit *price *extension|unit *extension *(?:order *price)?) */i);
  if (shipped) return shippedRows(shipped);
  const models = section(/\bqty *model *# *u\/m *unit *price *amount */i);
  if (models) return modelRows(verticalModels(models) ?? models);

  const numbered = section(/\b(?:sku|item) (?:qty|quantity) (?:item |product )?description /i);
  if (numbered) {
    const rows = [];
    for (const line of numbered.split(/ (?=[A-Z0-9_./-]{4,50} \d{1,4} [A-Za-z])/)) {
      const match = /^([\w./-]{2,50}) (\d{1,4}) (.+)$/.exec(line);
      if (!match) return [];
      const parsed = item(match[3], match[2], match[1]);
      if (!parsed || rows.length >= 50) return [];
      rows.push(parsed);
    }
    return rows;
  }
  const priceTable = /\b(?:(qty|quantity) )?(?:(sku|item #|model) )?(?:item |product )?description (?:(qty|quantity) )?(?:unit price|price|rate) (?:total|amount|extension) /i;
  const priced = section(priceTable);
  if (priced) {
    const [, firstQty, withSku, lastQty] = priceTable.exec(flat)!;
    if (!!firstQty === !!lastQty) return [];
    const rows = [];
    const lines = priced.split(/ \$[\d,]+\.\d\d *\$[\d,]+\.\d\d */);
    if (lines.pop() || lines.length > 50) return [];
    for (const line of lines) {
      const words = line.split(' ');
      const count = firstQty ? words.shift() : words.pop();
      if (!count || !/^\d{1,4}$/.test(count)) return [];
      const sku = withSku ? words.shift() : undefined;
      const parsed = item(words.join(' '), count, sku);
      if (!parsed) return [];
      rows.push(parsed);
    }
    return rows;
  }
  return labelledRows(lines);
}
