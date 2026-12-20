import { z } from 'zod';
import { registerTool } from '../platform/mcp';
import { agentSearchTypes, federatedSearch } from './search';

registerTool({
  name: 'core_search', module: 'core', access: 'read', strictInput: true,
  description: 'Search selected record types by literal name, contact, job number, tracking number, PO or barcode. Requires core:read and access to every requested module. Customer and job use CRM. Document and intake additionally require CRM. Up to six matches per type. Narrow the query when capped. Search proposals with proposals_workspace.',
  input: {
    query: z.string().trim().min(2).max(100).regex(/^[^\u0000-\u001f]+$/),
    types: z.array(z.enum(agentSearchTypes)).min(1).max(agentSearchTypes.length),
  },
  async handler({ query, types }, { db, principal }) {
    const { groups } = await federatedSearch(db, principal, query, types);
    return { query, groups };
  },
});
