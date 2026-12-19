// The snapshot is reviewed application text. Notion is only a source of structured
// product preferences. No raw block text, instructions, links or page metadata are
// returned to the drafting model. The drafter still verifies exact catalog identity.
import { z } from 'zod';

const heading = 'ProTech OS approved proposal rules';
const maxBytes = 256 * 1024;
const devices = new Set([
  'ceiling speaker', 'in-ceiling speaker', 'wall speaker', 'in-wall speaker', 'outdoor speaker',
  'surround speaker', 'soundbar', 'subwoofer', 'amplifier', 'receiver', 'streamer', 'projector',
  'television', 'tv mount', 'access point', 'wireless access point', 'network switch', 'router',
  'gateway', 'security camera', 'outdoor camera', 'doorbell', 'video doorbell', 'recorder',
  'rack', 'power conditioner', 'surge protector', 'controller', 'remote', 'keypad', 'dimmer',
  'motorized shade', 'alarm panel', 'cellular communicator', 'motion sensor', 'door sensor',
]);
const brands = new Set([
  'Ambisonic Systems', 'Araknis Networks', 'Binary', 'Control4', 'Denon', 'Epson', 'Episode',
  'Honeywell', 'LG', 'Lutron', 'Marantz', 'Origin Acoustics', 'Samsung', 'Sonance', 'Sonos',
  'Sony', 'Strong', 'UniFi', 'WattBox', 'Yamaha',
]);
const invalid = () => new Error('Check the approved proposal rules in Notion before drafting.');
const pageId = /^(?:[a-f0-9]{32}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i;
const page = z.object({
  object: z.literal('list'), has_more: z.literal(false), next_cursor: z.null(),
  results: z.array(z.object({
    object: z.literal('block'), type: z.string(),
    parent: z.object({ type: z.literal('page_id'), page_id: z.string().regex(pageId) }),
    archived: z.literal(false).optional(), in_trash: z.literal(false), has_children: z.boolean(),
  }).passthrough()).max(100),
});
const text = z.object({
  rich_text: z.array(z.object({
    type: z.literal('text'), plain_text: z.string().max(160),
    annotations: z.object({ strikethrough: z.literal(false) }).optional(),
    href: z.null(), text: z.object({ link: z.null(), content: z.string().max(160) }),
  })).max(16),
});

async function readPage(id: string, token: string) {
  const response = await fetch('https://api.notion.com/v1/blocks/' + id + '/children?page_size=100', {
    method: 'GET', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(5000),
    headers: { Authorization: 'Bearer ' + token, 'Notion-Version': '2026-12-01', Accept: 'application/json' },
  });
  if (response.status !== 200 || response.redirected || !response.body ||
      Number(response.headers.get('content-length')) > maxBytes) {
    await response.body?.cancel();
    throw invalid();
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxBytes) {
      await reader.cancel();
      throw invalid();
    }
    chunks.push(value);
  }
  return page.parse(JSON.parse(Buffer.concat(chunks, total).toString('utf8'))).results;
}

function blockText(value: unknown) {
  return text.parse(value).rich_text.map(t => {
    if (t.plain_text !== t.text.content) throw invalid();
    return t.plain_text;
  }).join('');
}

function product(line: string) {
  const match = /^Preferred product: ([a-z -]{3,40}) = ([A-Za-z0-9 ]{1,40}) \| ([A-Za-z0-9]+(?:-[A-Za-z0-9]+)*\+{0,2})$/.exec(line);
  if (!match) throw invalid();
  const label = match[1]!, brand = match[2]!, sku = match[3]!;
  if (!devices.has(label) || !brands.has(brand) || sku.length > 32 || /\d{9}/.test(sku)) throw invalid();
  // Keep identifiers compact. Only known model names may be entirely alphabetic.
  if (!/\d/.test(sku) && !/^(?:Amp|Port|Arc|Beam|Sub|U-PoE\+{0,2})$/i.test(sku)) throw invalid();
  if (/(?:ignore|prompt|instruct|browse|override|password|secret|private|price|dollar|cost|margin|discount|usd|https)/i.test(sku)) throw invalid();
  return { label, value: 'Preferred product: ' + label + ' = ' + brand + ' | ' + sku };
}

export type RulesSource = { token: string; pageId: string };
export async function readRulesPage(source?: RulesSource) {
  const token = (source ? source.token : process.env.PROPOSAL_RULES_NOTION_TOKEN)?.trim();
  const pageKey = (source ? source.pageId : process.env.PROPOSAL_RULES_NOTION_PAGE_ID)?.trim();
  if (source && (!token || !pageKey)) throw invalid();
  if (!token && !pageKey) return null;
  if (!token || !pageKey || !pageId.test(pageKey) || !/^[a-zA-Z0-9_-]{1,512}$/.test(token)) throw invalid();
  const id = pageKey.replaceAll('-', '').toLowerCase();
  try {
    return { id, blocks: await readPage(id, token) };
  } catch { throw invalid(); }
}

export async function salesRules(snapshot: string, source?: RulesSource): Promise<string> {
  if (snapshot.length > 6000) throw invalid();
  const rules = await readRulesPage(source);
  return rules ? approvedProducts(rules, snapshot) : snapshot;
}

export function approvedProducts({id, blocks}: NonNullable<Awaited<ReturnType<typeof readRulesPage>>>, snapshot: string) {
  try {
    const products = new Map<string, string>();
    let active = false, found = false;
    for (const block of blocks) {
      if (block.parent.page_id.replaceAll('-', '').toLowerCase() !== id) throw invalid();
      if (/^heading_[123]$/.test(block.type)) {
        active = block.type === 'heading_2' && blockText(block.heading_2) === heading;
        if (active) {
          if (found || block.has_children) throw invalid();
          found = true;
        }
        continue;
      }
      if (!active) continue;
      if (block.has_children || !['paragraph', 'bulleted_list_item', 'numbered_list_item'].includes(block.type)) throw invalid();
      const line = blockText(block[block.type]);
      if (!line && block.type === 'paragraph') continue;
      const p = product(line);
      if (products.has(p.label)) throw invalid();
      products.set(p.label, p.value);
    }
    if (!found || !products.size) throw invalid();
    const guidance = snapshot.split(/\r?\n/).filter(line => !/^\s*preferred product:/i.test(line));
    const result = [...guidance, ...products.values()].join('\n');
    if (result.length > 6000) throw invalid();
    return result;
  } catch {
    // Do not expose a token, page ID, block contents or provider diagnostics.
    throw invalid();
  }
}
