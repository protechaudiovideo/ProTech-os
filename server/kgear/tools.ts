// The KGEAR app's two API helpers that its page never used (/match and /recommend, KGR-011/012) are kept
// for GrokBot as agent tools on the one ProTech OS MCP endpoint (open question 5, default: keep). Both are
// read-only: they need the kgear:read scope and KGEAR "view" for the token's user. Same rules, answers and
// error messages as the HTTP endpoints.
import { z } from 'zod';
import { registerTool } from '../platform/mcp';
import { amplifiers, applicationTypeOrder, speakers } from './engine';
import { matchFor, recommendFor } from './routes';

const ampIds = amplifiers.map((a) => a.id).join(', ');
const speakerIds = speakers.map((s) => s.id).join(', ');
const appTypes = applicationTypeOrder.join(', ');

registerTool({
  name: 'kgear_match',
  module: 'kgear',
  access: 'read',
  description:
    `KGEAR Calculator: how one KGEAR amplifier drives one KGEAR speaker for an application type — for each impedance setting, the most speakers per channel, the recommended number, power per speaker and its share of the speaker's rating, and the status (optimal / not-full-power / not-recommended). ` +
    `Amplifiers: ${ampIds}. Speakers: ${speakerIds}. Application types: ${appTypes} (default bar-restaurant).`,
  input: {
    ampId: z.string().describe('Amplifier id, e.g. ga41'),
    speakerId: z.string().describe('Speaker id, e.g. gh8'),
    appType: z.string().optional().describe('Application type; unknown values mean bar-restaurant'),
  },
  async handler(args) {
    return matchFor(args);
  },
});

registerTool({
  name: 'kgear_recommend',
  module: 'kgear',
  access: 'read',
  description:
    `KGEAR Calculator: every KGEAR amplifier for a number of one speaker model, best first — its best impedance setting, channels needed and amplifiers needed. ` +
    `Speakers: ${speakerIds}. Application types: ${appTypes} (default bar-restaurant).`,
  input: {
    speakerId: z.string().describe('Speaker id, e.g. gc6'),
    count: z.union([z.number(), z.string()]).describe('How many of that speaker (a positive whole number)'),
    appType: z.string().optional().describe('Application type; unknown values mean bar-restaurant'),
  },
  async handler(args) {
    return recommendFor({ ...args, count: String(args.count) });
  },
});
