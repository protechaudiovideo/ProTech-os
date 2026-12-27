import { and, eq, inArray, like, or, sql } from 'drizzle-orm';
import { auditLogs, packageStatusEnum, type AuditAction, type AuditLog, type Package } from '@shared/schema/protrack';

// Machine-written detail strings contain only allowlisted terms, never request values.
// Older entries retain only action/entity, so don't claim to know fields or photo counts.
const verbs: Partial<Record<AuditAction, string>> = {
  create: 'Created', update: 'Updated', delete: 'Deleted', rename: 'Renamed',
};
const objects: Record<string, string> = {
  package: 'package', label: 'label', settings: 'notification and photo settings',
  email_settings: 'email scan schedule', unassigned_photo: 'unassigned photo',
};
const labels: Partial<Record<AuditAction, string>> = {
  process: 'Processed package', cancel: 'Canceled order', restore: 'Restored package',
  archive: 'Marked as picked up', edit_status: 'Changed package status',
  add_photo: 'Assigned photo to package', remove_photo: 'Removed photo from package',
  add_label: 'Assigned package label', remove_label: 'Removed package label',
  refresh: 'Requested tracking refresh', email_scan: 'Requested email scan',
  edit_tracking: 'Edited tracking', edit_location: 'Changed storage location', unarchive: 'Unarchived package',
  bulk_archive: 'Archived packages', bulk_unarchive: 'Unarchived packages',
  bulk_delete: 'Deleted packages', bulk_process: 'Processed packages',
  gmail_connect: 'Connected Gmail', gmail_disconnect: 'Disconnected Gmail',
  settings_update: 'Updated settings', login: 'Signed in',
};
const fields = {
  name: 'name', description: 'notes', carrier: 'carrier', trackingNumber: 'tracking number',
  deliveryLocation: 'delivery location', poNumber: 'P.O. number', color: 'color',
};

export function operation(action: AuditAction, entityType: string) {
  if (entityType === 'unassigned_photo' && action === 'remove_photo') return 'Deleted unassigned photo';
  return labels[action] ?? [verbs[action] ?? 'Changed', objects[entityType] ?? 'record'].join(' ');
}

export function editedFields(changes: object) {
  const edited = Object.entries(fields).filter(([key]) => Object.hasOwn(changes, key)).map(([, label]) => label);
  return edited.length ? ' (' + edited.join(', ') + ')' : '';
}

// The count is the returned database row's snapshot, never the current photo collection.
// Keep historical details readable and avoid interpreting numbers in names as evidence.
export function atHandoff(pkg: Pick<Package, 'photos'>, detail: string) {
  return '[photos=' + (pkg.photos?.length ?? 0) + '] ' + detail;
}

// Commas are common in item names. Each line in a bulk action is one package.
export function bulkDetails<T extends { name: string; trackingNumber: string }>(rows: T[], extra?: (row: T) => string) {
  return rows.map(row => [row.name, row.trackingNumber, ...(extra ? [extra(row)] : [])]
    .map(value => value.replace(/[\r\n|]+/g, ' ')).join('|')).join('\n');
}

export function activityInfo(log: Pick<AuditLog, 'action' | 'entityType' | 'details'>) {
  const raw = log.details ?? '';
  const snapshot = raw.match(/^\[photos=(\d+)\] /);
  const detail = raw.slice(snapshot?.[0].length ?? 0);
  const legacy = detail === 'MCP operation';
  const mcp = legacy || detail.startsWith('MCP: ');
  const body = mcp ? detail.slice(5) : detail;
  const isReturn = log.action === 'update' && log.entityType === 'package'
    ? /^Marked as a return(?::|$)/.test(body) ? true : /^No longer a return(?::|$)/.test(body) ? false : null
    : null;
  const summary = isReturn === true ? 'Marked as a return' : isReturn === false ? 'No longer a return'
    : operation(log.action, log.entityType);
  // Reconstruct only allowlisted terms for MCP. Never echo app detail text to a token.
  const changed = mcp && body.startsWith(summary + ' (') && body.endsWith(')')
    ? body.slice(summary.length + 2, -1).split(', ').filter(f => Object.values(fields).includes(f)) : [];
  const newStatus = packageStatusEnum.find(status => mcp && body === 'Marked as ' + status.replaceAll('_', ' '));
  return {
    source: mcp ? 'mcp' : 'app',
    photoCount: snapshot ? Number(snapshot[1]) : null, isReturn,
    operation: newStatus ? 'Marked as ' + newStatus.replaceAll('_', ' ') : summary,
    changedFields: changed,
    details: legacy || isReturn !== null ? summary : body || null,
  };
}

// Filters apply before LIMIT so the newest scan burst can't hide older technician work.
export function activityFilter(actions: string[]) {
  const plain = actions.filter(a => !['mcp', 'mark_return', 'undo_return'].includes(a));
  const detail = sql<string>`regexp_replace(${auditLogs.details}, '^\\[photos=[0-9]+\\] ', '')`;
  const returns = (phrase: string) => and(eq(auditLogs.action, 'update'), eq(auditLogs.entityType, 'package'),
    or(eq(detail, 'MCP: ' + phrase), like(detail, phrase + ':%')));
  return or(
    plain.length ? inArray(auditLogs.action, plain as AuditAction[]) : undefined,
    actions.includes('mcp') ? or(eq(detail, 'MCP operation'), like(detail, 'MCP: %')) : undefined,
    actions.includes('mark_return') ? returns('Marked as a return') : undefined,
    actions.includes('undo_return') ? returns('No longer a return') : undefined,
  );
}
