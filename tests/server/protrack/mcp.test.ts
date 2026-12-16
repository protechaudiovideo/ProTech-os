// Ported from the Replit app's server/mcp.test.ts (node:test → vitest), for the parts ProTech OS keeps: the
// business guards, the archive operation blocking before any write, and the recursive output redaction.
// Dropped, and why: the ptmcp_ credential tests (entropy, hashing, expiry, revocation, issuing-admin checks, exact
// scopes), the HTTP harness (405 on GET/DELETE, Host/Origin checks, credential-looking bodies) and the in-memory
// rate limiter — ProTech OS bot tokens and its one /mcp endpoint replace them (tests/server/platform.test.ts and
// the protrack-module tests "Tools on the one ProTech OS MCP endpoint"); the self/last-admin user guards — the
// user-administration tools are not carried over (ProTech OS Admin → Users). mcp.database.test.ts (opt-in
// credential lifecycle on a dev database) is dropped for the same reason.
import assert from 'node:assert/strict';
import { afterEach, test } from 'vitest';
import { assertPackageTransition } from '../../../server/protrack/transitions';
import { assertLifecycleExit, operateProtrack, photoReference, safeOutput } from '../../../server/protrack/tools';
import { storage } from '../../../server/protrack/storage';

const saved = { getPackage: storage.getPackage, getAppSettings: storage.getAppSettings, updatePackage: storage.updatePackage };
afterEach(() => Object.assign(storage, saved));

test('business photo/location guards', () => {
  assert.throws(() => assertPackageTransition({ photos: [] }, 'picked_up', undefined, false), /photo/);
  assert.throws(() => assertPackageTransition({ photos: [] }, 'processed', 'locker', true), /photo/);
  assert.throws(() => assertPackageTransition({ photos: ['existing'] }, 'processed', '__custom', false), /Location required/);
  assert.doesNotThrow(() => assertPackageTransition({ photos: [] }, 'processed', 'locker', false));
  assert.throws(() => assertLifecycleExit({ status: 'canceled', isArchived: false }, 'processed', false), /restore_package/);
  assert.throws(() => assertLifecycleExit({ status: 'canceled', isArchived: false }, 'picked_up', false), /restore_package/);
  assert.throws(() => assertLifecycleExit({ status: 'processed', isArchived: false }, 'pending', false), /restore_package/);
  assert.throws(() => assertLifecycleExit({ status: 'picked_up', isArchived: true }, 'delivered', false), /restore_package/);
  assert.doesNotThrow(() => assertLifecycleExit({ status: 'processed', isArchived: false }, 'picked_up', false));
  assert.doesNotThrow(() => assertLifecycleExit({ status: 'canceled', isArchived: false }, 'pending', true));
  const reference = photoReference('fixture', '/objects/test-photo');
  assert.match(reference, /^[a-f0-9]{64}$/);
  assert.notEqual(reference, photoReference('other', '/objects/test-photo'));
  assert.ok(!reference.includes('/objects/'));
});

test('actual archive operation blocks before any write or notification when photo missing', async () => {
  let writes = 0;
  storage.getPackage = async () => ({ id: 'fixture', photos: [], status: 'delivered' } as any);
  storage.getAppSettings = async () => ({ photoRequiredForProcessing: true } as any);
  storage.updatePackage = async () => { writes++; throw new Error('must not write'); };
  await assert.rejects(operateProtrack('archive_package', { id: 'fixture' }, 'fixture-user'), /PHOTOS_REQUIRED/);
  assert.equal(writes, 0);
});

test('recursive redaction strips provider/session/auth fields and sensitive URLs', () => {
  const result = safeOutput({ passwordHash: 'hidden', gmailRefreshToken: 'hidden', amazonSessionCookies: 'hidden', nested: { name: 'https://example.com/?secret=hidden', emailSubject: 'hidden', authorization: 'hidden' }, count: 2 });
  assert.doesNotMatch(JSON.stringify(result), /hidden/);
  assert.equal(result.count, 2);
});
