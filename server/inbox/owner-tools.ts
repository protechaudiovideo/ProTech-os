import { registerTool } from '../platform/mcp';
import {
  prepareInput,
  statusInput,
  receiptInput,
  prepareOwnerQuestion,
  ownerQuestionStatus,
  recordReadback,
} from './owner-questions';

const settings = {
  prefix: 'inbox',
  module: 'missioncontrol',
  strictInput: true,
  permitted: (p: import('../access/permissions').Principal) => p.isAdmin && p.via !== 'device',
};

registerTool({
  ...settings,
  name: 'inbox_owner_question',
  access: 'write',
  input: prepareInput,
  description:
    'Privately prepare one currently open Notion question for the configured company owner. Use the individual page ID and actual edit time. A project log requires a separate Notion page. Keep a stable heading and the full question in body. Use choices: [] for a typed reply. Never invent choices. No bulk imports, credentials or shared displays. Never substitute a thread ID. The signed-in owner answers in Inbox. Does not send, approve or reopen.',
  handler: prepareOwnerQuestion,
});
registerTool({
  ...settings,
  name: 'inbox_owner_status',
  access: 'read',
  input: statusInput,
  description:
    'Owner only. Read one private question by exact Notion page ID, retained revisions, saved decision and per-destination readbacks. Use followUp for current results. An old project receipt pointing to the question itself remains uncertain. A reported match does not complete a callback, payment or other requested work.',
  handler: ownerQuestionStatus,
});
registerTool({
  ...settings,
  name: 'inbox_owner_readback',
  access: 'write',
  input: receiptInput,
  description:
    'Owner only. Record one observed match, missing result or uncertainty after reading the destination for this exact saved decision. Register and project accept compact or hyphenated Notion IDs and require distinct pages. Match Linear and board IDs exactly. Supply original observation time and record revision or check reference. No downstream writes, automatic retries or verification.',
  handler: recordReadback,
});
