import { z } from 'zod';
import type { EngineeringContext, EngineeringSource } from '@shared/engineering';
import type { Db } from '../db';
import { notionPageReader } from '../platform/notion-reader';
import { approvedProducts } from '../proposals/consultations/sales-rules';
import { currentRulesPage, rulesState } from '../proposals/consultations/settings';

// A dedicated technical connection overrides the shared page for technical rules.
// Read only approved sections, never linked pages, comments or children.
const block = z
  .object({
    type: z.string(),
    archived: z.boolean().optional(),
    in_trash: z.boolean().optional(),
    last_edited_time: z.string(),
    has_children: z.boolean(),
    parent: z.object({ page_id: z.string() }),
  })
  .passthrough();
const rich = z.object({
  rich_text: z.array(
    z.object({
      plain_text: z.string(),
      annotations: z.object({ strikethrough: z.boolean() }).optional(),
    }),
  ),
});
export async function readTechnicalPage(id: string, token: string, request = fetch): Promise<EngineeringSource> {
  if (!/^[a-f0-9]{32}$/.test(id)) throw new Error('Invalid page.');
  const response = await request('https://api.notion.com/v1/blocks/' + id + '/children?page_size=100', {
    method: 'GET',
    headers: { Authorization: 'Bearer ' + token, 'Notion-Version': '2026-12-01' },
    redirect: 'error',
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok || !response.body) throw new Error('Page unavailable.');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const part = await reader.read();
    if (part.done) break;
    length += part.value.length;
    if (length > 256 * 1024) {
      await reader.cancel();
      throw new Error('Page too large.');
    }
    chunks.push(part.value);
  }
  const page = z
    .object({ has_more: z.literal(false), results: z.array(block).max(100) })
    .parse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
  const result = technicalSection(id, page.results);
  if (!result) throw new Error('Missing approved section.');
  return result;
}

function technicalSection(id: string, blocks: unknown[]): EngineeringSource | null {
  const lines: string[] = [];
  let reading = false,
    found = false,
    date = '';
  for (const raw of blocks) {
    const b = block.parse(raw);
    if (b.parent.page_id.replaceAll('-', '') !== id || b.archived || b.in_trash) throw new Error('Unexpected page.');
    const heading = b.type.startsWith('heading_');
    if (!reading && !heading) continue;
    const text = rich
      .parse(b[b.type])
      .rich_text.filter((x) => !x.annotations?.strikethrough)
      .map((x) => x.plain_text)
      .join('')
      .trim();
    if (heading) {
      reading = b.type === 'heading_2' && text === 'ProTech OS approved engineering rules';
      if (reading) {
        if (found || b.has_children) throw new Error('Ambiguous engineering section.');
        found = true;
      }
    } else {
      if (b.has_children || !['paragraph', 'bulleted_list_item', 'numbered_list_item'].includes(b.type))
        throw new Error('Unsupported rule.');
      if (text) lines.push(text);
      if (b.last_edited_time > date) date = b.last_edited_time;
    }
  }
  if (!found) return null;
  if (!lines.length || lines.join('\n').length > 4000) throw new Error('Check approved rules.');
  return {
    id: 'notion:' + id,
    kind: 'notion',
    title: 'Approved engineering rules',
    date,
    url: 'https://www.notion.so/' + id,
    text: lines.join('\n'),
  };
}

function dedicatedSource() {
  const token = process.env.ENGINEERING_NOTION_TOKEN?.trim();
  const ids = [
    ...new Set(
      (process.env.ENGINEERING_NOTION_PAGE_IDS || '')
        .split(',')
        .map((v) => v.trim().replaceAll('-', '').toLowerCase())
        .filter(Boolean),
    ),
  ];
  return { token, ids, managed: !!token || !!ids.length };
}

/** Reuse read access only for an exact, already configured engineering page. */
export function matchingEngineeringPage(pageId: string) {
  const { token, ids } = dedicatedSource();
  if (!ids.includes(pageId)) return null;
  if (!token || ids.length > 4 || ids.some(id => !/^[a-f0-9]{32}$/.test(id))) throw new Error('Unavailable');
  return notionPageReader(pageId, token);
}

export async function notionSource(db: Db) {
  const { token, ids, managed } = dedicatedSource();
  if (managed) return token && ids.length > 0 && ids.length <= 4 ? 'dedicated' : 'unavailable';
  const state = await rulesState(db);
  return state.source === 'unavailable' ? 'unavailable' : state.source ? 'proposals' : 'none';
}

export async function addReferences(db: Db, ctx: Pick<EngineeringContext, 'sources' | 'warnings'>) {
  const { token, ids, managed } = dedicatedSource();
  const [shared, pages]: [Awaited<ReturnType<typeof currentRulesPage>> | undefined, (EngineeringSource | null)[]] = await Promise.all([
    currentRulesPage(db).catch(() => undefined),
    token ? Promise.all(ids.slice(0, 4).map((id) => readTechnicalPage(id, token).catch(() => null))) : [],
  ]);
  let preferences = '';
  let unavailable = shared === undefined;
  if (shared) {
    try {
      preferences = approvedProducts(shared, '');
    } catch {
      unavailable = true;
    }
  }
  if (unavailable) ctx.warnings.push('Product preferences are unavailable. Confirm any substitutions.');
  if (preferences)
    ctx.sources.push({
      id: 'notion:preferences',
      kind: 'notion',
      title: 'Approved product preferences',
      text: preferences,
      leadOnly: true,
      url: shared ? 'https://www.notion.so/' + shared.id : undefined,
    });
  // No second Notion request. Missing optional headings leave preferences usable.
  if (!managed && shared) {
    try {
      const page = technicalSection(shared.id, shared.blocks);
      if (page) pages.push(page);
    } catch {
      pages.push(null);
    }
  }
  if (ids.length > 4 || Boolean(token) !== Boolean(ids.length) || pages.some((p) => !p))
    ctx.warnings.push('Some approved engineering references are unavailable. Check the Notion settings.');
  for (const page of pages) if (page) ctx.sources.push(page);
}
