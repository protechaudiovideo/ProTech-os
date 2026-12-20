import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { reviewRoutes, routesIn } from './mcp-coverage';
import existing from './mcp-existing-routes.json';

// Load the real registration side effects without starting a listener, a job or a DB session.
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = 'postgres://127.0.0.1:1/mcp_check';
await import('../server/app');
const { isRegisteredTool } = await import('../server/platform/mcp');
const baseline: Record<string, string[]> = existing;
const errors: string[] = [];
let count = 0;
for (const name of readdirSync('server', { recursive: true, encoding: 'utf8' }).sort()) {
  if (!name.endsWith('.ts')) continue;
  const file = join('server', name).replaceAll('\\', '/');
  const source = readFileSync(file, 'utf8');
  if (!/\.(?:get|post|put|patch|delete|all|head|options)\s*\(/.test(source)) continue;
  const routes = routesIn(file, source);
  count += routes.length;
  for (const error of reviewRoutes(routes, baseline[file] ?? [], isRegisteredTool)) errors.push(file + ':' + error);
}
if (errors.length) {
  console.error(errors.join('\n'));
  console.error('Add // @mcp tool_name or // @mcp skip <reason> above each new route. See docs/mcp.md.');
  process.exitCode = 1;
} else {
  console.log('MCP review check passed for ' + count + ' route declarations.');
}
