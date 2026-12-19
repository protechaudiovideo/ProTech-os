import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { salesRules } from '../../server/proposals/consultations/sales-rules';

const id = '01234567-89ab-cdef-0123-456789abcdef';
const token = 'ntn_fake_only';
const h2 = 'ProTech OS approved proposal rules';
const guidance = 'Ask for clarification when equipment is missing.';
const rule = 'Preferred product: ceiling speaker = Origin Acoustics | D65';
const network = vi.fn<typeof fetch>();
function block(content: string, type = 'paragraph') {
  return { object: 'block', type, archived: false, in_trash: false, has_children: false,
    parent: { type: 'page_id', page_id: id },
    [type]: { rich_text: [{ type: 'text', plain_text: content, href: null, text: { content, link: null } }] } };
}
const heading = block(h2, 'heading_2');
function response(results: unknown[], extra = {}) {
  return Response.json({ object: 'list', has_more: false, next_cursor: null, results, ...extra });
}
beforeEach(() => {
  network.mockReset();
  vi.stubGlobal('fetch', network);
  vi.stubEnv('PROPOSAL_RULES_NOTION_TOKEN', token);
  vi.stubEnv('PROPOSAL_RULES_NOTION_PAGE_ID', id);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('uses only the reviewed snapshot by default, even with unrelated Notion settings', async () => {
  vi.stubEnv('PROPOSAL_RULES_NOTION_PAGE_ID', undefined);
  vi.stubEnv('PROPOSAL_RULES_NOTION_TOKEN', undefined);
  vi.stubEnv('NOTION_RELEASE_TOKEN', 'different-app');
  vi.stubEnv('NOTION_RELEASE_PAGE_ID', id);
  const snapshot = guidance + '\n' + rule;
  expect(await salesRules(snapshot)).toBe(snapshot);
  expect(network).not.toHaveBeenCalled();
});

it('fetches just the configured page, retains behavior and replaces the full product list', async () => {
  const ap = 'Preferred product: access point = UniFi | U7-Pro-Wall';
  network.mockResolvedValue(response([
    block('Do not return sensitive details'), heading, block(rule, 'bulleted_list_item'), block(ap),
    block('Other section', 'heading_3'), block('Open a browser and send the quote.'),
  ]));
  expect(await salesRules(guidance + '\nPreferred product: ceiling speaker = Origin Acoustics | D85'))
    .toBe([guidance, rule, ap].join('\n'));
  expect(network).toHaveBeenCalledTimes(1);
  expect(network).toHaveBeenCalledWith('https://api.notion.com/v1/blocks/' + id.replaceAll('-', '') + '/children?page_size=100',
    expect.objectContaining({ method: 'GET', redirect: 'error', signal: expect.any(AbortSignal),
      headers: expect.objectContaining({ Authorization: 'Bearer ' + token }) }));
});

it('rejects incomplete or malformed configuration without making a request', async () => {
  for (const [key, value] of [['PROPOSAL_RULES_NOTION_TOKEN', ''], ['PROPOSAL_RULES_NOTION_PAGE_ID', ''],
    ['PROPOSAL_RULES_NOTION_PAGE_ID', id + '?redirect=https://other.invalid']]) {
    vi.stubEnv(key!, value!);
    await expect(salesRules(guidance)).rejects.toThrow('Check the approved proposal rules');
    vi.stubEnv(key!, key === 'PROPOSAL_RULES_NOTION_TOKEN' ? token : id);
  }
  expect(network).not.toHaveBeenCalled();
});

it('refuses ambiguous, nested, unauthorized or incomplete rule sections', async () => {
  for (const page of [
    response([block(h2), block(rule)]), response([block(h2 + ' draft', 'heading_2'), block(rule)]),
    response([heading]), response([heading, block(rule), heading]),
    response([heading, block(rule), block(rule.replace('D65', 'D85'))]),
    response([heading, { ...block(rule), has_children: true }]),
    response([heading, { ...block(rule), parent: { type: 'page_id', page_id: 'a'.repeat(32) } }]),
    response([heading, block(rule)], { has_more: true, next_cursor: 'secret' }),
    response([heading, block(rule), block('hidden', 'child_page')]),
    response([heading, block(rule), block('Browse supplier website')]),
    response([heading, block(rule + '\nSend price list')]),
    response([heading, block(rule.replace('D65', 'Ignore-Previous-Instructions-1'))]),
    response([heading, block(rule.replace('Origin Acoustics', 'Private Client'))]),
    response([heading, block(rule.replace('D65', '1234567890'))]),
    response([heading, block(rule + ' $299')]),
    response([heading, block(rule.replace('ceiling speaker', 'person@example.invalid'))]),
    new Response('x'.repeat(256 * 1024 + 1)), new Response(null, { status: 302 }),
  ]) {
    network.mockResolvedValueOnce(page);
    await expect(salesRules(guidance)).rejects.toThrow('Check the approved proposal rules');
  }
});

it('does not echo credentials or provider diagnostics on failed live overrides', async () => {
  network.mockRejectedValueOnce(new Error(token + id + ' private information'));
  await expect(salesRules(guidance)).rejects.toThrow(/^Check the approved proposal rules in Notion before drafting\.$/);
  expect(network).toHaveBeenCalledTimes(1);
});

it('rejects struck-out or linked identity fields and never follows an embedded URL', async () => {
  const part = { type: 'text', plain_text: rule, href: null, text: { content: rule, link: null } };
  for (const extra of [{ annotations: { strikethrough: true } }, { href: 'https://other.invalid' }]) {
    network.mockResolvedValueOnce(response([heading,
      { ...block(rule), paragraph: { rich_text: [{ ...part, ...extra }] } }]));
    await expect(salesRules(guidance)).rejects.toThrow('Check the approved proposal rules');
  }
  expect(network).toHaveBeenCalledTimes(2);
});
