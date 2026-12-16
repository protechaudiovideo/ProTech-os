// Automations (Ben, Dec 13; docs/features/automations.md, AUT-xxx): ProTech OS is the brain and the clock. Importing
// this module registers the rules' listeners (proposal accepted, order approved) and their scheduled runs.
import './acceptance';
import './grokbot';
import './grokbot-returns';
import './jobs';

export { automationsRoutes } from './routes';
