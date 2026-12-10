// Ported unchanged from the Replit app's server/package-reconciliation.test.ts (node:test → vitest; imports point at server/protrack/).
import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  isScanProtectedStatus,
  shouldRefreshStoredPackage,
  wasCancelledInScan,
} from '../../../server/protrack/package-reconciliation';

test('canceled and processed packages are protected from scan updates', () => {
  assert.equal(isScanProtectedStatus('canceled'), true);
  assert.equal(isScanProtectedStatus('processed'), true);
  assert.equal(isScanProtectedStatus('delivered'), false);
});

test('scheduled carrier refresh excludes canceled packages', () => {
  assert.equal(shouldRefreshStoredPackage({ status: 'canceled', isArchived: false }), false);
  assert.equal(shouldRefreshStoredPackage({ status: 'in_transit', isArchived: false }), true);
  assert.equal(shouldRefreshStoredPackage({ status: 'in_transit', isArchived: true }), false);
});

test('a cancellation found in the same scan prevents package recreation', () => {
  const cancelledOrders = new Set(['111-2222222-3333333']);
  assert.equal(wasCancelledInScan('111-2222222-3333333', cancelledOrders), true);
  assert.equal(wasCancelledInScan('1Z9999999999999999', cancelledOrders), false);
});