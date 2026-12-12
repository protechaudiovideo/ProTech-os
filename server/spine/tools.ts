// GrokBot tools for the job spine (SPN-011, SPN-023): read a job's summary and search the shared catalog.
import { z } from 'zod';
import { registerTool } from '../platform/mcp';
import { getJobSummary } from './summary';
import { searchCatalog } from './catalog';

registerTool({
  name: 'crm_get_job_summary', module: 'crm', access: 'read',
  description: 'One job (a D-Tools/CRM project): customer, address, stage, and what is attached to it in each module (equipment lines, racks, time entries, packages, Sign documents, intakes, proposals, calculator designs).',
  input: { jobId: z.string().uuid().describe('The CRM project id (crm_get_customer lists them)') },
  async handler({ jobId }, { db }) {
    const s = await getJobSummary(db, jobId);
    if (!s) throw new Error('Job not found.');
    return s;
  },
});

registerTool({
  name: 'crm_search_catalog', module: 'crm', access: 'read',
  description: 'Search the shared product catalog (from D-Tools) with rack fields: rack units, depth, width, watts, weight, PoE budget/draw, network ports, outlets, heat. MSRP only, never dealer cost. Set rackOnly for rack-mountable products.',
  input: { query: z.string().max(100).optional(), rackOnly: z.boolean().optional(), page: z.number().int().min(1).max(100).optional() },
  async handler({ query, rackOnly, page }, { db }) {
    return searchCatalog(db, { q: query, rackOnly, page, pageSize: 25 });
  },
});
