// GrokBot reads the business rules through the one MCP endpoint (SPN-034) instead of copies in its prompts.
// A core tool: tokens need the core:read scope. Field-role tokens get the scope-only sections.
import { z } from 'zod';
import { BUSINESS_RULE_KEYS } from '@shared/business-rules';
import { registerTool } from '../platform/mcp';
import { getBusinessRules, visibleRules } from './store';

registerTool({
  name: 'business_rules_get',
  prefix: 'business',
  module: 'core',
  access: 'read',
  description:
    'The current ProTech business rules: labor rates, payment terms, ship-to, PO naming, vendor routing, purchase approval, order timing, whole-charge rewards card threshold and who sees what. Always use these instead of rules remembered from Notion. Money values are in cents.',
  input: { section: z.enum(BUSINESS_RULE_KEYS as [string, ...string[]]).optional() },
  async handler({ section }, { db, principal }) {
    const rules = visibleRules(await getBusinessRules(db), principal);
    if (!section) return rules;
    const value = (rules as Record<string, unknown>)[section];
    if (value === undefined) throw new Error('This token cannot read that section.');
    return { [section]: value };
  },
});
