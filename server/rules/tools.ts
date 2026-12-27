// GrokBot reads the business rules through the one MCP endpoint (SPN-034) instead of copies in its prompts.
// A core tool: tokens need the core:read scope. Field-role tokens get the scope-only sections.
import { z } from 'zod';
import { BUSINESS_RULE_KEYS } from '@shared/business-rules';
import { registerTool } from '../platform/mcp';
import { taskSourceInput, taskSources } from './task-sources';
import { getBusinessRules, visibleRules } from './store';

registerTool({
  name: 'business_rules_get',
  prefix: 'business',
  module: 'core',
  access: 'read',
  description:
    'The current ProTech business rules: labor rates, payment terms, ship-to, PO naming, vendor routing, purchase approval, order timing, whole-charge rewards card threshold and who sees what. These are current software settings. For policy, verify the applicable owner decision and signed terms. Settings alone never authorize an action. Money values are in cents. For new change orders use laborRates.changeOrderTechnicianCents per technician hour up to changeOrderTechnicianCap simultaneous technicians. changeOrderPerTechCents is a service and legacy fallback.',
  input: { section: z.enum(BUSINESS_RULE_KEYS as [string, ...string[]]).optional() },
  async handler({ section }, { db, principal }) {
    const rules = visibleRules(await getBusinessRules(db), principal);
    if (!section) return rules;
    const value = (rules as Record<string, unknown>)[section];
    if (value === undefined) throw new Error('This token cannot read that section.');
    return { [section]: value };
  },
});

registerTool({
  name: 'business_task_sources',
  prefix: 'business',
  module: 'core',
  access: 'read',
  permitted: principal => principal.isAdmin && principal.via !== 'device',
  description: 'Locate the relevant ProTech Notion procedures, S-number redirects, exceptions to check and live software settings for one task. For change_order, compare the field and office units before quoting. Admin only. Use the caller’s existing Notion access to verify the source. No private decisions, policy text, approval, delivery or action.',
  strictInput: true,
  input: taskSourceInput,
  handler: (args, { db }) => taskSources(db, args),
});
