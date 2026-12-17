// ProTrack email scan: one reconciliation service for every scan (audit A-TRK-06), behind one database lock per
// mailbox (audit A-TRK-07), plus the carrier refresh that follows a scheduled scan.
//
// The app had two copies of the reconciliation, with different rules (feature TRK-086 vs TRK-087, open question 2):
// the "Scan now"/dashboard path in server/routes.ts and the background path in server/scheduler.ts. ProTech OS keeps
// one, used by the Scan now button, the dashboard sync, the scheduled job and the bot's scan_email tool:
//  - new packages are created as the app's manual scan did (UPS/FedEx checked with the carrier at once, already
//    delivered ones archived, tracking events, the ADI label, a "New Package Added" notification);
//  - existing packages get every update either path made (P.O. fill/repair, better names, ETA, Amazon status and
//    the background path's forward-only email status for other vendors, which respects picked up);
//  - processed and canceled packages are never touched by a scan.
// The reconciliation body below is the app's own code (routes.ts POST /api/email/scan), moved here unchanged except
// that notifications are awaited (a serverless function may stop once it has answered).
//
// Lock (A-TRK-07): a lease row per user in protrack.scan_state, so a manual scan, the job and a bot request never
// run at once for the same mailbox, across servers. A stopped server's lease runs out by itself. The app's cadence
// was start-to-start (a scan is due one interval after the last one started); lastEmailScan still records the last
// completed scan only (TRK-092).
import { randomUUID } from "node:crypto";
import { and, eq, isNull, lt, or, sql } from "drizzle-orm";
import { scanState, type Carrier, type PackageStatus, type User } from "@shared/schema/protrack";
import { db } from "./db";
import { BUSINESS_MAILBOX, ledgerFeedStatus, mailEvidence, recordMailEvidence } from "../purchasing/ledger-mail";
import { loadDeliveryLocator } from './delivery-location';
import { cleanItemTitle } from '@shared/protrack-titles';
import { saveIntake } from './mail-intake';
import { storage } from "./storage";
import { scanEmailsForPackages, amazonNameRank, isDirtyPoNumber, SCAN_DEADLINE_MS, type ExtractedPackage } from "./gmail";
import { matchAmazonParcel } from "./amazon-reconciliation";
import { shouldUpgradeHomeDepotName, isDirtyHomeDepotPO } from "./home-depot-email";
import { nextMinutes, recordCheck } from './monitoring';
import { amazonReportPackages } from './amazon-reconciliation';
import { amazonCredentials } from './amazon-connection';
import { AmazonReportError, fetchAmazonShipments } from './amazon-reports';
import { fetchTrackingData, detectCarrierFromTrackingNumber, lookupCarrier, carrierUpdate } from "./tracking";
import { sendPackageStatusNotification, sendNewPackageNotification } from "./notify";
import { getVendorLabelNames } from "./vendor-labels";
import { isScanProtectedStatus, shouldRefreshStoredPackage, wasCancelledInScan } from "./package-reconciliation";
import { privateConsole as console } from "./log";

export const SCAN_INTERVALS: Record<string, number> = {
  '15min': 15 * 60 * 1000,
  '30min': 30 * 60 * 1000,
  '1hour': 60 * 60 * 1000,
  '6hours': 6 * 60 * 60 * 1000,
  'daily': 24 * 60 * 60 * 1000,
};

/** How long a scan may hold the lock: the scan deadline plus the carrier refresh, inside Vercel's 5 minutes. */
export const SCAN_LEASE_MS = 6 * 60 * 1000;

// ---------------------------------------------------------------------------------------------------------------
// Lock and cadence
// ---------------------------------------------------------------------------------------------------------------

/** Takes the user's scan lock; returns the owner token, or null when another scan holds it. */
export async function acquireScanLock(userId: string, phase = 'starting', leaseMs = SCAN_LEASE_MS): Promise<string | null> {
  const owner = randomUUID();
  const now = new Date();
  await db.insert(scanState).values({ userId }).onConflictDoNothing();
  const claimed = await db.update(scanState)
    .set({ lockedUntil: new Date(now.getTime() + leaseMs), lockedBy: owner, phase, lastStartedAt: now, requestedAt: null })
    .where(and(eq(scanState.userId, userId), or(isNull(scanState.lockedUntil), lt(scanState.lockedUntil, now))))
    .returning({ userId: scanState.userId });
  return claimed.length ? owner : null;
}

export async function releaseScanLock(userId: string, owner: string) {
  await db.update(scanState).set({ lockedUntil: null, lockedBy: null, phase: null })
    .where(and(eq(scanState.userId, userId), eq(scanState.lockedBy, owner)));
}

async function setPhase(userId: string, owner: string, phase: string) {
  await db.update(scanState).set({ phase }).where(and(eq(scanState.userId, userId), eq(scanState.lockedBy, owner))).catch(() => {});
}

export async function isScanRunning(userId: string): Promise<boolean> {
  const [row] = await db.select().from(scanState).where(eq(scanState.userId, userId));
  return !!row?.lockedUntil && row.lockedUntil.getTime() > Date.now();
}

/** Asks for a scan outside the schedule (the app's triggerUserAutoScan); the next job run starts it. */
export async function requestScan(userId: string) {
  await db.insert(scanState).values({ userId, requestedAt: new Date() })
    .onConflictDoUpdate({ target: scanState.userId, set: { requestedAt: new Date() } });
}

// Check if a user's scan is overdue (the app's isScanOverdue; start-to-start when a start is known).
export function isScanOverdue(
  user: { emailScanEnabled?: boolean | null; emailScanInterval?: string | null; lastEmailScan?: Date | null; gmailAccessToken?: string | null },
  lastStartedAt?: Date | null,
): boolean {
  if (!user.emailScanEnabled || !user.emailScanInterval || user.emailScanInterval === 'manual') {
    return false;
  }
  if (!user.gmailAccessToken) {
    return false;
  }
  const intervalMs = SCAN_INTERVALS[user.emailScanInterval];
  if (!intervalMs) {
    return false;
  }
  const lastScan = user.lastEmailScan ? new Date(user.lastEmailScan).getTime() : 0;
  const lastStart = lastStartedAt ? lastStartedAt.getTime() : 0;
  return Date.now() - Math.max(lastScan, lastStart) >= intervalMs;
}

function mapExtractedStatus(status?: ExtractedPackage['status']): PackageStatus {
  switch (status) {
    case 'out_for_delivery': return 'out_for_delivery';
    case 'ordered': return 'pending';
    case 'shipped': return 'in_transit';
    case 'delivered': return 'delivered';
    default: return 'pending';
  }
}

// Status priority for lifecycle comparison (higher = further along in delivery)
const STATUS_PRIORITY: Record<PackageStatus, number> = {
  'pending': 0,
  'unknown': 0,
  'in_transit': 1,
  'out_for_delivery': 2,
  'delivered': 3,
  'picked_up': 4, // After delivered
  'processed': 5, // Final status - should never be overwritten
  'exception': 0, // Exception doesn't progress
  'canceled': 6, // Final status - canceled packages are never updated
};

function isStatusProgression(oldStatus: PackageStatus, newStatus: PackageStatus): boolean {
  return STATUS_PRIORITY[newStatus] > STATUS_PRIORITY[oldStatus];
}

// ---------------------------------------------------------------------------------------------------------------
// Reconciliation (the app's POST /api/email/scan body)
// ---------------------------------------------------------------------------------------------------------------

/** Applies one scan's results to the shared packages; returns how many packages were created. */
export async function reconcileScanResults(
  userId: string,
  { packages: extractedPackages, cancelledOrders }: { packages: ExtractedPackage[]; cancelledOrders: Set<string> },
): Promise<number> {
  // Archive packages for cancelled orders
  for (const cancelledOrderId of Array.from(cancelledOrders)) {
    const existingPkg = await storage.getPackageByTrackingNumber(cancelledOrderId);
    if (existingPkg && existingPkg.status !== 'canceled') {
      await storage.updatePackage(existingPkg.id, { isArchived: false, status: 'canceled' }, existingPkg);
      console.log(`[email] Marked cancelled order as canceled: ${cancelledOrderId}`);
    }
  }
  
  let packagesFound = 0;
  
  // Get or create "Amazon" label for auto-tagging Amazon packages
  let amazonLabel = null;
  const existingLabels = await storage.getLabels();
  amazonLabel = existingLabels.find(l => l.name === 'Amazon');
  
  if (!amazonLabel) {
    // Create the Amazon label (orange color for Amazon branding)
    amazonLabel = await storage.createLabel({
      userId,
      name: 'Amazon',
      color: '#FF9900', // Amazon orange
    });
    console.log('[email] Created "Amazon" label for auto-tagging');
  }
  
  // Get or create "Home Depot" label for auto-tagging Home Depot packages
  let homeDepotLabel = existingLabels.find(l => l.name === 'Home Depot');
  
  if (!homeDepotLabel) {
    // Create the Home Depot label (orange color for Home Depot branding)
    homeDepotLabel = await storage.createLabel({
      userId,
      name: 'Home Depot',
      color: '#F96302', // Home Depot orange
    });
    console.log('[email] Created "Home Depot" label for auto-tagging');
  }
  
  // Get or create "Snap AV" label for auto-tagging Snap One packages
  let snapAVLabel = existingLabels.find(l => l.name === 'Snap AV');
  
  if (!snapAVLabel) {
    // Create the Snap AV label (blue color)
    snapAVLabel = await storage.createLabel({
      userId,
      name: 'Snap AV',
      color: '#0066CC', // Snap AV blue
    });
    console.log('[email] Created "Snap AV" label for auto-tagging');
  }
  
  // Get or create "Origin Acoustics" label for auto-tagging Origin Acoustics packages
  let originAcousticsLabel = existingLabels.find(l => l.name === 'Origin Acoustics');
  
  if (!originAcousticsLabel) {
    // Create the Origin Acoustics label (teal color)
    originAcousticsLabel = await storage.createLabel({
      userId,
      name: 'Origin Acoustics',
      color: '#00897B', // Teal color
    });
    console.log('[email] Created "Origin Acoustics" label for auto-tagging');
  }

  let unifiLabel = existingLabels.find(l => l.name === 'UniFi');
  let bhPhotoLabel = existingLabels.find(l => l.name === 'B&H Photo');


  if (!bhPhotoLabel) {
    bhPhotoLabel = await storage.createLabel({
      userId,
      name: 'B&H Photo',
      color: '#D71920',
    });
    console.log('[email] Created "B&H Photo" label for auto-tagging');
  }

  const packageLabelMappings = await storage.getAllPackageLabelMappings();
  const applyVendorLabels = async (packageId: string, extracted: any) => {
    if (extracted.isUniFi && !unifiLabel) {
      unifiLabel = await storage.createLabel({userId,name:'UniFi',color:'#006FFF'});
    }
    const assignedIds = new Set(packageLabelMappings[packageId] || []);
    const vendorLabelNames = getVendorLabelNames(extracted);

    if (vendorLabelNames.includes('B&H Photo') && unifiLabel && assignedIds.has(unifiLabel.id)) {
      await storage.removeLabelFromPackage(packageId, unifiLabel.id);
      assignedIds.delete(unifiLabel.id);
    }
    if (vendorLabelNames.includes('Origin Acoustics') && originAcousticsLabel && !assignedIds.has(originAcousticsLabel.id)) {
      await storage.addLabelToPackage(packageId, originAcousticsLabel.id);
      assignedIds.add(originAcousticsLabel.id);
    }
    if (vendorLabelNames.includes('UniFi') && unifiLabel && !assignedIds.has(unifiLabel.id)) {
      await storage.addLabelToPackage(packageId, unifiLabel.id);
      assignedIds.add(unifiLabel.id);
    }
    if (vendorLabelNames.includes('B&H Photo') && bhPhotoLabel && !assignedIds.has(bhPhotoLabel.id)) {
      await storage.addLabelToPackage(packageId, bhPhotoLabel.id);
      assignedIds.add(bhPhotoLabel.id);
    }
    packageLabelMappings[packageId] = Array.from(assignedIds);
  };

  for (const storedPackage of await storage.getPackages()) {
    await applyVendorLabels(storedPackage.id, storedPackage);
  }
  
  // Get or create "ADI" label for auto-tagging ADI Global packages
  let adiLabel = existingLabels.find(l => l.name === 'ADI');
  
  if (!adiLabel) {
    adiLabel = await storage.createLabel({
      userId,
      name: 'ADI',
      color: '#1565C0', // ADI blue
    });
    console.log('[email] Created "ADI" label for auto-tagging');
  }
  
  // Skip deleted parcels before carrier calls or Amazon sibling matching. The
  // database also guards every insert if a deletion races this scan.
  const identities = extractedPackages.map((p, i) => ({
    i, tracking: p.trackingNumber === p.amazonOrderRef ? null : p.trackingNumber,
    orderRef: p.amazonOrderRef, shipment: p.amazonShipmentHash, box: p.amazonPackageRef,
  }));
  const removed = new Set((await db.execute<{ i: number }>(sql`
    select i from jsonb_to_recordset(${JSON.stringify(identities)}::jsonb)
      as r(i integer,tracking text,"orderRef" text,shipment text,box text)
    where protrack.was_deleted(protrack.tracking_key(tracking),protrack.tracking_key("orderRef"),
      shipment,protrack.box_key(box),false)`)).rows.map(r => r.i));
  for (const [i, extracted] of extractedPackages.entries()) {
    if (removed.has(i)) continue;
    if (wasCancelledInScan(extracted.trackingNumber, cancelledOrders)) {
      console.log(`[email] Skipping cancelled order from extracted packages: ${extracted.trackingNumber}`);
      continue;
    }

    const isAmazonPackage = !!extracted.amazonOrderRef || extracted.carrier === 'amazon';
    // Never flood the team with stale alerts on initial catch-up or a delayed retry.
    const fresh = !extracted.amazonReport && extracted.emailDate.getTime() >= Date.now() - 24 * 60 * 60_000;
    const emailStatus = mapExtractedStatus(extracted.status);
    
    const match = extracted.amazonOrderRef ? await matchAmazonParcel(extracted) : undefined;
    if (match === 'skip') continue;
    const existing = match ? match.existing : await storage.getPackageByTrackingNumber(extracted.trackingNumber);
    
    const fillLocation = extracted.deliveryLocation && !existing?.deliveryLocation && !existing?.isReturn
      ? { deliveryLocation: extracted.deliveryLocation } : {};
    if (!existing) {
      // For UPS packages - trust 1Z format, create package even if API has no data yet
      // Pre-shipment packages won't be in UPS system yet but we still want to track them
      if (extracted.carrier === 'ups' && !isAmazonPackage) {
        console.log(`[email] Processing UPS tracking number: ${extracted.trackingNumber}`);
        const trackingData = await fetchTrackingData(extracted.trackingNumber, 'ups');
        
        // Create package regardless of API response - trust the 1Z format
        const initialStatus = trackingData?.status ?? emailStatus;
        const isAlreadyDelivered = initialStatus === 'delivered';
        
        const pkg = await storage.createPackage({
          ...fillLocation,
          userId,
          trackingNumber: extracted.trackingNumber,
          carrier: 'ups',
          name: extracted.itemName || undefined,
          status: initialStatus,
          currentLocation: trackingData?.currentLocation || null,
          estimatedDelivery: trackingData?.estimatedDelivery || null,
          actualDelivery: isAlreadyDelivered ? (trackingData ? new Date() : extracted.emailDate) : undefined,
          fromEmail: true,
          emailSubject: extracted.emailSubject,
          isArchived: isAlreadyDelivered, // Auto-archive if already delivered
          poNumber: extracted.poNumber || undefined,
        });
        if (!pkg) continue;
        await applyVendorLabels(pkg.id, extracted);
        
        // Add tracking events from API if available
        if (trackingData?.events) {
          for (const event of trackingData.events) {
            await storage.createTrackingEvent({
              packageId: pkg.id,
              status: event.status,
              description: event.description,
              location: event.location,
              latitude: event.latitude,
              longitude: event.longitude,
              timestamp: event.timestamp,
            });
          }
        }
        
        // Auto-label Home Depot packages
        if (extracted.isHomeDepot && homeDepotLabel) {
          try {
            await storage.addLabelToPackage(pkg.id, homeDepotLabel.id);
            console.log(`[email] Auto-labeled UPS package ${pkg.trackingNumber} as "Home Depot"`);
          } catch (labelErr) {
            console.error('[email] Failed to auto-label Home Depot package:', labelErr);
          }
        }
        
        // Auto-label Snap One packages as "Snap AV"
        if (extracted.isSnapOne && snapAVLabel) {
          try {
            await storage.addLabelToPackage(pkg.id, snapAVLabel.id);
            console.log(`[email] Auto-labeled UPS package ${pkg.trackingNumber} as "Snap AV"`);
          } catch (labelErr) {
            console.error('[email] Failed to auto-label Snap AV package:', labelErr);
          }
        }
        
        // Auto-label ADI packages
        if (extracted.isADI && adiLabel) {
          try {
            await storage.addLabelToPackage(pkg.id, adiLabel.id);
            console.log(`[email] Auto-labeled UPS package ${pkg.trackingNumber} as "ADI"`);
          } catch (labelErr) {
            console.error('[email] Failed to auto-label ADI package:', labelErr);
          }
        }
        
        console.log(`[email] Created UPS package ${pkg.trackingNumber} with status: ${trackingData?.status || 'pending (pre-shipment)'}${isAlreadyDelivered ? ' (archived)' : ''}`);
        if (fresh) await sendPackageStatusNotification(userId, pkg);
        if (fresh && !pkg.isReturn) await sendNewPackageNotification({
          packageName: pkg.name || 'Unnamed Package',
          trackingNumber: pkg.trackingNumber,
          carrier: pkg.carrier,
          addedTime: new Date().toLocaleString('en-US', { timeZone: 'America/New_York' }),
          poNumber: pkg.poNumber || undefined,
          source: 'email',
          packageId: pkg.id,
        }).catch(() => console.error('[email] new package notification failed'));
        packagesFound++;
        continue;
      }
      
      // Auto-archive packages first reported as delivered
      const arrivedByEmail = emailStatus === 'delivered';
      
      // For FedEx packages, validate with API first
      if (extracted.carrier === 'fedex' && !isAmazonPackage) {
        console.log(`[email] Validating FedEx tracking number: ${extracted.trackingNumber}`);
        const trackingData = await fetchTrackingData(extracted.trackingNumber, 'fedex');
        
        // Auto-archive if delivered
        const isFedExDelivered = trackingData?.status === 'delivered';
        
        if (trackingData) {
          // Valid FedEx tracking - create package with real data
          // Include name and PO number from retailer emails (e.g., Home Depot)
          const pkg = await storage.createPackage({
            ...fillLocation,
            userId,
            trackingNumber: extracted.trackingNumber,
            carrier: 'fedex',
            name: extracted.itemName || undefined,
            status: trackingData.status,
            currentLocation: trackingData.currentLocation,
            estimatedDelivery: trackingData.estimatedDelivery,
            actualDelivery: isFedExDelivered ? new Date() : undefined,
            fromEmail: true,
            emailSubject: extracted.emailSubject,
            isArchived: isFedExDelivered, // Auto-archive if already delivered
            poNumber: extracted.poNumber || undefined,
          });
          if (!pkg) continue;
          await applyVendorLabels(pkg.id, extracted);
          
          // Add tracking events from API
          for (const event of trackingData.events || []) {
            await storage.createTrackingEvent({
              packageId: pkg.id,
              status: event.status,
              description: event.description,
              location: event.location,
              latitude: event.latitude,
              longitude: event.longitude,
              timestamp: event.timestamp,
            });
          }
          
          // Auto-label Home Depot packages
          if (extracted.isHomeDepot && homeDepotLabel) {
            try {
              await storage.addLabelToPackage(pkg.id, homeDepotLabel.id);
              console.log(`[email] Auto-labeled FedEx package ${pkg.trackingNumber} as "Home Depot"`);
            } catch (labelErr) {
              console.error('[email] Failed to auto-label Home Depot package:', labelErr);
            }
          }
          
          // Auto-label Snap One packages as "Snap AV"
          if (extracted.isSnapOne && snapAVLabel) {
            try {
              await storage.addLabelToPackage(pkg.id, snapAVLabel.id);
              console.log(`[email] Auto-labeled FedEx package ${pkg.trackingNumber} as "Snap AV"`);
            } catch (labelErr) {
              console.error('[email] Failed to auto-label Snap AV package:', labelErr);
            }
          }
          
          // Auto-label ADI packages
          if (extracted.isADI && adiLabel) {
            try {
              await storage.addLabelToPackage(pkg.id, adiLabel.id);
              console.log(`[email] Auto-labeled FedEx package ${pkg.trackingNumber} as "ADI"`);
            } catch (labelErr) {
              console.error('[email] Failed to auto-label ADI package:', labelErr);
            }
          }
          
          console.log(`[email] Created valid FedEx package ${pkg.trackingNumber} with status: ${trackingData.status}${isFedExDelivered ? ' (archived)' : ''}`);
          if (fresh) await sendPackageStatusNotification(userId, pkg);
          if (fresh && !pkg.isReturn) await sendNewPackageNotification({
            packageName: pkg.name || 'Unnamed Package',
            trackingNumber: pkg.trackingNumber,
            carrier: pkg.carrier,
            addedTime: new Date().toLocaleString('en-US', { timeZone: 'America/New_York' }),
            poNumber: pkg.poNumber || undefined,
            source: 'email',
            packageId: pkg.id,
          }).catch(() => console.error('[email] new package notification failed'));
          packagesFound++;
          continue;
        }
        // If no tracking data from API, create package with pending status
      }
      
      // Create new package for Amazon and other carriers
      const packageStatus = emailStatus;
      // Use extracted item name if available (works for Amazon, Home Depot, and other retailers)
      let packageName: string | undefined = undefined;
      if (isAmazonPackage) {
        packageName = (extracted.itemName && extracted.itemName !== 'Amazon Package') ? extracted.itemName : 'Amazon Order';
      } else if (extracted.itemName) {
        // Use extracted item name for Home Depot and other retailers
        packageName = extracted.itemName;
      }
      
      const pkg = await storage.createPackage({
        ...fillLocation,
        userId,
        trackingNumber: extracted.trackingNumber,
        carrier: extracted.carrier as Carrier,
        amazonOrderRef: extracted.amazonOrderRef,
        amazonShipmentHash: extracted.amazonShipmentHash,
        amazonPackageRef: extracted.amazonPackageRef,
        name: packageName,
        status: packageStatus,
        estimatedDelivery: extracted.estimatedDelivery,
        actualDelivery: packageStatus === 'delivered' ? extracted.emailDate : undefined,
        fromEmail: !extracted.amazonReport,
        emailSubject: extracted.emailSubject,
        isArchived: arrivedByEmail, // Auto-archive if already delivered
        poNumber: extracted.poNumber, // P.O. number from Amazon Business emails
      });
      if (!pkg) continue;
      await applyVendorLabels(pkg.id, extracted);
      
      // Record only the event we observed. Never invent an order or shipping date.
      if (isAmazonPackage) {
        await storage.createTrackingEvent({
          packageId: pkg.id,
          status: packageStatus,
          description: extracted.status === 'shipped' ? 'Shipped'
            : extracted.status === 'out_for_delivery' ? 'Out for delivery'
            : extracted.status === 'delivered' ? 'Delivered' : 'Order placed',
          timestamp: extracted.emailDate,
        });
      } else {
        // Non-Amazon packages - single event
        await storage.createTrackingEvent({
          packageId: pkg.id,
          status: packageStatus,
          description: `Tracking started from email: ${extracted.emailSubject}`,
          timestamp: extracted.emailDate,
        });
      }
      
      // Auto-label Amazon packages
      if (isAmazonPackage && amazonLabel) {
        try {
          await storage.addLabelToPackage(pkg.id, amazonLabel.id);
          console.log(`[email] Auto-labeled package ${pkg.trackingNumber} as "Amazon"`);
        } catch (labelErr) {
          console.error('[email] Failed to auto-label Amazon package:', labelErr);
        }
      }
      
      // Auto-label Home Depot packages
      if (extracted.isHomeDepot && homeDepotLabel) {
        try {
          await storage.addLabelToPackage(pkg.id, homeDepotLabel.id);
          console.log(`[email] Auto-labeled package ${pkg.trackingNumber} as "Home Depot"`);
        } catch (labelErr) {
          console.error('[email] Failed to auto-label Home Depot package:', labelErr);
        }
      }
      
      // Auto-label Snap One packages as "Snap AV"
      if (extracted.isSnapOne && snapAVLabel) {
        try {
          await storage.addLabelToPackage(pkg.id, snapAVLabel.id);
          console.log(`[email] Auto-labeled package ${pkg.trackingNumber} as "Snap AV"`);
        } catch (labelErr) {
          console.error('[email] Failed to auto-label Snap AV package:', labelErr);
        }
      }
      
      if (fresh) await sendPackageStatusNotification(userId, pkg);
      if (fresh && !pkg.isReturn) await sendNewPackageNotification({
        packageName: pkg.name || 'Unnamed Package',
        trackingNumber: pkg.trackingNumber,
        carrier: pkg.carrier,
        addedTime: new Date().toLocaleString('en-US', { timeZone: 'America/New_York' }),
        poNumber: pkg.poNumber || undefined,
        source: 'email',
        packageId: pkg.id,
      }).catch(() => console.error('[email] new package notification failed'));
      
      packagesFound++;
    } else if (isAmazonPackage && extracted.status) {
      await applyVendorLabels(existing.id, extracted);
      // Processed and canceled are user-controlled terminal states.
      if (isScanProtectedStatus(existing.status) || existing.status === 'picked_up') {
        continue;
      }
      if (amazonLabel && !(packageLabelMappings[existing.id] || []).includes(amazonLabel.id)) {
        await storage.addLabelToPackage(existing.id, amazonLabel.id);
      }

      // Update existing Amazon package if newer status is available
      const newStatus = mapExtractedStatus(extracted.status);
      const statusPriority: Record<string, number> = {
        'pending': 0,
        'in_transit': 1,
        'out_for_delivery': 2,
        'delivered': 3,
      };
      
      // Check if this email carries a better-quality name than what we have
      const hasNewItemName = extracted.itemName && !existing.nameManuallyEdited && (
        amazonNameRank(extracted.itemName) > amazonNameRank(existing.name) ||
        (!cleanItemTitle(existing.name, existing) && !!cleanItemTitle(extracted.itemName, extracted)) ||
        (extracted.isHomeDepot && shouldUpgradeHomeDepotName(existing.name, extracted.itemName))
      );
      
      // Check if we have a PO number and existing package doesn't
      // (or the stored value is dirty boilerplate from an old parser bug)
      const hasNewPoNumber = extracted.poNumber && (!existing.poNumber || isDirtyPoNumber(existing.poNumber) ||
        (extracted.isHomeDepot && isDirtyHomeDepotPO(existing.poNumber)));
      
      // Update if new status is "later" in the lifecycle OR if we have a better item name OR if we have a PO number
      if (statusPriority[newStatus] > statusPriority[existing.status] || hasNewItemName || hasNewPoNumber || fillLocation.deliveryLocation) {
        // Update name if shipping email has a real item name and current name is generic
        const newName = (hasNewItemName && extracted.itemName)
          ? extracted.itemName 
          : existing.name;
        
        // Only update status if it's actually progressing
        const shouldUpdateStatus = statusPriority[newStatus] > statusPriority[existing.status];
        
        const changed = await storage.updatePackage(existing.id, {
          ...fillLocation,
          status: shouldUpdateStatus ? newStatus : existing.status,
          name: newName,
          estimatedDelivery: extracted.estimatedDelivery || existing.estimatedDelivery,
          actualDelivery: (shouldUpdateStatus && newStatus === 'delivered') ? extracted.emailDate : existing.actualDelivery,
          poNumber: hasNewPoNumber ? extracted.poNumber : existing.poNumber, // Only replace P.O. when it passes the quality gate
        }, existing);
        if (!changed) continue;

        if (shouldUpdateStatus) {
          // Add tracking event for status update
          const eventDescription = extracted.status === 'shipped'
            ? 'Shipped'
            : extracted.status === 'delivered'
            ? 'Delivered'
            : `Status updated: ${newStatus}`;
          
          await storage.createTrackingEvent({
            packageId: existing.id,
            status: newStatus,
            description: eventDescription,
            timestamp: extracted.emailDate,
          });
          
          console.log(`[email] Updated Amazon package ${existing.trackingNumber} status: ${existing.status} -> ${newStatus}`);
          
          // Send notification for status change (especially for delivered)
          const updatedPkg = await storage.getPackage(existing.id);
          if (fresh && updatedPkg) {
            await sendPackageStatusNotification(userId, updatedPkg, existing.status);
          }
        }
        
        if (hasNewItemName) {
          console.log(`[email] Updated Amazon package ${existing.trackingNumber} name to: "${newName}"`);
        }
        
        if (hasNewPoNumber) {
          console.log(`[email] Updated Amazon package ${existing.trackingNumber} PO to: "${extracted.poNumber}"`);
        }
      }
    } else if (!isAmazonPackage && existing) {
      await applyVendorLabels(existing.id, extracted);
      // Update existing non-Amazon package (Home Depot, FedEx, UPS, etc.) with new info
      // Processed and canceled are user-controlled terminal states.
      if (isScanProtectedStatus(existing.status)) {
        continue;
      }
      
      const updates: Record<string, any> = { ...fillLocation };
      let hasUpdates = !!fillLocation.deliveryLocation;

      // From the background scan (TRK-087/088, A-TRK-06): an email status moves the package forward only.
      const mappedStatus = mapExtractedStatus(extracted.status);
      const progressed = extracted.status !== undefined && isStatusProgression(existing.status, mappedStatus);
      if (progressed) {
        updates.status = mappedStatus;
        if (mappedStatus === 'delivered' && !existing.actualDelivery) updates.actualDelivery = extracted.emailDate;
        hasUpdates = true;
      }
      
      // Update PO number if found and not already set
      // (or the stored value is dirty boilerplate from an old parser bug)
      if (extracted.poNumber && (!existing.poNumber || isDirtyPoNumber(existing.poNumber) ||
        (extracted.isHomeDepot && isDirtyHomeDepotPO(existing.poNumber)))) {
        updates.poNumber = extracted.poNumber;
        hasUpdates = true;
        console.log(`[email] Updating ${existing.trackingNumber} PO number: "${extracted.poNumber}"`);
      }
      
      // Update name if the email carries a better-quality name
      if (extracted.itemName && !existing.nameManuallyEdited && (
        amazonNameRank(extracted.itemName) > amazonNameRank(existing.name) ||
        (!cleanItemTitle(existing.name, existing) && !!cleanItemTitle(extracted.itemName, extracted)) ||
        (extracted.isHomeDepot && shouldUpgradeHomeDepotName(existing.name, extracted.itemName))
      )) {
        updates.name = extracted.itemName;
        hasUpdates = true;
        console.log(`[email] Updating ${existing.trackingNumber} name: "${extracted.itemName}"`);
      }
      
      // Update estimated delivery if found
      if (extracted.estimatedDelivery && !existing.estimatedDelivery) {
        updates.estimatedDelivery = extracted.estimatedDelivery;
        hasUpdates = true;
      }
      
      if (hasUpdates) {
        const updatedPkg = await storage.updatePackage(existing.id, updates, existing);
        console.log(`[email] Updated existing package ${existing.trackingNumber}`);
        if (fresh && progressed && updatedPkg) await sendPackageStatusNotification(userId, updatedPkg, existing.status);
      }
    }
  }

  return packagesFound;
}

// ---------------------------------------------------------------------------------------------------------------
// Scans
// ---------------------------------------------------------------------------------------------------------------

export type ScanOutcome = { busy: true } | { busy: false; packagesFound: number; refreshed?: number };

/**
 * One email scan for a user under the lock: read Gmail, save refreshed tokens, reconcile, record the completed
 * scan. With `refresh`, the carrier refresh of every active package follows (the background scan, TRK-095).
 * Returns { busy: true } when another scan holds the user's lock.
 */
export async function runEmailScan(user: User, opts: { refresh?: boolean; deadlineMs?: number } = {}): Promise<ScanOutcome> {
  const started = Date.now();
  const owner = await acquireScanLock(user.id, 'email-scan');
  if (!owner) return { busy: true };
  try {
    const collect = user.gmailEmail?.toLowerCase() === BUSINESS_MAILBOX &&
      await ledgerFeedStatus(db).then(feed => feed.gmailEnabled).catch(() => false);
    const observations: ReturnType<typeof mailEvidence> = [];
    const result = await scanEmailsForPackages(user, (phase) => void setPhase(user.id, owner, phase),
      opts.deadlineMs ?? SCAN_DEADLINE_MS, collect ? message => {
        try { observations.push(...mailEvidence(message)); }
        catch { console.warn('[ledger] Could not parse vendor message.'); }
      } : undefined, await loadDeliveryLocator(db));
    if (result.newTokens) {
      const { sealToken } = await import("./gmail");
      await storage.updateUserGmailTokens(user.id, {
        gmailAccessToken: sealToken(result.newTokens.accessToken),
        gmailTokenExpiry: result.newTokens.expiry,
      });
    }
    await setPhase(user.id, owner, 'reconcile');
    // Only the company mailbox may ingest the organization's order report.
    // Its API can lag email. A reporting outage must not hold the Gmail queue.
    if (user.gmailEmail?.toLowerCase() === BUSINESS_MAILBOX && Date.now() - started < 230_000) {
      try {
        const credentials = await amazonCredentials(db);
        if (credentials) {
          const rows = await fetchAmazonShipments(credentials, {
            start:new Date(started - 14 * 86_400_000), end:new Date(started), signal:AbortSignal.timeout(20_000),
          });
          result.packages.unshift(...amazonReportPackages(rows));
          await recordCheck(db,'reports:amazon','amazon-business',null,15);
        }
      } catch (error) {
        // A revocation, unreadable grant or unavailable health table cannot stall Gmail.
        await recordCheck(db,'reports:amazon','amazon-business',error instanceof AmazonReportError ? error.code : 'unavailable',15)
          .catch(() => console.warn('[amazon] Report health unavailable.'));
      }
    }
    const packagesFound = await reconcileScanResults(user.id, result);
    let checkpoint = true;
    if (collect) {
      // Retry this batch after a ledger outage. Package and ledger writes are idempotent.
      await recordMailEvidence(db,user.gmailEmail,observations).catch(() => { checkpoint=false; console.warn('[ledger] Import unavailable. Will retry on next scan.'); });
    }
    if (checkpoint) await saveIntake(user, result.receipts);
    await setPhase(user.id, owner, 'saving-email-results');
    await storage.updateUserEmailSettings(user.id, { lastEmailScan: new Date() });
    if (!opts.refresh) return { busy: false, packagesFound };
    await setPhase(user.id, owner, 'tracking-refresh');
    const refreshed = await refreshActivePackages(user.id, started + 280_000);
    return { busy: false, packagesFound, refreshed };
  } finally {
    await releaseScanLock(user.id, owner);
  }
}

/**
 * The background scan's carrier refresh (the app's scheduler.ts): every package that is not archived, processed or
 * canceled, delivered or picked up. Only real carrier responses count. Stops at `deadline` (the rest wait for the next run).
 */
export async function refreshActivePackages(actorUserId: string, deadline = Number.POSITIVE_INFINITY): Promise<number> {
  // Returns going back to a vendor are followed too (their delivery updates the purchase return).
  const allPackages = await storage.getPackages({ includeReturns: true });
  // Canceled and processed packages are terminal workflow states and must
  // never be overwritten by a carrier response.
  const {rows} = await db.execute<{package_id:string;carrier:string;failures:number;due:boolean;checked_at:string}>(sql`
    select package_id, carrier, failures, next_check<=now() as due, checked_at
    from protrack.carrier_checks`);
  const checks = new Map(rows.map(row => [row.package_id,{...row, checked_at:new Date(row.checked_at)}]));
  const nonArchivedPackages = allPackages.filter(shouldRefreshStoredPackage)
    .sort((a,b) => (checks.get(a.id)?.checked_at?.getTime() ?? 0) - (checks.get(b.id)?.checked_at?.getTime() ?? 0));
  const paused = new Set<string>();
  let refreshedCount = 0;

  for (const pkg of nonArchivedPackages) {
    if (Date.now() > deadline) break;
    try {
      if (pkg.status === 'delivered' || pkg.status === 'picked_up' || pkg.carrier === 'amazon') continue;
      const detectedCarrier = pkg.carrier === 'other' ? detectCarrierFromTrackingNumber(pkg.trackingNumber) : pkg.carrier;
      if (!['ups','fedex','usps'].includes(detectedCarrier) || !pkg.trackingNumber || paused.has(detectedCarrier)) continue;
      const check = checks.get(pkg.id);
      if (check?.carrier === detectedCarrier && !check.due && !(pkg.status === 'out_for_delivery' &&
          !check.failures && check.checked_at.getTime() <= Date.now() - 300_000)) continue;
      const {result:trackingData, failure} = await lookupCarrier(pkg.trackingNumber, detectedCarrier);
      if (failure) {
        await recordCheck(db,pkg.id,detectedCarrier,failure,nextMinutes(pkg.status,failure,(check?.failures ?? 0)+1));
        if (['rate_limited','authentication','unconfigured'].includes(failure)) paused.add(detectedCarrier);
        continue;
      }

      if (trackingData) {
        const oldStatus = pkg.status;
        const { changes, notify } = carrierUpdate(pkg,trackingData);
        const updated = await storage.updatePackage(pkg.id,changes,pkg);
        if (!updated) continue;
        if (notify) await sendPackageStatusNotification(actorUserId,updated,oldStatus);
        await recordCheck(db,pkg.id,detectedCarrier,null,nextMinutes(changes.status,null,0));
        const events = await storage.getTrackingEvents(pkg.id);
        const seen = new Set(events.map(e=>e.status+'|'+e.timestamp.getTime()));
        for (const event of trackingData.events) {
          const key = event.status+'|'+event.timestamp.getTime();
          if (seen.has(key)) continue;
          await storage.createTrackingEvent({ ...event, packageId:pkg.id });
          seen.add(key);
        }
        refreshedCount++;
      }
    } catch (err: any) {
      console.error(`[scheduler] Error refreshing a package: ${err?.message ?? err}`);
    }
  }
  return refreshedCount;
}

/**
 * The job body (replaces the app's 60-second timer, TRK-094): every user with scanning on, Gmail connected and a
 * due interval, or a requested scan (bot scan_email), gets a scan and the carrier refresh. Users without Gmail
 * are skipped cleanly.
 */
export async function runDueScans(): Promise<string> {
  const users = await storage.getUsersWithScheduledScans();
  const states = new Map((await db.select().from(scanState)).map((s) => [s.userId, s]));
  const lines: string[] = [];
  let polled = false;
  const deadline = Date.now() + 280_000;
  for (const user of users) {
    if (!user.gmailAccessToken) { lines.push(`${user.id}: Gmail is not connected`); continue; }
    const state = states.get(user.id);
    const requested = !!state?.requestedAt;
    if (!requested && !isScanOverdue(user, state?.lastStartedAt)) continue;
    try {
      if (Date.now() > deadline - 30_000) break;
      const outcome = await runEmailScan(user, { refresh: !polled, deadlineMs:Math.min(SCAN_DEADLINE_MS,deadline-Date.now()-20_000) });
      if (!outcome.busy) polled = true;
      lines.push(outcome.busy ? `${user.id}: a scan is already running` : `${user.id}: ${outcome.packagesFound} new, ${outcome.refreshed ?? 0} refreshed`);
    } catch (err: any) {
      lines.push(`${user.id}: scan failed (${String(err?.message ?? err).slice(0, 120)})`);
    }
  }
  // Carrier polling is independent of the mailbox interval and Gmail availability.
  const actor = users.find(u => u.gmailAccessToken);
  if (actor && !polled && Date.now() < deadline - 30_000 &&
      ['UPS','FEDEX','USPS'].some(k => process.env[k+'_CLIENT_ID'] && process.env[k+'_CLIENT_SECRET'])) {
    const count = await refreshActivePackages(actor.id, Math.min(deadline,Date.now()+90_000));
    if (count) lines.push(count+' refreshed');
  }
  if (!users.length) return 'No mailbox has scanning switched on';
  return lines.join('\n') || 'No scan due';
}

/** Whether any mailbox is connected (for "Gmail is not connected"). */
export async function anyGmailConnected(): Promise<boolean> {
  const [row] = await db.execute<{ n: number }>(sql`select count(*)::int as n from protrack.users where gmail_access_token is not null`).then((r) => (r as unknown as { rows: Array<{ n: number }> }).rows);
  return (row?.n ?? 0) > 0;
}
