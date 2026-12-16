// ProTrack's Slack messages as ProTech OS notifications (D-16 / Q12: Slack is dropped; every message becomes an
// in-app notification with phone push, same trigger and content). Ported from the app's server/slack.ts and
// server/notifications.ts:
//  - The same senders, called from the same places, with the same switches on the Settings screen (the master
//    switch, then Out for Delivery, Delivered, Pickup, Photo, Processed, New Package; the stored slack_* columns).
//  - The same 30-minute "send once" window per package and status, kept in the database instead of memory so it
//    holds across serverless instances.
//  - Recipients: everyone with ProTrack access (the app's channels were team channels).
//  - Photos are private (Q12): the notification says how many photos there are and opens ProTrack; there are no
//    public image links. The app's unused web push (TRK-103) is replaced by the ProTech OS phone push.
import { and, eq, gt, sql } from "drizzle-orm";
import { notifications } from "@shared/schema";
import type { Package } from "@shared/schema/protrack";
import { notify } from "../platform/notifications";
import { storage } from "./storage";
import { db } from "./db";
import { protrackRecipientIds } from "./protech-auth";

const DEDUP_WINDOW_MS = 30 * 60 * 1000;
const PROTRACK_URL = "/protrack";

type NotificationType = 'out_for_delivery' | 'delivered' | 'pickup' | 'archive' | 'photo' | 'processed' | 'new_package';

// Check if a specific notification type is enabled
async function isNotificationTypeEnabled(type: NotificationType): Promise<boolean> {
  try {
    const settings = await storage.getAppSettings();
    if (!(settings.slackNotificationsEnabled ?? true)) return false;
    switch (type) {
      case 'out_for_delivery': return settings.slackOutForDeliveryNotifications ?? true;
      case 'delivered': return settings.slackDeliveredNotifications ?? true;
      case 'pickup': return settings.slackPickupNotifications ?? true;
      case 'archive': return settings.slackArchiveNotifications ?? true;
      case 'photo': return settings.slackPhotoNotifications ?? true;
      case 'processed': return settings.slackProcessedNotifications ?? true;
      case 'new_package': return settings.slackNewPackageNotifications ?? true;
      default: return true;
    }
  } catch {
    return true;
  }
}

/** Whether the same message was sent in the last 30 minutes (the app's in-memory window, now in Postgres). */
async function isDuplicate(key: string): Promise<boolean> {
  const [hit] = await db.select({ id: notifications.id }).from(notifications).where(and(
    eq(notifications.module, "protrack"),
    sql`${notifications.data}->>'dedupe' = ${key}`,
    gt(notifications.createdAt, new Date(Date.now() - DEDUP_WINDOW_MS)),
  )).limit(1);
  return !!hit;
}

function formatCarrierName(carrier: string): string {
  return carrier.charAt(0).toUpperCase() + carrier.slice(1).toLowerCase();
}

/** The Slack message's fields as lines ("P.O.: …", "Tracking #: …"). */
function fields(rows: Array<[string, string | number | undefined | null]>): string {
  return rows.filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => `${k}: ${v}`).join('\n');
}

async function send(kind: NotificationType | 'picked_up', title: string, body: string, data: Record<string, unknown>, dedupe?: string) {
  const userIds = await protrackRecipientIds();
  if (!userIds.length) return false;
  await notify(db, { userIds, module: "protrack", kind, title, body, url: PROTRACK_URL, data: { ...data, ...(dedupe ? { dedupe } : {}) } });
  return true;
}

interface DeliveryNotification {
  packageName: string;
  trackingNumber: string;
  carrier: string;
  status: 'out_for_delivery' | 'delivered';
  deliveryTime?: string;
  poNumber?: string;
  packageId?: string;
}

interface PickupNotification {
  packageName: string;
  trackingNumber: string;
  carrier: string;
  pickedUpTime: string;
  photos?: string[];
  poNumber?: string;
  packageId?: string;
}

/** TRK-099: out for delivery and delivered (the app's delivery channel). */
export async function sendSlackNotification(notification: DeliveryNotification): Promise<boolean> {
  const notificationType = notification.status === 'delivered' ? 'delivered' : 'out_for_delivery';
  if (!await isNotificationTypeEnabled(notificationType)) return false;
  const dedupKey = `${notification.trackingNumber}-${notification.status}`;
  if (await isDuplicate(dedupKey)) return false;

  const statusEmoji = notification.status === 'delivered' ? '✅' : '🚚';
  const statusText = notification.status === 'delivered' ? 'Delivered' : 'Out for Delivery';
  const named = notification.packageName && notification.packageName !== 'Unnamed Package';
  const packageDisplayName = named ? notification.packageName : notification.trackingNumber;
  return send(notificationType, `${statusEmoji} ${statusText} - ${packageDisplayName}`, fields([
    ['P.O.', notification.poNumber],
    ['Tracking #', notification.trackingNumber],
    ['Carrier', formatCarrierName(notification.carrier)],
    ['Name', named ? notification.packageName : undefined],
    ['Time', notification.deliveryTime],
  ]), { packageId: notification.packageId, trackingNumber: notification.trackingNumber, status: notification.status }, dedupKey);
}

/** TRK-038: a package newly marked picked up (archived), with how many photos it has. */
export async function sendPickupNotification(notification: PickupNotification): Promise<boolean> {
  if (!await isNotificationTypeEnabled('pickup')) return false;
  const dedupKey = `${notification.trackingNumber}-pickup`;
  if (await isDuplicate(dedupKey)) return false;
  const photos = notification.photos || [];
  return send('pickup', 'Package Picked Up', fields([
    ['P.O.', notification.poNumber],
    ['Tracking #', notification.trackingNumber],
    ['Carrier', formatCarrierName(notification.carrier)],
    ['Name', notification.packageName],
    ['Picked Up', notification.pickedUpTime],
    ['Photos', photos.length ? (photos.length > 3 ? `3 shown in Package Track, +${photos.length - 3} more photo(s)` : String(photos.length)) : undefined],
  ]), { packageId: notification.packageId, trackingNumber: notification.trackingNumber, photoCount: photos.length }, dedupKey);
}

/** TRK-046: each photo added to a package. */
export async function sendPhotoUploadNotification(notification: {
  packageName: string; trackingNumber: string; carrier: string; photoUrl?: string; photoCount: number; poNumber?: string; packageId?: string;
}): Promise<boolean> {
  if (!await isNotificationTypeEnabled('photo')) return false;
  return send('photo', 'Package Photo Added', fields([
    ['P.O.', notification.poNumber],
    ['Tracking #', notification.trackingNumber],
    ['Carrier', formatCarrierName(notification.carrier)],
    ['Name', notification.packageName],
    ['Total Photos', notification.photoCount],
  ]), { packageId: notification.packageId, trackingNumber: notification.trackingNumber, photoCount: notification.photoCount });
}

/** TRK-101: processed into a storage location. */
export async function sendProcessedNotification(notification: {
  packageName: string; trackingNumber: string; carrier: string; processedTime: string; poNumber?: string; packageId?: string;
}): Promise<boolean> {
  if (!await isNotificationTypeEnabled('processed')) return false;
  return send('processed', 'Package Processed', fields([
    ['P.O.', notification.poNumber],
    ['Tracking #', notification.trackingNumber],
    ['Carrier', formatCarrierName(notification.carrier)],
    ['Name', notification.packageName],
    ['Processed', notification.processedTime],
  ]), { packageId: notification.packageId, trackingNumber: notification.trackingNumber });
}

/** TRK-100: a new package (manual entry or email scan). */
export async function sendNewPackageNotification(notification: {
  packageName: string; trackingNumber: string; carrier: string; addedTime: string; poNumber?: string; source?: string; labels?: string[]; packageId?: string;
}): Promise<boolean> {
  if (!await isNotificationTypeEnabled('new_package')) return false;
  const dedupKey = `${notification.trackingNumber}-new_package`;
  if (await isDuplicate(dedupKey)) return false;
  const named = notification.packageName && notification.packageName !== 'Unnamed Package';
  const packageDisplayName = named ? notification.packageName : notification.trackingNumber;
  const sourceText = notification.source === 'email' ? 'Email Scan' : 'Manual Entry';
  return send('new_package', `📦 New Package Added - ${packageDisplayName}`, fields([
    ['P.O.', notification.poNumber],
    ['Tracking #', notification.trackingNumber],
    ['Carrier', formatCarrierName(notification.carrier)],
    ['Source', sourceText],
    ['Labels', notification.labels?.length ? notification.labels.join(', ') : undefined],
    ['Added', notification.addedTime],
  ]), { packageId: notification.packageId, trackingNumber: notification.trackingNumber, source: notification.source }, dedupKey);
}

/** TRK-101: status set to picked up (the app's pickups channel). */
export async function sendPickedUpStatusNotification(notification: {
  packageName: string; trackingNumber: string; carrier: string; pickedUpTime: string; poNumber?: string; packageId?: string;
}): Promise<boolean> {
  if (!await isNotificationTypeEnabled('pickup')) return false;
  const dedupKey = `${notification.trackingNumber}-picked_up`;
  if (await isDuplicate(dedupKey)) return false;
  const named = notification.packageName && notification.packageName !== 'Unnamed Package';
  return send('picked_up', 'Package Picked Up', fields([
    ['P.O.', notification.poNumber],
    ['Tracking #', notification.trackingNumber],
    ['Carrier', formatCarrierName(notification.carrier)],
    ['Name', named ? notification.packageName : undefined],
    ['Picked Up', notification.pickedUpTime],
  ]), { packageId: notification.packageId, trackingNumber: notification.trackingNumber }, dedupKey);
}

/**
 * The app's sendPackageStatusNotification (server/notifications.ts): on out for delivery or delivered, the
 * delivery message. Its web push half went to the acting user's browser subscriptions, which the app never
 * created (TRK-103); ProTech OS's phone push covers it. Never throws (callers fire and forget).
 */
export async function sendPackageStatusNotification(_userId: string, pkg: Package, oldStatus?: string): Promise<void> {
  if (oldStatus !== undefined && oldStatus === pkg.status) return;
  // A return going back to a vendor is not a delivery for receiving (Ben, Dec 13): no delivery message.
  if (pkg.isReturn) return;
  if (pkg.status === 'out_for_delivery' || pkg.status === 'delivered') {
    await sendSlackNotification({
      packageName: pkg.name || `${pkg.carrier.charAt(0).toUpperCase() + pkg.carrier.slice(1).toLowerCase()} Package`,
      trackingNumber: pkg.trackingNumber,
      carrier: pkg.carrier,
      status: pkg.status,
      deliveryTime: pkg.status === 'delivered' && pkg.actualDelivery
        ? new Date(pkg.actualDelivery).toLocaleString('en-US', { timeZone: 'America/New_York' })
        : undefined,
      poNumber: pkg.poNumber || undefined,
      packageId: pkg.id,
    }).catch(() => console.error('[protrack] delivery notification failed'));
  }
}
