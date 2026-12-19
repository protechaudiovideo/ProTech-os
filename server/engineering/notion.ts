import { z } from 'zod';
import type { EngineeringContext, EngineeringSource } from '@shared/engineering';
import type { Db } from '../db';
import { currentSalesRules } from '../proposals/consultations/settings';

// Grant a separate read-only connection access only to explicitly approved technical
// pages. Read the bounded approved section, never linked pages, comments or children.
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
  const lines: string[] = [];
  let reading = false,
    date = '';
  for (const b of page.results) {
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
      if (reading) break;
      reading = b.type === 'heading_2' && text === 'ProTech OS approved engineering rules';
    } else {
      if (b.has_children || !['paragraph', 'bulleted_list_item', 'numbered_list_item'].includes(b.type))
        throw new Error('Unsupported rule.');
      if (text) lines.push(text);
      if (b.last_edited_time > date) date = b.last_edited_time;
    }
  }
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

export async function addReferences(db: Db, ctx: EngineeringContext) {
  const token = process.env.ENGINEERING_NOTION_TOKEN?.trim();
  const ids = [
    ...new Set(
      (process.env.ENGINEERING_NOTION_PAGE_IDS || '')
        .split(',')
        .map((v) => v.trim().replaceAll('-', '').toLowerCase())
        .filter(Boolean),
    ),
  ];
  const [preferences, pages] = await Promise.all([
    currentSalesRules(db, '').catch(() => null),
    token ? Promise.all(ids.slice(0, 4).map((id) => readTechnicalPage(id, token).catch(() => null))) : [],
  ]);
  if (preferences === null) ctx.warnings.push('Product preferences are unavailable. Confirm any substitutions.');
  if (preferences)
    ctx.sources.push({
      id: 'notion:preferences',
      kind: 'notion',
      title: 'Approved product preferences',
      text: preferences,
      leadOnly: true,
    });
  if (ids.length > 4 || Boolean(token) !== Boolean(ids.length) || pages.some((p) => !p))
    ctx.warnings.push('Some approved engineering references are unavailable. Check the Notion settings.');
  if (token) for (const page of pages) if (page) ctx.sources.push(page);
}
