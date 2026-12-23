import { createHash } from 'node:crypto';
import { z } from 'zod';
import { procedureTitles, type ProcedureTopic } from '@shared/handbook';
import type { Db } from '../db';
import { matchingEngineeringPage } from '../engineering/notion';
import { notionPageReader } from '../platform/notion-reader';
import { matchingRulesPage } from '../proposals/consultations/settings';
import { safeText } from './content';

// Current PM handoff, purchasing rules and My Day references. Never accept a URL,
// page, token or proposed text from a caller. Never traverse other Notion pages.
const pages: Record<ProcedureTopic, string> = {
  kickoff: '3f7ef63881a681d98a49e9ba2304c37a',
  equipment: '419ef63881a6812ab3a1db6e5102ba94',
  daily_report: '43cef63881a681f1a1d9cab82643ebc7',
};
const normalized = (id: string) => id.replaceAll('-', '').toLowerCase();
const date = z.iso.datetime({ offset: true });
const active = { archived: z.literal(false).optional(), in_trash: z.literal(false), last_edited_time: date };
const metadata = z.object({ object: z.literal('page'), id: z.string(), ...active });
const block = z.object({
  ...active, object: z.literal('block'), id: z.string(), type: z.string(), has_children: z.boolean(),
  parent: z.object({ type: z.literal('page_id'), page_id: z.string() }),
}).passthrough();
const batch = z.object({
  object: z.literal('list'), results: z.array(block).max(100), has_more: z.boolean(), next_cursor: z.string().min(1).max(256).nullable(),
});
const text = z.object({ rich_text: z.array(z.object({
  type: z.literal('text'), plain_text: z.string(), href: z.null(), text: z.object({ content: z.string(), link: z.null() }),
  annotations: z.object({ strikethrough: z.literal(false) }),
})).max(100) });
const restricted = /(?:https?:\/\/|www\.|\S+@\S+\.\S+|\b(?:credentials?|password|passcode|authorization|api[ _-]?key|secret|token|bearer|[a-f\d]{32})\b|(?:\d[\s.()+-]*){10}|[\u0000-\u0008\u000b-\u001f\u202a-\u202e\u2066-\u2069])/i;
type Candidate = { steps: string[]; revision: string; editedAt: string };
export type Source = { candidate: Candidate } | { status: 'missing' | 'unapproved' | 'stale'; reason: string };

const unsafe = { status: 'unapproved', reason: 'The handbook section needs a check for conflicting or unsupported content.' } as const;

// Only one plain-text section at the page root. Reject ambiguous boundaries,
// hidden children, links and partial reads instead of returning selected fragments.
function extract(topic: ProcedureTopic, editedAt: string, blocks: z.infer<typeof block>[]): Source {
  const heading = 'ProTech OS · ' + procedureTitles[topic];
  const steps: string[] = [];
  const evidence: string[][] = [];
  let found = false;
  let inside = false;
  for (const b of blocks) {
    const isHeading = b.type.startsWith('heading_');
    if (!inside && !isHeading) continue;
    const line = text.safeParse(b[b.type]);
    if (!line.success || line.data.rich_text.some(t => t.plain_text !== t.text.content)) return unsafe;
    const value = line.data.rich_text.map(t => t.plain_text).join('').trim();
    if (isHeading) {
      if (inside && !['heading_1', 'heading_2'].includes(b.type)) return unsafe;
      inside = b.type === 'heading_2' && value === heading;
      if (!inside) continue;
      if (found || b.has_children) return unsafe;
      found = true;
    } else {
      if (b.has_children || !['paragraph', 'bulleted_list_item', 'numbered_list_item'].includes(b.type)) return unsafe;
      if (value) steps.push(value);
    }
    evidence.push([b.id, b.type, b.last_edited_time, value]);
  }
  if (!found || !steps.length) return { status: 'missing', reason: 'The handbook section is missing or empty.' };
  const body = steps.join('\n');
  if (steps.length > 50 || body.length > 6000 || !safeText(body) || restricted.test(body)) return unsafe;
  const revision = createHash('sha256').update(JSON.stringify([topic, pages[topic], editedAt, evidence])).digest('hex');
  return { candidate: { steps, revision, editedAt } };
}

export async function currentProcedure(db: Db, topic: ProcedureTopic): Promise<Source> {
  const token = process.env.HANDBOOK_NOTION_TOKEN?.trim();
  const pageId = pages[topic];
  try {
    const reader = token ? notionPageReader(pageId, token) : matchingEngineeringPage(pageId) ?? await matchingRulesPage(db, pageId);
    if (!reader) return { status: 'missing', reason: 'No read-only connection covers this handbook page.' };
    const checkPage = async () => {
      const page = metadata.parse(await reader.metadata());
      if (normalized(page.id) !== pageId) throw new Error('Unexpected page');
      return page.last_edited_time;
    };
    const editedAt = await checkPage();
    const blocks: z.infer<typeof block>[] = [];
    const cursors = new Set<string>();
    const ids = new Set<string>();
    let cursor: string | null = null;
    for (;;) {
      const page = batch.parse(await reader.children(cursor));
      for (const b of page.results) {
        if (normalized(b.parent.page_id) !== pageId || ids.has(b.id)) return unsafe;
        ids.add(b.id);
        blocks.push(b);
      }
      if (!page.has_more && page.next_cursor === null) break;
      cursor = page.next_cursor;
      if (!page.has_more || !cursor || cursors.has(cursor) || cursors.size >= 5) return unsafe;
      cursors.add(cursor);
    }
    if (await checkPage() !== editedAt) return { status: 'stale', reason: 'The handbook changed while it was being read. Check again.' };
    return extract(topic, editedAt, blocks);
  } catch {
    // Never echo provider text, credential fragments or partial procedure bodies.
    return { status: 'missing', reason: 'The handbook page could not be verified. Check the connection and page access.' };
  }
}
