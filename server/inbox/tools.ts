// MCP tools for the approvals inbox (TOD-017): GrokBot posts questions instead of re-asking in chat; the app removes
// repeats (same dedupe key → the existing item, whatever its status). Under the Mission Control permission and token
// scopes (missioncontrol:read / missioncontrol:write). A bot can answer a plain decision or action item (e.g. Ben
// answered in the Grok chat) but never an approval.
import { z } from 'zod';
import { inboxPostInput, INBOX_STATUSES } from '@shared/inbox';
import { registerTool } from '../platform/mcp';
import { notFound } from '../lib/http';
import { actorFrom, answerInboxItem, getInboxItem, listInbox, postInboxItem } from './store';

registerTool({
  name: 'inbox_post',
  module: 'missioncontrol',
  prefix: 'inbox',
  access: 'write',
  description:
    'Post a decision, approval or action item to Ben\'s ProTech OS inbox. Write the title and body in plain language with no internal codes. ' +
    'dedupeKey must be stable for the same question (e.g. "grok:smith-theater:install-date"): posting the same key again returns the existing item ' +
    '(created=false) and never asks twice, even after it was answered. Types: decision, purchase_approval, change_order_send, client_message_send, payment_run, action_item.',
  input: inboxPostInput.shape,
  async handler(args, { db, principal }) {
    const { item, created } = await postInboxItem(db, { ...args, source: args.source ?? 'bot', createdBy: actorFrom(principal) });
    return { created, item: await getInboxItem(db, item.id) };
  },
});

registerTool({
  name: 'inbox_list',
  module: 'missioncontrol',
  prefix: 'inbox',
  access: 'read',
  description: 'List open inbox items by client, oldest first, or include settled items (answered, approved, declined, paid, expired). A deposit check that expired after submission or payment is not an invoice approval.',
  input: {
    status: z.enum(['open', 'settled', 'all']).optional(),
    type: z.string().max(50).optional(),
    limit: z.number().int().min(1).max(200).optional(),
  },
  async handler(args, { db }) {
    return listInbox(db, { status: args.status ?? 'open', type: args.type, limit: args.limit ?? 50 });
  },
});

registerTool({
  name: 'inbox_get',
  module: 'missioncontrol',
  prefix: 'inbox',
  access: 'read',
  description: 'One inbox item with its status and, once settled, Ben\'s answer.',
  input: { id: z.string().uuid() },
  async handler(args, { db }) {
    const item = await getInboxItem(db, args.id);
    if (!item) throw notFound('That inbox item does not exist.');
    return item;
  },
});

registerTool({
  name: 'inbox_answer',
  module: 'missioncontrol',
  prefix: 'inbox',
  access: 'write',
  description:
    'Record the answer to an open decision or action item (for example when Ben answered in the Grok chat). Estimate reviews and approvals (purchase, change order, client message, payment run) can only be answered by a person in ProTech OS and are refused. ' +
    `A settled item is returned unchanged (already=true). Statuses: ${INBOX_STATUSES.join(', ')}.`,
  input: { id: z.string().uuid(), answer: z.string().trim().min(1).max(5000) },
  async handler(args, { db, principal }) {
    const { already } = await answerInboxItem(db, args.id, { answer: args.answer }, actorFrom(principal), { viaTool: true });
    return { already, item: await getInboxItem(db, args.id) };
  },
});
