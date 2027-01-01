import { parse } from 'parse5';
import { makerSites } from '../engineering/manufacturers';
import { parseSpecs } from './parse';
import { readDataSheet } from './datasheet';
import { readPage, type Page } from './normalize';
import { reviewPorts } from './ports';

export type Identity = { brand: string; model: string; sku: string; url: string };
type Found = Page;
type Kind = 'page' | 'map' | 'sheet';

// A catalog editor can enter a supplier link. That link cannot grant network
// access. Only named manufacturer hosts for this brand can be contacted.
const key = (v: string) => v.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]/g, '');
const sites = new Map<string, Set<string>>();
function allow(names: string, ...domains: string[]) {
  for (const brand of names.split('|')) {
    const hosts = sites.get(key(brand)) ?? new Set<string>();
    for (const domain of domains) {
      hosts.add(domain);
      if (domain.split('.').length === 2) hosts.add('www.' + domain);
    }
    sites.set(key(brand), hosts);
  }
}
for (const [brand, site] of Object.entries(makerSites)) allow(brand, site);
allow('WattBox|Luma|Luma Surveillance|Wirepath|Triad|Triad Speakers|Strong|OvrC|SnapAV|Avarro|Control4|Autonomic', 'snapav.com');
allow('Control4', 'docs.control4.com');
allow('Autonomic', 'autonomic.biz');
allow('UniFi|Ubiquiti|Ubiquiti UniFi|Ubiquiti Networks', 'techspecs.ui.com', 'store.ui.com');
allow('Apple', 'apple.com', 'support.apple.com');
allow('Roku', 'roku.com', 'support.roku.com');
allow('QSC|Q-SYS', 'qsc.com', 'qsys.com');
allow('Origin Acoustics', 'originpro.com', 'docs.originacoustics.com');
allow('Lutron', 'casetawireless.com');
allow('Luxul|Legrand|Middle Atlantic|Middle Atlantic Products', 'legrandav.com');
allow('IC Realtime', 'icrealtime.com', 'store.icrealtime.com');
allow('AVPro Edge|AVPro Global', 'avproglobal.com');
allow('Denon|HEOS', 'denon.com', 'manuals.denon.com', 'assets.denon.com');
allow('Marantz', 'marantz.com', 'manuals.marantz.com', 'assets.marantz.com');
allow('Sony', 'electronics.sony.com');
allow('Yamaha', 'usa.yamaha.com');
allow('Shure', 'shure.com', 'pubs.shure.com');
allow('JBL', 'jblpro.com', 'jbl.com');
allow('Bose Professional', 'boseprofessional.com');
allow('Tripp Lite', 'eaton.com', 'tripplite.eaton.com');
allow('K-Array', 'k-array.com', 'public-files.k-array.com');
allow('Panasonic', 'panasonic.com', 'help.na.panasonic.com');
for (const [brand, host] of Object.entries({
  Crestron: 'crestron.com', 'TP-Link': 'tp-link.com', 'Global Caché': 'globalcache.com',
  'Just Add Power': 'justaddpower.com', 'LEA Professional': 'leaprofessional.com',
  Sonance: 'sonance.com', OREI: 'orei.com', Barco: 'barco.com', URC: 'urc-automation.com',
  CyberPower: 'cyberpowersystems.com', Russound: 'russound.com', ASUS: 'asus.com',
  TRENDnet: 'trendnet.com', 'Cable Matters': 'cablematters.com', GMKtec: 'gmktec.com',
  'Bluesound Professional': 'bluesoundprofessional.com', Crown: 'crownaudio.com', Behringer: 'behringer.com',
  Arris: 'surfboard.com', 'Episode Speakers': 'snapav.com', RDL: 'rdlnet.com',
})) allow(brand, host);

const maps = [
  'www.denon.com/en-us/sitemap_0.xml', 'www.marantz.com/en-us/sitemap_0.xml',
  'www.lg.com/us/sitemap.xml', 'www.samsung.com/us/vd-sitemap.xml',
  'electronics.sony.com/sitemap.xml', 'originacoustics.com/product-sitemap.xml',
  'www.tp-link.com/us/sitemap.xml', 'www.qsys.com/sitemap.xml', 'www.sonos.com/en-us/sitemap.xml',
  'www.avproglobal.com/sitemap_products_1.xml',
];

function approved(raw: string, hosts: Set<string>, kind: Kind, base?: string) {
  if (!raw || raw.length > 1400 || /[\\\x00-\x1f]/.test(raw)) return;
  try {
    const u = new URL(raw, base);
    if (u.protocol !== 'https:' || u.username || u.password || u.port || !hosts.has(u.hostname)) return;
    if (kind === 'page' && (!u.pathname.slice(1) || /\.(?:pdf|xml|zip|exe|png|jpe?g|svg)$/i.test(u.pathname))) return;
    if (kind === 'sheet' && !/\.pdf$/i.test(u.pathname) && !/^\/+dx\/api\/dam\//i.test(u.pathname)) return;
    // Never send tracking identifiers, session links or editor-provided query data.
    u.search = kind === 'sheet' && u.searchParams.get('binary') === 'true' ? '?binary=true' : '';
    u.hash = '';
    return u.href;
  } catch { return; }
}

// Only structured public product codes can be interpolated into requests.
// Names with spaces may corroborate an existing link or sitemap match locally.
function plan(input: Identity) {
  const hosts = sites.get(key(input.brand));
  if (!hosts) return;
  const ids = [...new Set([input.model, input.sku].map(s => s.trim()).filter(id =>
    /^[a-z0-9][a-z0-9 .+_/-]{1,59}$/i.test(id) && /[a-z]/i.test(id) &&
    !/password|account|invoice|passcode|secret|token|credential|ssid|phone|\d{9}/i.test(id)))];
  if (!ids.length) return;
  const links = new Set<string>();
  const page = approved(input.url, hosts, 'page');
  if (page) links.add(page);
  for (const raw of ids) {
    if (!/^[a-z0-9][a-z0-9.+_-]{2,39}$/i.test(raw)) continue;
    const id = raw.toLowerCase();
    if (hosts.has('techspecs.ui.com')) {
      const group = /^(usw|us-)/.test(id) ? 'switching' : /^u[nv]|^uvc|^g[3456]-/.test(id) ? 'physical-security'
        : /^u[67]|^uap/.test(id) ? 'wifi' : /^ud[mr]|^ucg/.test(id) ? 'cloud-gateways'
        : /^uxg|^usg/.test(id) ? 'routing' : '';
      if (group) links.add('https://techspecs.ui.com/unifi/' + group + '/' + id);
    }
    if (!/\d/.test(id)) continue;
    if (hosts.has('snapav.com')) links.add('https://www.snapav.com/shop/en/snapav/' + id);
    if (hosts.has('store.icrealtime.com')) links.add('https://store.icrealtime.com/' + raw.toUpperCase());
    if (hosts.has('avproglobal.com')) links.add('https://www.avproglobal.com/products/' + id);
  }
  const map = maps.find(m => hosts.has(m.split('/')[0]));
  if (links.size || map) return { hosts, ids, links, map };
}

export const canLookup = (input: Identity) => !!plan(input);

// Do not parse untrusted XML or follow arbitrary sitemap references. Match the
// SKU within the path, then require a separate exact match in the product HTML.
function fromMap(xml: string, hosts: Set<string>, ids: string[]) {
  const terms = ids.map(s => s.toLowerCase().replace(/[^a-z0-9]+/g, '-')).filter(s => s.length >= 3);
  const exact = new Set<string>();
  const embedded = new Set<string>();
  for (const [, loc] of xml.matchAll(/<loc>\s*([^<]{1,1400})<\/loc>/gi)) {
    if (/refurbished|recertified|replacement|accessories|manuals|support|\/blog\/|\/reviews\//i.test(loc)) continue;
    const path = '-' + loc.toLowerCase().replace(/[^a-z0-9]+/g, '-') + '-';
    if (!terms.some(term => path.includes('-' + term + '-'))) continue;
    const url = approved(loc.trim(), hosts, 'page');
    if (!url) continue;
    const segments = new URL(url).pathname.toLowerCase().split('/').map(s => s.replace(/\.html?$/, ''));
    // A short name such as Amp must not inherit Amp Multi's specifications.
    // TV model numbers, by contrast, can be embedded in longer product slugs.
    if (terms.some(t => segments.includes(t))) exact.add(url);
    else if (embedded.size < 2 && terms.some(t => /\d/.test(t) && path.includes('-' + t + '-'))) embedded.add(url);
    if (exact.size >= 2) break;
  }
  return exact.size ? exact : embedded;
}

function sheetLink(html: string, base: string, hosts: Set<string>) {
  if (!/(?:data|spec(?:ification)?|cut)[ -]?sheet/i.test(html)) return;
  const doc = parse(html);
  const stack = [...doc.childNodes].reverse();
  while (stack.length) {
    const node = stack.pop()!;
    if ('childNodes' in node) for (let i = node.childNodes.length - 1; i >= 0; i--) stack.push(node.childNodes[i]);
    if (!('tagName' in node) || node.tagName !== 'a') continue;
    const label = node.childNodes.map(n => 'value' in n ? n.value : '').join(' ');
    const href = node.attrs.find(attr => attr.name === 'href')?.value;
    if (!href || !/\b(?:data|spec(?:ification)?|cut)[ -]?sheet\b/i.test(label)) continue;
    const url = approved(href, hosts, 'sheet', base);
    if (url) return url;
  }
}

const unavailable = () => new Error('Manufacturer temporarily unavailable');

async function read(raw: string, kind: Kind, hosts: Set<string>, outer: AbortSignal) {
  const limit = (kind === 'sheet' ? 4 : 3) * 1024 * 1024;
  const signal = AbortSignal.any([outer, AbortSignal.timeout(6000)]);
  let url = approved(raw, hosts, kind);
  for (let hop = 0; url && hop <= 3; hop++) {
    const response = await fetch(url, { redirect: 'manual', credentials: 'omit', signal });
    const body = response.body;
    const type = response.headers.get('content-type') ?? '';
    const accepted = kind === 'page' ? /^(?:text\/html|application\/xhtml\+xml)\b/i
      : kind === 'sheet' ? /^application\/(?:pdf|octet-stream)\b/i : /^(?:application|text)\/xml\b/i;
    if (!response.ok || !body || Number(response.headers.get('content-length')) > limit || !accepted.test(type)) {
      await body?.cancel();
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        url = approved(response.headers.get('location') ?? '', hosts, kind, url);
        continue;
      }
      if (response.status === 429 || response.status === 408 || response.status >= 500) throw unavailable();
      return;
    }
    const reader = body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.length;
      if (size > limit) { await reader.cancel(); return; }
      chunks.push(chunk.value);
    }
    return { url, bytes: Buffer.concat(chunks, size) };
  }
}

export async function findSpecs(input: Identity, signal: AbortSignal): Promise<Found | null> {
  signal = AbortSignal.any([signal, AbortSignal.timeout(20_000)]);
  const route = plan(input);
  if (!route) return null;
  const { hosts, links, map } = route;
  // A product title can be identical across two regional variants. Prefer an
  // explicit part number over a descriptive title when checking the source.
  const code = route.ids.find(id => !/\s/.test(id) && /\d/.test(id));
  const ids = code ? [code] : route.ids;
  try {
    signal.throwIfAborted();
    async function lookup(raw: string): Promise<Found | undefined> {
      const page = await read(raw, 'page', hosts, signal);
      if (!page) return;
      const html = page.bytes.toString('utf8');
      const { matched, fields } = parseSpecs(html, ids);
      if (!matched) return;
      const found: Found = { url: page.url, fields };
      const { power } = readPage(found);
      const needPower = !power || power.needsReview;
      // Check one exact-model sheet for extra connector groups or conflicting counts.
      const sheet = sheetLink(html, page.url, hosts);
      if (sheet) {
        try {
          const file = await read(sheet, 'sheet', hosts, signal);
          if (file && file.bytes.subarray(0, 5).toString() === '%PDF-') {
            const extra = await readDataSheet(file.bytes, ids);
            const review = reviewPorts(fields, extra);
            const added: string[] = [];
            const keys = new Set(Object.keys(fields).map(key));
            for (const [label, value] of Object.entries(extra)) if (!keys.has(key(label))) {
              // A complete load reading must not be replaced by a value
              // found while looking for missing connector information.
              if (!needPower && !review?.groups.some(g => g.source === 'sheet' && g.field === label)) continue;
              fields[label] = value;
              keys.add(key(label));
              added.push(label);
            }
            if (added.length || review?.conflicts.length) {
              found.dataSheetUrl = file.url;
              if (power) found.sheetFields = added;
              if (review) found.portReview = review;
            }
          }
        } catch {
          // Preserve the matched product page even if the optional file failed.
          if (!Object.keys(fields).length) throw unavailable();
        }
      }
      return Object.keys(fields).length ? found : undefined;
    }
    for (const link of links) {
      const found = await lookup(link);
      if (found) return found;
    }
    if (map) {
      const list = await read('https://' + map, 'map', hosts, signal);
      if (list) for (const url of fromMap(list.bytes.toString('utf8'), hosts, ids)) {
        if (links.has(url)) continue;
        const found = await lookup(url);
        if (found) return found;
      }
    }
    return null;
  } catch {
    throw unavailable();
  }
}
