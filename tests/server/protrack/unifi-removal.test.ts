// Ported from the Replit app's server/unifi-removal.test.ts (node:test → vitest), on ProTech OS's file layout:
// the scanner (server/protrack/gmail.ts) never calls the retired UniFi automation, the routes still answer 410 for
// /api/unifi, and the ProTrack screens have no UniFi cards. (Also ported: scheduler-runner.test.ts's overlap and
// cadence cases now run against the database lock in tests/server/protrack-module.test.ts, "One scan service, one
// lock, the email-check job", because the in-memory CadencedTaskRunner is replaced, audit A-TRK-07.)
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'vitest';

test('runtime scan and UI cannot invoke retired UniFi automation', () => {
  const gmail = readFileSync('server/protrack/gmail.ts', 'utf8');
  assert.doesNotMatch(gmail, /fetchUniFiTrackingForUser|ensureUniFiCookieHeader|email-unifi-tracking|fetchUbiquitiTrackingNumbers/);
  const routes = readFileSync('server/protrack/routes.ts', 'utf8');
  assert.match(routes, /app\.use\('\/api\/unifi'/);
  assert.match(routes, /res\.status\(410\)/);
  assert.doesNotMatch(routes, /enableUniFiAutomation|testUniFiAutomaticConnection/);
  for (const path of ['client/src/pages/protrack-app/ProtrackApp.tsx', 'client/src/pages/protrack-app/pages/settings.tsx']) {
    assert.doesNotMatch(readFileSync(path, 'utf8'), /UnifiConnectionCard|UnifiReconnectBanner/);
  }
  assert.equal(readdirSync('server/protrack').some(file => /^unifi-.*(?<!test)\.ts$/.test(file)), false);
});
