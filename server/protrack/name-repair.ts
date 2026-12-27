import { and, eq, inArray, sql } from 'drizzle-orm';
import { auditLogs, packages, type Package, type User } from '@shared/schema/protrack';
import { db } from './db';
import { storage } from './storage';
import { getGmailClientForUser, sealToken, type ExtractedPackage } from './gmail';
import { lookupNames } from './name-mail';
import { needsItemName, productLabel, shipmentKey, type Shipment, type Suggestion } from './shipment-name';

// Protect edits made during the Gmail lookup. No status transitions or alerts.
export async function applyName(actor: string, row: Package, suggestion: Suggestion, source: "scan" | "mcp" = "scan") {
  return db.transaction(async tx => {
    const [saved] = await tx.update(packages).set({ name: suggestion.name, lastUpdated: new Date() }).where(and(
      eq(packages.id, row.id), eq(packages.trackingNumber, row.trackingNumber),
      sql`${packages.name} is not distinct from ${row.name}`,
      sql`${packages.nameManuallyEdited} is not true`, eq(packages.isReturn, false),
      sql`${packages.amazonShipmentHash} is not distinct from ${row.amazonShipmentHash}`,
      sql`${packages.amazonOrderRef} is not distinct from ${row.amazonOrderRef}`,
      sql`${packages.amazonPackageRef} is not distinct from ${row.amazonPackageRef}`,
    )).returning({ id: packages.id });
    if (!saved) return false;
    await tx.insert(auditLogs).values({ userId: actor, entityId: saved.id, entityType: 'package',
      action: 'rename', details: (source === 'mcp' ? 'MCP: ' : '') + 'Product name matched by ' + suggestion.source });
    return true;
  });
}

async function suggestions(user: User, rows: Shipment[], timeout: number) {
  const signal = AbortSignal.timeout(timeout);
  const client = await getGmailClientForUser(user, signal);
  const result = await lookupNames(client.gmail, rows, signal);
  if (client.newTokens) await storage.updateUserGmailTokens(user.id, {
    gmailAccessToken: sealToken(client.newTokens.accessToken), gmailTokenExpiry: client.newTokens.expiry,
  });
  return result;
}

type Request = { id: string; expectedName?: string | null; proposedName?: string };

// Preview first. Apply only if a fresh lookup produces the same result.
export async function reconcileNames(user: User, requests: Request[]) {
  const rows = await db.select().from(packages).where(inArray(packages.id, requests.map(r => r.id)));
  const eligible = rows.filter(p => !p.nameManuallyEdited && !p.isReturn && shipmentKey(p));
  const found = eligible.length ? await suggestions(user, eligible, 40_000) : [];
  return Promise.all(requests.map(async request => {
    const { id } = request;
    const row = rows.find(r => r.id === id);
    if (!row) return { id, state: 'missing' };
    if (row.nameManuallyEdited || row.isReturn) return { id, state: row.isReturn ? 'return' : 'manual' };
    const match = found[eligible.indexOf(row)];
    if (!match || match.name === row.name) return { id, state: match ? 'current' : 'unresolved' };
    if (!request.proposedName) return { id, state: 'preview', currentName: row.name, proposedName: match.name, source: match.source };
    const ok = request.expectedName === row.name && request.proposedName === match.name && await applyName(user.id, row, match, 'mcp');
    return { id, state: ok ? 'updated' : 'changed' };
  }));
}

// Resolve new shipments before creating cards/alerts. Revisit weak existing
// names on later scans, even when an invoice arrives after delivery.
export async function enrichScanNames(user: User, incoming: ExtractedPackage[], timeout: number) {
  const stored = (await storage.getActivePackages()).filter(p => !p.isArchived && p.status !== 'canceled');
  const existing = new Map(stored.map(p => [p.trackingNumber, p]));
  const fresh = new Map<string, ExtractedPackage>();
  for (const pkg of incoming) {
    if (pkg.itemName && !pkg.amazonOrderRef) pkg.itemName = productLabel(pkg.itemName);
    if (!existing.has(pkg.trackingNumber) && shipmentKey(pkg) && !pkg.amazonReport &&
        (!pkg.amazonOrderRef || needsItemName(pkg.itemName))) fresh.set(pkg.trackingNumber, pkg);
  }
  const weak = stored.filter(p => p.userId === user.id && !p.nameManuallyEdited && needsItemName(p.name) && shipmentKey(p));
  const cadence = user.emailScanInterval;
  const minutes = cadence === 'daily' ? 1440 : cadence === '6hours' ? 360 : cadence === '1hour' ? 60 : cadence === '30min' ? 30 : 15;
  const start = Math.floor(Date.now() / (minutes * 60_000)) % (weak.length || 1);
  const targets = [...fresh.values()].slice(0, 6);
  const revisit = weak.slice(start).concat(weak.slice(0, start)).slice(0, 8 - targets.length);
  if (!targets.length && !revisit.length) return;
  const matches = await suggestions(user, [...targets, ...revisit], timeout);
  for (const p of incoming) {
    const target = fresh.get(p.trackingNumber);
    const match = target && matches[targets.indexOf(target)];
    if (match && (!p.amazonOrderRef || needsItemName(p.itemName)) &&
        (!p.itemName?.includes(' + ') || match.name.includes(' + '))) p.itemName = match.name;
  }
  for (const [i, row] of revisit.entries()) {
    const match = matches[targets.length + i];
    if (!match || match.name === row.name || needsItemName(match.name)) continue;
    if (row.name?.match(/ \+ |, |\+\d+ more/) && !match.name.includes(' + ')) continue;
    await applyName(user.id, row, match);
  }
}
