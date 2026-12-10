import type { PackageStatus } from '@shared/schema/protrack';

export function isScanProtectedStatus(status: PackageStatus): boolean {
  return status === 'processed' || status === 'canceled';
}

export function shouldRefreshStoredPackage(pkg: {
  isArchived?: boolean | null;
  status: PackageStatus;
}): boolean {
  return !pkg.isArchived && !isScanProtectedStatus(pkg.status);
}

export function wasCancelledInScan(
  trackingNumber: string,
  cancelledOrders: ReadonlySet<string>,
): boolean {
  return cancelledOrders.has(trackingNumber);
}