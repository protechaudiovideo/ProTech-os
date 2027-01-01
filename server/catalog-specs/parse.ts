// Parse public technical data as inert text. Never evaluate page code or
// collect page-wide text, unrelated offers, links or form values.
import { parse, type DefaultTreeAdapterTypes } from 'parse5';

type Element = DefaultTreeAdapterTypes.Element;
type Node = DefaultTreeAdapterTypes.Node;
type Pair = [string, string];
type Json = Record<string, unknown>;
const record = (x: unknown): x is Json => !!x && typeof x === 'object' && !Array.isArray(x);
const list = (x: unknown) => Array.isArray(x) ? x : [x];
const text = (x: unknown) => typeof x === 'string' || typeof x === 'number' || typeof x === 'boolean'
  ? String(x).replace(/\s+/g, ' ').trim() : '';
const attr = (e: Element, k: string) => e.attrs.find(a => a.name === k)?.value ?? '';
const elements = (e: Element) => e.childNodes.filter((n): n is Element => 'tagName' in n);
const identity = /^(?:model|part|sku|mpn|product)(?:\s*(?:number|name|code|no\.?|#|id|sku))?\s*:?$/i;
const sensitive = /[<>$€£@]|https?:|www\.|\b(?:sale|dealers?|pricing|price|msrp|cost|discount|inventory|availability|available|shipping|order now|cart|review|password|credentials?|api key|token|log[ -]?in|user ?name|passcode|secret|email|phone number|contact|barcode|upc|gtin|description|offers?|promotion|marketing|javascript|constructor|prototype)\b|__/i;

// Repeated labels with different values are ambiguous. Never select a
// number by page order, especially when two versions list different loads.
function fields(pairs: Pair[]) {
  const byKey = new Map<string, Pair | null>();
  for (const [k, v] of pairs) {
    const label = text(k).replace(/\s*:$/, '');
    const value = text(v);
    if (!label || !value || label.length > 90 || value.length > 600 || sensitive.test(label + ' ' + value)
      || !/[A-Za-z]/.test(label) || identity.test(label) || label === value) continue;
    const key = label.toLowerCase();
    if (byKey.has(key) && byKey.get(key)?.[1] !== value) byKey.set(key, null);
    else byKey.set(key, [label, value]);
  }
  return Object.fromEntries([...byKey.values()].filter((p): p is Pair => !!p).slice(0, 180));
}

function jsonFields(p: Json): Pair[] {
  const out: Pair[] = [];
  const add = (label: string, value: unknown) => {
    if (record(value)) {
      const amount = text(value.value);
      if (amount) out.push([label, [amount, text(value.unitText || value.unitCode)].filter(Boolean).join(' ')]);
    } else if (text(value)) out.push([label, text(value)]);
  };
  for (const k of ['width', 'height', 'depth', 'weight', 'size', 'color', 'material', 'powerConsumption', 'voltage', 'frequency']) {
    add(k.replace(/([A-Z])/g, ' $1'), p[k]);
  }
  for (const prop of list(p.additionalProperty)) {
    if (record(prop)) add(text(prop.name), record(prop.value) ? prop.value : prop);
  }
  return out;
}

// Use only the selected product in the storefront state. The same payload
// can also list many other screen sizes and recommended accessories.
function productData(data: unknown) {
  if (!record(data) || !record(data.props) || !record(data.props.pageProps)) return;
  const page = data.props.pageProps.productData;
  if (!record(page) || !record(page.product) || !text(page.product.sku) || !Array.isArray(page.allInfo)) return;
  const pairs: Pair[] = [];
  for (const group of page.allInfo) {
    if (!record(group) || !Array.isArray(group.tableData)) continue;
    for (const row of group.tableData) {
      if (record(row)) pairs.push([text(row.term), text(row.description)]);
    }
  }
  return { sku: text(page.product.sku), pairs };
}

export function parseSpecs(html: string, ids: string[]): { matched: boolean; fields: Record<string, string> } {
  const none = { matched: false, fields: {} };
  const keys = new Set(ids.map(id => text(id).toUpperCase()).filter(id => id.length >= 2 && id.length <= 100));
  if (!keys.size || !html || html.length > 4_000_000) return none;
  const exact = (v: string) => keys.has(text(v).toUpperCase());
  const named = (v: string) => {
    if (exact(v)) return true;
    if (/\b(?:for|compatible with|replacement|accessories|parts)\b/i.test(v)) return false;
    // A family name like "Amp" must never identify an "Amp Multi".
    const tokens = v.toUpperCase().split(/[^A-Z0-9._+/-]+/).filter(t => /\d/.test(t) && /[A-Z]/.test(t));
    return tokens.some(exact) && !tokens.some(t => !exact(t) && /[A-Z]{2,}[-_]?\d{2,}/.test(t));
  };

  const products: Json[] = [];
  const pairs: Pair[] = [];
  const tables: { cls: string; rows: string[][] }[] = [];
  let selected: ReturnType<typeof productData>;
  let multipleVariants = false;
  function structured(data: unknown, depth = 0) {
    if (depth > 6) return;
    for (const item of list(data)) {
      if (!record(item)) continue;
      if (list(item['@type']).some(t => /(?:^|\/)(?:Product|IndividualProduct)$/i.test(text(t)))) products.push(item);
      if (item.hasVariant) {
        if (list(item.hasVariant).length > 1) multipleVariants = true;
        structured(item.hasVariant, depth + 1);
      }
      if (item['@graph']) structured(item['@graph'], depth + 1);
      if (item.mainEntity) structured(item.mainEntity, depth + 1);
    }
  }

  let nodes = 0, titleMatch = false, identified = false, conflict = false;
  const headings = new Set<string>();
  function model(v: string) {
    if (!v) return;
    if (exact(v)) identified = true;
    else conflict = true;
  }
  const values = new WeakMap<Element, string>();
  const valueOf = (e: Element) => values.get(e) ?? '';
  function visit(n: Node, depth: number, spec: boolean, table?: string[][]): string {
    if (++nodes > 80_000 || depth > 96) throw new Error('Page too complex');
    if ('value' in n) return n.value.slice(0, 1024);
    if (!('tagName' in n)) return '';
    const tag = n.tagName;
    if (tag === 'script') {
      const ld = attr(n, 'type').split(';')[0].trim().toLowerCase() === 'application/ld+json';
      if (ld || attr(n, 'id') === '__NEXT_DATA__') {
        try {
          const body = JSON.parse(n.childNodes.map(c => 'value' in c ? c.value : '').join(''));
          if (ld) structured(body);
          else selected = productData(body);
        } catch { /* A broken optional script does not identify a product. */ }
      }
      return '';
    }
    const techTab = attr(n, 'role') === 'tabpanel' && attr(n, 'id').startsWith('tech-spec-');
    if (/^(?:style|svg|form|nav|footer|noscript|template|iframe|button|select|textarea)$/.test(tag)
      || n.attrs.some(a => a.name === 'hidden') || attr(n, 'aria-hidden') === 'true' || (!techTab && /display\s*:\s*none/i.test(attr(n, 'style')))) return '';
    const cls = attr(n, 'class');
    const marker = cls + ' ' + attr(n, 'id');
    if (/(?:related[-_ ]?products|recommendations|cross[-_ ]?sell|recently[-_ ]?viewed)/i.test(marker)) return '';
    const inSpecs = spec || /spec(?:s|ification|[-_])|technical[-_ ]?(?:data|details)/i.test(marker);
    if (tag === 'table') {
      table = [];
      tables.push({ cls, rows: table });
    }
    let raw = '';
    for (const child of n.childNodes) {
      const part = visit(child, depth + 1, inSpecs, table);
      if (raw.length < 1024) raw += part;
    }
    const v = text(raw);
    values.set(n, v);
    if (tag === 'h1' && exact(v)) headings.add(v.toUpperCase());
    if ((tag === 'h1' || tag === 'title') && named(v)) titleMatch = true;
    if (/^(?:sku|mpn|model)$/i.test(attr(n, 'itemprop')) || /ProductDetail-styles__Description|^(?:product[-_])?(?:model(?:[-_]number)?|sku)$/i.test(cls)) {
      model(attr(n, 'content') || v);
    }
    if (tag === 'tr' && table) {
      const cells = elements(n).filter(el => el.tagName === 'th' || el.tagName === 'td');
      if (cells.length) table.push(cells.map(valueOf));
    } else if (tag === 'dl') {
      let key = '';
      for (const item of elements(n)) {
        if (item.tagName === 'dt') key = valueOf(item);
        if (item.tagName === 'dd' && key) pairs.push([key, valueOf(item)]);
      }
    } else if (inSpecs && /^(?:div|li|section|p)$/.test(tag)) {
      const children = elements(n);
      if (children.length === 2 && (/row|item|attribute|feature/i.test(cls)
        || /label|name|term|title/i.test(attr(children[0], 'class')) || attr(children[0], 'data-testid') === 'subhead-sm'
        || children[0].tagName === 'strong')) {
        pairs.push([valueOf(children[0]), valueOf(children[1])]);
      } else if (tag === 'li' && v.includes(':')) pairs.push([v.slice(0, v.indexOf(':')), v.slice(v.indexOf(':') + 1)]);
    }
    return tag === 'br' ? ' ' : /^(?:span|sup|sub|em|strong|b|i)$/.test(tag) ? raw : ' ' + v + ' ';
  }
  try {
    for (const child of parse(html).childNodes) visit(child, 0, false);
  } catch { return none; }

  if (selected) {
    if (!exact(selected.sku)) return none;
    identified = true;
    pairs.push(...selected.pairs);
  }
  const candidates = products.filter(p => {
    const identifiers = [p.sku, p.mpn, p.model].map(text).filter(Boolean);
    if (!identifiers.length) return named(text(p.name));
    // A matching store SKU cannot override a different explicit model.
    if (text(p.model) && !exact(text(p.model))) return false;
    // Some storefronts use a numeric fulfillment SKU. Require the exact
    // commercial model in both the product name and visible page heading.
    return identifiers.some(exact) || (!p.model && headings.has(text(p.name).toUpperCase()));
  });
  if (products.length && candidates.length !== 1) return none;
  const specific = candidates.length ? jsonFields(candidates[0]) : [];
  const scoped: Pair[] = [];
  let comparison = false;
  for (const [i, { cls, rows }] of tables.entries()) {
    const [head, ...body] = rows;
    if (!head || /border-table-float-cols/.test(cls)) continue;
    // Snap One keeps the labels and model columns in two adjacent tables.
    const labels = /\bborder-table\b/.test(cls) && /border-table-float-cols/.test(tables[i+1]?.cls ?? '')
      ? tables[i+1].rows.slice(1) : null;
    if (labels || head.length > 2) {
      const indexes = head.flatMap((v, j) => exact(v) ? [j] : []);
      if (indexes.length > 1) return none;
      if (!indexes.length) {
        if (labels || identity.test(head[0])) return none;
        continue;
      }
      const col = indexes[0];
      if ((!labels && col === 0) || (labels && labels.length !== body.length)) return none;
      comparison = true;
      for (const [j, row] of body.entries()) {
        if (row.length === head.length) scoped.push([labels ? labels[j][0] : row[0], row[col]]);
      }
    } else {
      for (const row of rows) if (row.length === 2) pairs.push([row[0], row[1]]);
    }
  }
  for (const [k,v] of pairs) if (identity.test(k) && !/^product$/i.test(k)) model(v);
  if (conflict) return none;
  if (comparison) return { matched: true, fields: fields(scoped) };
  if (!identified && !titleMatch && !candidates.length) return none;
  // Avoid borrowing generic page values for a different variant.
  if ((multipleVariants || products.length > 1) && !selected && !identified) {
    return specific.length ? { matched: true, fields: fields(specific) } : none;
  }
  return { matched: true, fields: fields([...specific, ...pairs]) };
}
