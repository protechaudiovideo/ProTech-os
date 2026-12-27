// Run from the assembled candidate directory. The full server and browser suites
// still run independently on the pushed revision. This is the shorter release gate.
import { spawnSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';

const suites = {
  server: {
    required: [
      'auth', 'mcp-refresh', 'mcp-coverage', 'job-controls', 'partner-sync',
      'missioncontrol', 'missioncontrol-mcp', 'today-inbox',
    ].map(name => 'tests/server/' + name + '.test.ts'),
    match: /^(?:tests\/server|shared)\/.+\.test\.ts$/,
    database: 'protech_os_test',
    variable: 'TEST_DATABASE_URL',
  },
  phone: {
    required: ['inbox-decisions', 'missioncontrol', 'today'].map(name => 'tests/e2e/' + name + '.spec.ts'),
    match: /^tests\/e2e\/.+\.spec\.ts$/,
    database: 'protech_os_e2e',
    variable: 'E2E_DATABASE_URL',
  },
};

export function selectChecks(stage, manifest) {
  if (!Object.hasOwn(suites, stage)) throw new Error('Expected server or phone.');
  if (manifest && !manifest.endsWith('\0')) throw new Error('Incomplete candidate file list.');
  const { required, match } = suites[stage];
  const files = new Set(required);
  for (const path of manifest.split('\0')) {
    if (!match.test(path)) continue;
    if (!/^[\w./-]+$/.test(path) || path.split('/').includes('..')) throw new Error('Unsupported test path.');
    files.add(path);
  }
  return [...files];
}

export function checkTarget(stage, env) {
  const { variable, database } = suites[stage];
  const url = URL.parse(env[variable]);
  if (!url || !['postgres:', 'postgresql:'].includes(url.protocol) || url.hostname !== '127.0.0.1'
    || url.pathname !== '/' + database || url.search || url.hash) {
    throw new Error(variable + ' must point to the isolated loopback database ' + database);
  }
}

if (process.argv[1] === import.meta.filename) {
  const [, , stage, manifest] = process.argv;
  const files = selectChecks(stage, readFileSync(manifest, 'utf8'));
  checkTarget(stage, process.env);
  // Both runners can succeed when just one of several supplied paths exists.
  for (const file of files) {
    if (!statSync(file).isFile()) throw new Error('Missing required test ' + file);
  }
  const args = stage === 'server'
    ? ['test', '--', ...files]
    : ['run', 'test:e2e', '--', '--project=phone', '--trace', 'off', ...files.map(file => file.replaceAll('.', '\\.') + '$')];
  const result = spawnSync('npm', args, {
    stdio: 'inherit',
    env: { ...process.env, OUTBOUND_ENABLED: 'false' },
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}
