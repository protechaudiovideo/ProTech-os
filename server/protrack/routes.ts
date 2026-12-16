// ProTrack's own routes (the app's server/routes.ts), run on Express 4 inside ProTech OS (see ./index.ts).
// Kept as the app wrote them, with these ProTech OS changes:
//  - Sign-in is ProTech OS's (D-07): req.user is the signed-in person's ProTrack row (protech-auth.ts); the app's
//    login, sign-up, logout, seeded admin (A-TRK-01/02) and user admin (TRK-008) are gone — Admin → Users.
//  - Admin powers need ProTrack manage; the app's normal user is edit; view only reads (index.ts).
//  - Slack and web push → ProTech OS notifications (D-16, ./notify.ts), awaited.
//  - Request bodies are checked against an allowlist (audit A-TRK-05); the photo rule for processing applies to the
//    app too, not only to bots, as one shared check (A-TRK-08, rule: 1 photo); refreshing an archived or picked-up
//    package leaves it alone (A-TRK-09); photo writes are atomic and assigning a photo is audited (A-TRK-23).
//  - Photos are private ProTech OS files behind login (A-TRK-03, Q12): ./objects.ts.
//  - Email scans go through one reconciliation service and one lock (A-TRK-06/07, ./scan.ts); the Gmail connection
//    uses ProTech's Google OAuth client with a one-time state stored in Postgres, and tokens are sealed.
//  - Not carried over (audit A-TRK-12): the keep-alive cron URL (a ProTech OS job replaces it), the Amazon cookie
//    sync routes, web push subscribe routes, and the unused bulk "mark picked up" route.
//  - GET /api/external/packages answers only the Projects module inside ProTech OS (private loopback with a
//    per-process key, ./projects-link.ts); it is not reachable from outside.
import type { Express, Request, RequestHandler } from "express4";
import { type Server } from "http";
import { eq, lt, sql } from "drizzle-orm";
import { z } from "zod";
import { formatEastern } from "@shared/protrack/eastern";
import { carrierEnum, gmailOauthStates, type AuditAction, type Package } from "@shared/schema/protrack";
import { env } from "../env";
import { sha256, randomToken } from "../lib/crypto";
import { storage } from "./storage";
import { db } from "./db";
import { setupAuth, isAuthenticated } from "./auth";
import {
  getGmailConnectionStatus,
  getGmailAuthUrl,
  exchangeCodeForTokens,
  getGmailUserEmail,
  isGmailConfigured,
  sealToken,
} from "./gmail";
import { sendPackageStatusNotification, sendPickupNotification, sendPhotoUploadNotification, sendProcessedNotification, sendPickedUpStatusNotification, sendNewPackageNotification } from "./notify";
import { fetchTrackingData } from "./tracking";
import { registerObjectStorageRoutes, isPhotoPath } from "./objects";
import { isInternalProjectsKey } from "./projects-key";
import { assertPackageTransition, TransitionError } from "./transitions";
import { isScanOverdue, requestScan, runEmailScan } from "./scan";
import { resolveMail, reviewMail } from './mail-intake';
import { scanState } from "@shared/schema/protrack";

const processedPackagesQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(20).default(20),
  search: z.string().trim().max(200).optional(),
  carrier: z.enum(carrierEnum).optional(),
  label: z.string().trim().min(1).max(100).optional(),
});

// A-TRK-05: what each write may change. Everything else in a body is ignored (owner, status, photos, dates the
// server sets, ...): status goes through PATCH /status, photos through the photo routes.
const optionalText = (max: number) => z.string().max(max).nullable().optional();
const createPackageSchema = z.object({
  trackingNumber: z.string().trim().min(1).max(120),
  carrier: z.enum(carrierEnum),
  name: optionalText(500),
  description: optionalText(5000),
  poNumber: optionalText(500),
  deliveryLocation: optionalText(500),
  estimatedDelivery: z.coerce.date().nullable().optional(),
});
const packagePatchSchema = z.object({
  name: optionalText(500),
  description: optionalText(5000),
  trackingNumber: z.string().trim().max(120).optional(),
  carrier: z.enum(carrierEnum).optional(),
  poNumber: optionalText(500),
  deliveryLocation: optionalText(500),
  processedLocation: optionalText(200),
  isArchived: z.boolean().optional(),
  estimatedDelivery: z.union([z.string(), z.null()]).optional(),
  nameManuallyEdited: z.boolean().optional(),
});
const labelSchema = z.object({ name: z.string().trim().min(1).max(100), color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional() });
const labelPatchSchema = z.object({ name: z.string().trim().min(1).max(100).optional(), color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional() });
const unassignedPatchSchema = z.object({ notes: z.string().max(2000).nullable().optional() });
const idList = z.array(z.string().min(1).max(100)).min(1).max(500);
const emailSettingsSchema = z.object({
  emailScanEnabled: z.boolean().optional(),
  emailScanInterval: z.enum(['manual', '15min', '30min', '1hour', '6hours', 'daily']).optional(),
});

// Helper function to log audit events
async function logAudit(
  userId: string,
  action: AuditAction,
  entityType: string,
  entityId?: string,
  details?: string,
  ipAddress?: string
) {
  try {
    await storage.createAuditLog({ userId, action, entityType, entityId, details, ipAddress });
  } catch {
    console.error("[protrack] Failed to create audit log");
  }
}

// Helper to get client IP from request
function getClientIp(req: any): string | undefined {
  return req.ip || req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.connection?.remoteAddress;
}

// Middleware to check if user is admin (ProTrack manage in ProTech OS)
const isAdmin: RequestHandler = async (req: any, res, next) => {
  if (!req.user?.id) return res.status(401).json({ message: "Unauthorized" });
  if (req.user.role !== 'admin') return res.status(403).json({ message: "Admin access required" });
  next();
};

const notifyFailure = () => console.error("[protrack] notification failed");

/** The redirect address Google sends the admin back to after "Connect Gmail". */
function gmailRedirectUri(req: Request): string {
  const base = env().APP_URL ?? `${req.protocol}://${req.headers['x-forwarded-host'] ?? req.headers.host}`;
  return `${base.replace(/\/$/, '')}/api/protrack/gmail/callback`;
}

export async function registerRoutes(
  httpServer: Server,
  app: Express
): Promise<Server> {
  // ProTech OS sign-in (D-07)
  await setupAuth(app);

  // Photo uploads and downloads, behind login (A-TRK-03)
  registerObjectStorageRoutes(app);


  // Auth routes
  app.get('/api/auth/user', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.id;
      const user = await storage.getUser(userId);
      if (!user) return res.status(404).json({ message: "User not found" });
      // Credentials and encrypted vendor sessions must never reach the browser.
      const {
        gmailAccessToken, gmailRefreshToken, gmailTokenExpiry, coreUserId, ...publicUser
      } = user;
      res.json({ ...publicUser, role: req.user.role });
    } catch (error) {
      console.error("Error fetching user");
      res.status(500).json({ message: "Failed to fetch user" });
    }
  });

  // Get user info by ID (for displaying processor name, etc.)
  app.get('/api/users/:userId', isAuthenticated, async (req: any, res) => {
    try {
      const user = await storage.getUser(req.params.userId);
      if (!user) {
        return res.status(404).json({ message: "User not found" });
      }
      // Return only safe info
      res.json({
        id: user.id,
        firstName: user.firstName,
        lastName: user.lastName,
        email: user.email,
      });
    } catch (error) {
      console.error("Error fetching user");
      res.status(500).json({ message: "Failed to fetch user" });
    }
  });

  // Audit log routes (admin only)
  app.get('/api/admin/audit-logs', isAuthenticated, isAdmin, async (req: any, res) => {
    try {
      const { action, userId, startDate, endDate, search } = req.query;
      const parsedLimit = parseInt(req.query.limit as string);
      const limit = Number.isFinite(parsedLimit) ? Math.min(Math.max(parsedLimit, 1), 1000) : 200;

      const actions = typeof action === 'string' && action.trim()
        ? action.split(',').map((a: string) => a.trim()).filter(Boolean) as AuditAction[]
        : undefined;

      const parseDate = (value: unknown): Date | undefined => {
        if (typeof value !== 'string' || !value) return undefined;
        const d = new Date(value);
        return isNaN(d.getTime()) ? undefined : d;
      };

      const filters = {
        actions,
        userId: typeof userId === 'string' && userId.trim() ? userId.trim() : undefined,
        startDate: parseDate(startDate),
        endDate: parseDate(endDate),
        search: typeof search === 'string' && search.trim() ? search.trim() : undefined,
        limit,
      };

      const logs = await storage.getAuditLogs(filters);

      // Build a user lookup map once to avoid N queries
      const allUsers = await storage.getAllUsers();
      const userMap = new Map(allUsers.map((u) => [u.id, u]));

      const enrichedLogs = logs.map((log) => {
        const user = userMap.get(log.userId);
        return {
          ...log,
          userName: user ? `${user.firstName || ''} ${user.lastName || ''}`.trim() || user.email : 'Unknown',
          userEmail: user?.email,
        };
      });

      res.json(enrichedLogs);
    } catch (error) {
      console.error("Error fetching audit logs:", error);
      res.status(500).json({ message: "Failed to fetch audit logs" });
    }
  });

  // Package routes (shared across all users)
  app.get('/api/packages', isAuthenticated, async (req: any, res) => {
    try {
      const [pkgs, labelsMap] = await Promise.all([
        storage.getPackages(),
        storage.getAllPackageLabelsMap(),
      ]);
      const packagesWithLabels = pkgs.map(pkg => ({
        ...pkg,
        labels: labelsMap[pkg.id] || [],
      }));
      res.json(packagesWithLabels);
    } catch (error) {
      console.error("Error fetching packages:", error);
      res.status(500).json({ message: "Failed to fetch packages" });
    }
  });

  // Opening Amazon directly can trigger the native Amazon app through a universal
  // link. Redirecting from our authenticated origin keeps the request in the
  // browser context while still taking the user to Amazon's order-details page.
  app.get('/api/amazon-orders/:orderId/open', isAuthenticated, (req: any, res) => {
    const orderId = req.params.orderId;
    if (!/^\d{3}-\d{7}-\d{7}$/.test(orderId)) {
      return res.status(400).json({ message: "Invalid Amazon order number" });
    }

    res.set("Cache-Control", "no-store");
    return res.redirect(
      302,
      `https://www.amazon.com/gp/your-account/order-details?orderID=${encodeURIComponent(orderId)}&nodl=1`,
    );
  });

  app.get('/api/packages/active', isAuthenticated, async (_req: any, res) => {
    try {
      const pkgs = await storage.getActivePackages();
      const labelsMap = await storage.getPackageLabelsMapForIds(pkgs.map(pkg => pkg.id));
      res.json(pkgs.map(pkg => ({
        ...pkg,
        labels: labelsMap[pkg.id] || [],
      })));
    } catch (error) {
      console.error("Error fetching active packages:", error);
      res.status(500).json({ message: "Failed to fetch active packages" });
    }
  });

  app.get('/api/packages/counts', isAuthenticated, async (_req: any, res) => {
    try {
      res.json(await storage.getPackageStatusCounts());
    } catch (error) {
      console.error("Error fetching package counts:", error);
      res.status(500).json({ message: "Failed to fetch package counts" });
    }
  });

  app.get('/api/packages/processed', isAuthenticated, async (req: any, res) => {
    try {
      const query = processedPackagesQuerySchema.parse(req.query);
      const offset = (query.page - 1) * query.limit;
      const result = await storage.getProcessedPackagesPage({
        search: query.search || undefined,
        carrier: query.carrier,
        labelId: query.label,
        limit: query.limit,
        offset,
      });
      const labelsMap = await storage.getPackageLabelsMapForIds(result.packages.map(pkg => pkg.id));
      const totalPages = Math.max(1, Math.ceil(result.total / query.limit));

      res.json({
        packages: result.packages.map(pkg => ({
          ...pkg,
          labels: labelsMap[pkg.id] || [],
        })),
        total: result.total,
        page: query.page,
        pageSize: query.limit,
        totalPages,
      });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: "Invalid processed package query", errors: error.issues });
      }
      console.error("Error fetching processed packages:", error);
      res.status(500).json({ message: "Failed to fetch processed packages" });
    }
  });

  app.post('/api/packages', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.id;

      const validatedData = {
        ...createPackageSchema.parse(req.body),
        userId,
        status: 'pending' as const,
        fromEmail: false,
      };

      // Check if package with this tracking number already exists (shared across all users)
      const existing = await storage.getPackageByTrackingNumber(validatedData.trackingNumber);
      if (existing) {
        return res.status(400).json({ message: "Package with this tracking number already exists" });
      }

      const pkg = await storage.createPackage(validatedData);

      // Fetch tracking data immediately
      const trackingData = await fetchTrackingData(pkg.trackingNumber, pkg.carrier);

      let finalPkg = pkg;

      if (trackingData) {
        // Update package with real status
        const updated = await storage.updatePackage(pkg.id, {
          status: trackingData.status,
          currentLocation: trackingData.currentLocation,
          estimatedDelivery: trackingData.estimatedDelivery,
          actualDelivery: trackingData.status === 'delivered' ? new Date() : undefined,
          lastUpdated: new Date(),
        });
        finalPkg = updated || pkg;

        // Create tracking events from fetched data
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
      } else {
        // No tracking data, create initial event
        await storage.createTrackingEvent({
          packageId: pkg.id,
          status: 'pending',
          description: 'Package tracking started',
          timestamp: new Date(),
        });
      }

      // Send notification for new package
      await sendPackageStatusNotification(userId, finalPkg);

      await sendNewPackageNotification({
        packageName: finalPkg.name || 'Unnamed Package',
        trackingNumber: finalPkg.trackingNumber,
        carrier: finalPkg.carrier,
        addedTime: new Date().toLocaleString('en-US', { timeZone: 'America/New_York' }),
        poNumber: finalPkg.poNumber || undefined,
        source: 'manual',
        packageId: finalPkg.id,
      }).catch(notifyFailure);

      // Log the creation
      await logAudit(userId, 'create', 'package', finalPkg.id,
        `Created package: ${finalPkg.trackingNumber} (${finalPkg.carrier})`, getClientIp(req));

      res.status(201).json(finalPkg);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: "Invalid package data", errors: error.issues });
      }
      console.error("Error creating package:", (error as Error)?.message);
      res.status(500).json({ message: "Failed to create package" });
    }
  });

  // ProTech OS (Ben, Dec 13): returns going back to vendors have their own tab instead of the receiving feed. Each
  // carries what the purchase return says (item, vendor, RMA, refund status, never an amount); only people with
  // Purchasing view get the link to open it.
  app.get('/api/packages/returns', isAuthenticated, async (req: any, res) => {
    try {
      const pkgs = await storage.getReturnPackages();
      const ids = pkgs.map((p) => p.id);
      const rows = ids.length ? (await db.execute(sql`
        select id, package_id, item_name, quantity, vendor, rma_number, status, order_id, shipped_at, delivered_at, refund_checked_at
        from purchasing.returns where package_id in (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})
        order by created_at desc`)).rows as Array<Record<string, any>> : [];
      const principal = req.principal as { access?: Record<string, string>; isAdmin?: boolean } | undefined;
      const canOpenReturn = !!principal && (principal.isAdmin || ['view', 'edit', 'manage'].includes(principal.access?.purchasing ?? 'none'));
      res.json({
        canOpenReturn,
        canEdit: !!principal && ['edit', 'manage'].includes(principal.access?.protrack ?? 'none'),
        packages: pkgs.map((pkg) => {
          const r = rows.find((x) => x.package_id === pkg.id);
          const since = r?.shipped_at ?? pkg.createdAt;
          return {
            ...pkg,
            purchaseReturn: r ? {
              id: r.id, itemName: r.item_name, quantity: r.quantity, vendor: r.vendor, rmaNumber: r.rma_number, status: r.status, orderId: r.order_id,
              shippedAt: r.shipped_at, deliveredAt: r.delivered_at, refundChecked: !!r.refund_checked_at,
            } : null,
            daysSinceDropOff: since ? Math.max(0, Math.floor((Date.now() - new Date(since).getTime()) / 86_400_000)) : null,
          };
        }),
      });
    } catch (error) {
      console.error("Error fetching return packages:", (error as Error)?.message);
      res.status(500).json({ message: "Failed to fetch return packages" });
    }
  });

  // "This is a return" (or not) on a package, by hand: it moves between the receiving feed and the Returns tab.
  app.post('/api/packages/:id/return', isAuthenticated, async (req: any, res) => {
    try {
      const body = z.object({ isReturn: z.boolean() }).parse(req.body ?? {});
      const pkg = await storage.getPackage(req.params.id);
      if (!pkg) return res.status(404).json({ message: "Package not found" });
      if (pkg.isReturn === body.isReturn) return res.json(pkg);
      const updated = await storage.updatePackage(pkg.id, { isReturn: body.isReturn });
      await logAudit(req.user.id, 'update', 'package', pkg.id, body.isReturn ? `Marked as a return: ${pkg.trackingNumber}` : `No longer a return: ${pkg.trackingNumber}`, getClientIp(req));
      res.json(updated);
    } catch (error) {
      if (error instanceof z.ZodError) return res.status(400).json({ message: "Say whether it is a return" });
      console.error("Error marking a return:", (error as Error)?.message);
      res.status(500).json({ message: "Failed to update the package" });
    }
  });

  app.get('/api/packages/:id', isAuthenticated, async (req: any, res) => {
    try {
      const pkg = await storage.getPackage(req.params.id);
      if (!pkg) {
        return res.status(404).json({ message: "Package not found" });
      }
      res.json(pkg);
    } catch (error) {
      console.error("Error fetching package:", error);
      res.status(500).json({ message: "Failed to fetch package" });
    }
  });

  app.patch('/api/packages/:id', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.id;
      const pkg = await storage.getPackage(req.params.id);

      if (!pkg) {
        return res.status(404).json({ message: "Package not found" });
      }

      // A-TRK-05: only the fields the app's screens edit.
      const parsedBody = packagePatchSchema.safeParse(req.body);
      if (!parsedBody.success) {
        return res.status(400).json({ message: "Invalid package data", errors: parsedBody.error.issues });
      }
      if (parsedBody.data.trackingNumber) {
        const duplicate = await storage.getPackageByTrackingNumber(parsedBody.data.trackingNumber);
        if (duplicate && duplicate.id !== pkg.id) {
          return res.status(400).json({ message: "Package with this tracking number already exists" });
        }
      }
      // Sanitize processedLocation - reject sentinel values and trim
      const updates: Record<string, any> = { ...parsedBody.data };
      if (updates.processedLocation !== undefined) {
        if (typeof updates.processedLocation === 'string') {
          updates.processedLocation = updates.processedLocation.trim();
          if (updates.processedLocation === '__custom' || updates.processedLocation === '') {
            delete updates.processedLocation;
          }
        }
      }
      if (updates.estimatedDelivery !== undefined) {
        updates.estimatedDelivery = updates.estimatedDelivery ? new Date(updates.estimatedDelivery) : null;
      }

      // Mark name as manually edited when user changes it
      if (updates.name !== undefined && updates.nameManuallyEdited === undefined) {
        updates.nameManuallyEdited = true;
      }

      // Require at least 1 photo before marking as picked up (archiving)
      if (updates.isArchived === true && !pkg.isArchived) {
        const photoCount = pkg.photos ? pkg.photos.length : 0;
        if (photoCount < 1) {
          return res.status(400).json({
            message: "At least 1 photo required before marking as picked up",
            code: "PHOTOS_REQUIRED"
          });
        }
      }

      const wasArchived = pkg.isArchived;
      const oldStatus = pkg.status;
      const oldProcessedLocation = pkg.processedLocation;
      const oldName = pkg.name;
      const oldTracking = pkg.trackingNumber;
      const oldCarrier = pkg.carrier;
      const oldPoNumber = pkg.poNumber;
      const oldPhotoCount = pkg.photos ? pkg.photos.length : 0;
      const updated = await storage.updatePackage(req.params.id, updates);

      if (updated && updated.status !== oldStatus) {
        await sendPackageStatusNotification(userId, updated, oldStatus);
      }

      // Create tracking event when storage location is changed
      if (updated && updates.processedLocation && updates.processedLocation !== oldProcessedLocation) {
        const locationLabels: Record<string, string> = { locker: 'Locker', on_site: 'On-Site', van: 'Van' };
        await storage.createTrackingEvent({
          packageId: pkg.id,
          status: updated.status,
          description: `Storage location changed to ${locationLabels[updates.processedLocation] || updates.processedLocation}`,
          timestamp: new Date(),
        });
      }

      // Send pickup notification when package is newly archived
      if (updated && !wasArchived && updated.isArchived) {
        const pickedUpTime = formatEastern(new Date(), 'MMM d, yyyy h:mm a');
        await sendPickupNotification({
          packageName: updated.name || 'Unnamed Package',
          trackingNumber: updated.trackingNumber,
          carrier: updated.carrier,
          pickedUpTime,
          photos: updated.photos || [],
          poNumber: updated.poNumber || undefined,
          packageId: updated.id,
        }).catch(notifyFailure);
      }

      // Log appropriate action(s) based on what changed
      if (updated) {
        const carrierNames: Record<string, string> = { fedex: 'FedEx', ups: 'UPS', usps: 'USPS', amazon: 'Amazon', other: 'Other' };
        const statusLabels: Record<string, string> = { pending: 'Pending', in_transit: 'In Transit', out_for_delivery: 'Out for Delivery', delivered: 'Delivered', picked_up: 'Picked Up', processed: 'Processed', exception: 'Exception', canceled: 'Canceled' };
        const locationLabels: Record<string, string> = { locker: 'Locker', on_site: 'On-Site', van: 'Van' };
        const defaultName = `${carrierNames[updated.carrier] || 'Unknown'} Package`;
        const displayName = updated.name || defaultName;
        const ip = getClientIp(req);
        const pkgInfo = (summary: string) => `${displayName}|${updated.trackingNumber}|${summary}`;
        const newPhotoCount = updated.photos ? updated.photos.length : 0;

        if (!wasArchived && updated.isArchived) {
          await logAudit(userId, 'archive', 'package', req.params.id, pkgInfo('Marked as picked up'), ip);
        } else if (wasArchived && !updated.isArchived) {
          await logAudit(userId, 'unarchive', 'package', req.params.id, pkgInfo('Restored from picked up'), ip);
        } else if (updated.status === 'processed' && oldStatus !== 'processed') {
          const loc = updated.processedLocation ? (locationLabels[updated.processedLocation] || updated.processedLocation) : 'unspecified';
          await logAudit(userId, 'process', 'package', req.params.id, pkgInfo(`Stored in ${loc}`), ip);
        } else if (updated.status === 'canceled' && oldStatus !== 'canceled') {
          await logAudit(userId, 'cancel', 'package', req.params.id, pkgInfo('Order canceled'), ip);
        } else if (oldStatus === 'canceled' && updated.status !== 'canceled') {
          await logAudit(userId, 'restore', 'package', req.params.id, pkgInfo(`Restored to ${statusLabels[updated.status] || updated.status}`), ip);
        } else {
          // Granular field-level change logging
          let loggedSomething = false;

          if (updates.name !== undefined && (updated.name || '') !== (oldName || '')) {
            await logAudit(userId, 'rename', 'package', req.params.id, pkgInfo(`Renamed from "${oldName || defaultName}" to "${updated.name || defaultName}"`), ip);
            loggedSomething = true;
          }
          if (updates.trackingNumber !== undefined && updated.trackingNumber !== oldTracking) {
            await logAudit(userId, 'edit_tracking', 'package', req.params.id, pkgInfo(`Tracking number changed from ${oldTracking} to ${updated.trackingNumber}`), ip);
            loggedSomething = true;
          }
          if (updates.processedLocation !== undefined && updated.processedLocation !== oldProcessedLocation) {
            const newLoc = updated.processedLocation ? (locationLabels[updated.processedLocation] || updated.processedLocation) : 'cleared';
            await logAudit(userId, 'edit_location', 'package', req.params.id, pkgInfo(`Storage location changed to ${newLoc}`), ip);
            loggedSomething = true;
          }
          if (updates.status !== undefined && updated.status !== oldStatus) {
            await logAudit(userId, 'edit_status', 'package', req.params.id, pkgInfo(`Status changed from ${statusLabels[oldStatus] || oldStatus} to ${statusLabels[updated.status] || updated.status}`), ip);
            loggedSomething = true;
          }
          if (updates.carrier !== undefined && updated.carrier !== oldCarrier) {
            await logAudit(userId, 'update', 'package', req.params.id, pkgInfo(`Carrier changed from ${carrierNames[oldCarrier] || oldCarrier} to ${carrierNames[updated.carrier] || updated.carrier}`), ip);
            loggedSomething = true;
          }
          if (updates.poNumber !== undefined && (updated.poNumber || '') !== (oldPoNumber || '')) {
            await logAudit(userId, 'update', 'package', req.params.id, pkgInfo(`P.O. number changed from "${oldPoNumber || 'none'}" to "${updated.poNumber || 'none'}"`), ip);
            loggedSomething = true;
          }
          if (newPhotoCount > oldPhotoCount) {
            await logAudit(userId, 'add_photo', 'package', req.params.id, pkgInfo(`${newPhotoCount - oldPhotoCount} photo(s) added (now ${newPhotoCount})`), ip);
            loggedSomething = true;
          } else if (newPhotoCount < oldPhotoCount) {
            await logAudit(userId, 'remove_photo', 'package', req.params.id, pkgInfo(`${oldPhotoCount - newPhotoCount} photo(s) removed (now ${newPhotoCount})`), ip);
            loggedSomething = true;
          }

          if (!loggedSomething) {
            await logAudit(userId, 'update', 'package', req.params.id, pkgInfo('Details updated'), ip);
          }
        }
      }

      res.json(updated);
    } catch (error) {
      console.error("Error updating package:", (error as Error)?.message);
      res.status(500).json({ message: "Failed to update package" });
    }
  });

  // Manual status update with tracking event
  app.patch('/api/packages/:id/status', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.id;
      const pkg = await storage.getPackage(req.params.id);

      if (!pkg) {
        return res.status(404).json({ message: "Package not found" });
      }

      const { status, processedLocation } = req.body;
      if (!status || !['pending', 'in_transit', 'out_for_delivery', 'delivered', 'picked_up', 'processed', 'exception', 'canceled'].includes(status)) {
        return res.status(400).json({ message: "Invalid status" });
      }

      const oldStatus = pkg.status;
      if (status === oldStatus && !processedLocation) {
        return res.json(pkg);
      }

      if (processedLocation !== undefined && (typeof processedLocation !== 'string' || processedLocation.length > 200)) {
        return res.status(400).json({ message: "Invalid storage location" });
      }
      // A-TRK-08: the same lifecycle check as the bot tools (location to process; photo rule; photo to pick up).
      if (status !== oldStatus) {
        try {
          const settings = await storage.getAppSettings();
          assertPackageTransition(pkg, status, status === 'processed' ? processedLocation : undefined, settings.photoRequiredForProcessing ?? true);
        } catch (e) {
          if (e instanceof TransitionError) return res.status(400).json({ message: e.message, code: e.code });
          throw e;
        }
      }

      // Update package status
      const updateData: any = { status };
      if (status === 'delivered') {
        updateData.actualDelivery = new Date();
      }
      if (status === 'processed' && processedLocation) {
        updateData.processedLocation = processedLocation;
        updateData.processedBy = userId;
      }

      const updated = await storage.updatePackage(req.params.id, updateData);

      // Create tracking event for manual status change
      const statusDescriptions: Record<string, string> = {
        pending: 'Marked as pending',
        in_transit: 'Marked as in transit',
        out_for_delivery: 'Marked as out for delivery',
        delivered: 'Marked as delivered',
        picked_up: 'Marked as picked up',
        processed: 'Marked as processed',
        exception: 'Marked as exception',
      };

      // Include location in description for processed status
      const locationLabels: Record<string, string> = { locker: 'Locker', on_site: 'On-Site', van: 'Van' };
      let eventDescription = statusDescriptions[status] || `Status changed to ${status}`;
      if (status === 'processed' && processedLocation) {
        eventDescription = `Processed - stored in ${locationLabels[processedLocation] || processedLocation}`;
      }

      await storage.createTrackingEvent({
        packageId: pkg.id,
        status,
        description: eventDescription,
        timestamp: new Date(),
      });

      if (updated) {
        await sendPackageStatusNotification(userId, updated, oldStatus);

        // Log status change with appropriate action type
        const carrierNames: Record<string, string> = { fedex: 'FedEx', ups: 'UPS', usps: 'USPS', amazon: 'Amazon', other: 'Other' };
        const statusLabels: Record<string, string> = { pending: 'Pending', in_transit: 'In Transit', out_for_delivery: 'Out for Delivery', delivered: 'Delivered', picked_up: 'Picked Up', processed: 'Processed', exception: 'Exception', canceled: 'Canceled' };
        const locationLabels: Record<string, string> = { locker: 'Locker', on_site: 'On-Site', van: 'Van' };
        const defaultName = `${carrierNames[updated.carrier] || 'Unknown'} Package`;
        const displayName = updated.name || defaultName;
        const ip = getClientIp(req);
        const pkgInfo = (summary: string) => `${displayName}|${updated.trackingNumber}|${summary}`;
        if (status === 'processed' && oldStatus !== 'processed') {
          const loc = processedLocation ? (locationLabels[processedLocation] || processedLocation) : 'unspecified';
          await logAudit(userId, 'process', 'package', req.params.id, pkgInfo(`Stored in ${loc}`), ip);
          // Send Slack notification for processed package
          const processedTime = formatEastern(new Date(), 'MMM d, h:mm a');
          await sendProcessedNotification({
            packageName: updated.name || defaultName,
            trackingNumber: updated.trackingNumber,
            carrier: updated.carrier,
            processedTime,
            poNumber: updated.poNumber || undefined,
            packageId: updated.id,
          }).catch(notifyFailure);
        } else if (status === 'canceled' && oldStatus !== 'canceled') {
          await logAudit(userId, 'cancel', 'package', req.params.id, pkgInfo('Order canceled'), ip);
        } else if (oldStatus === 'canceled' && status !== 'canceled') {
          await logAudit(userId, 'restore', 'package', req.params.id, pkgInfo(`Restored to ${statusLabels[status] || status}`), ip);
        } else if (status === 'picked_up' && oldStatus !== 'picked_up') {
          await logAudit(userId, 'edit_status', 'package', req.params.id, pkgInfo(`Status changed from ${statusLabels[oldStatus] || oldStatus} to Picked Up`), ip);
          // Send Slack notification for picked up package
          const pickedUpTime = formatEastern(new Date(), 'MMM d, h:mm a');
          await sendPickedUpStatusNotification({
            packageName: updated.name || defaultName,
            trackingNumber: updated.trackingNumber,
            carrier: updated.carrier,
            pickedUpTime,
            poNumber: updated.poNumber || undefined,
            packageId: updated.id,
          }).catch(notifyFailure);
        } else {
          await logAudit(userId, 'edit_status', 'package', req.params.id, pkgInfo(`Status changed from ${statusLabels[oldStatus] || oldStatus} to ${statusLabels[status] || status}`), ip);
        }
      }

      res.json(updated);
    } catch (error) {
      console.error("Error updating package status:", error);
      res.status(500).json({ message: "Failed to update package status" });
    }
  });

  app.delete('/api/packages/:id', isAuthenticated, async (req: any, res) => {
    try {
      const pkg = await storage.getPackage(req.params.id);

      if (!pkg) {
        return res.status(404).json({ message: "Package not found" });
      }

      await storage.deletePackage(req.params.id);

      // Log the deletion
      const carrierNames: Record<string, string> = { fedex: 'FedEx', ups: 'UPS', usps: 'USPS', amazon: 'Amazon', other: 'Other' };
      const defaultName = `${carrierNames[pkg.carrier] || 'Unknown'} Package`;
      const packageInfo = `${pkg.name || defaultName}|${pkg.trackingNumber}`;
      await logAudit(req.user.id, 'delete', 'package', req.params.id, packageInfo, getClientIp(req));

      res.status(204).send();
    } catch (error) {
      console.error("Error deleting package:", error);
      res.status(500).json({ message: "Failed to delete package" });
    }
  });

  // Bulk delete packages (shared across all users)
  app.post('/api/packages/bulk-delete', isAuthenticated, async (req: any, res) => {
    try {
      const parsedIds = idList.safeParse(req.body?.packageIds);
      const packageIds = parsedIds.success ? parsedIds.data : [];

      if (!parsedIds.success) {
        return res.status(400).json({ message: "Package IDs array required" });
      }

      let deletedCount = 0;
      const carrierNames: Record<string, string> = { fedex: 'FedEx', ups: 'UPS', usps: 'USPS', amazon: 'Amazon', other: 'Other' };
      const deletedPackages: { name: string; trackingNumber: string }[] = [];
      for (const pkgId of packageIds) {
        const pkg = await storage.getPackage(pkgId);
        if (pkg) {
          const defaultName = `${carrierNames[pkg.carrier] || 'Unknown'} Package`;
          deletedPackages.push({ name: pkg.name || defaultName, trackingNumber: pkg.trackingNumber });
          await storage.deletePackage(pkgId);
          deletedCount++;
        }
      }

      // Log bulk deletion with package details
      if (deletedCount > 0) {
        const packageDetails = deletedPackages.map(p => `${p.name}|${p.trackingNumber}`).join(', ');
        await logAudit(req.user.id, 'bulk_delete', 'package', undefined, packageDetails, getClientIp(req));
      }

      res.json({ deleted: deletedCount });
    } catch (error) {
      console.error("Error bulk deleting packages:", error);
      res.status(500).json({ message: "Failed to delete packages" });
    }
  });

  // Bulk process packages (mark as processed)
  app.post('/api/packages/bulk-process', isAuthenticated, async (req: any, res) => {
    try {
      const parsedIds = idList.safeParse(req.body?.packageIds);
      const packageIds = parsedIds.success ? parsedIds.data : [];
      const { processedLocation } = req.body;

      if (!parsedIds.success) {
        return res.status(400).json({ message: "Package IDs array required" });
      }

      if (!processedLocation || typeof processedLocation !== 'string' || !processedLocation.trim() || processedLocation === '__custom' || processedLocation.length > 200) {
        return res.status(400).json({
          message: "Location required when processing package",
          code: "LOCATION_REQUIRED"
        });
      }

      let processedCount = 0;
      const carrierNames: Record<string, string> = { fedex: 'FedEx', ups: 'UPS', usps: 'USPS', amazon: 'Amazon', other: 'Other' };
      const processedPackages: { name: string; trackingNumber: string }[] = [];

      const locationLabels: Record<string, string> = { locker: 'Locker', on_site: 'On-Site', van: 'Van' };

      const errors: string[] = [];
      // A-TRK-08: packages without a photo are skipped while the photo rule is on (the app always sent 0 here).
      const photoRequired = (await storage.getAppSettings()).photoRequiredForProcessing ?? true;
      const packagesWithoutPhotos: string[] = [];

      for (const pkgId of packageIds) {
        try {
          const pkg = await storage.getPackage(pkgId);
          if (pkg && photoRequired && !(pkg.photos || []).length) {
            packagesWithoutPhotos.push(pkg.name || pkg.trackingNumber);
          } else if (pkg) {
            await storage.updatePackage(pkgId, { status: 'processed', processedLocation, processedBy: req.user.id });
            const defaultName = `${carrierNames[pkg.carrier] || 'Unknown'} Package`;
            processedPackages.push({ name: pkg.name || defaultName, trackingNumber: pkg.trackingNumber });
            processedCount++;

            await storage.createTrackingEvent({
              packageId: pkg.id,
              status: 'processed',
              description: `Processed - stored in ${locationLabels[processedLocation] || processedLocation}`,
              timestamp: new Date(),
            });

            const processedTime = formatEastern(new Date(), 'MMM d, h:mm a');
            await sendProcessedNotification({
              packageName: pkg.name || defaultName,
              trackingNumber: pkg.trackingNumber,
              carrier: pkg.carrier,
              processedTime,
              poNumber: pkg.poNumber || undefined,
              packageId: pkg.id,
            }).catch(notifyFailure);
          } else {
            console.warn(`[bulk-process] Package not found: ${pkgId}`);
          }
        } catch (pkgError: any) {
          console.error(`[bulk-process] Error processing a package:`, pkgError?.message || pkgError);
          errors.push(pkgId);
        }
      }

      if (processedCount > 0) {
        const locationLabel = locationLabels[processedLocation] || processedLocation;
        const packageDetails = processedPackages.map(p => `${p.name}|${p.trackingNumber}|${locationLabel}`).join(', ');
        await logAudit(req.user.id, 'bulk_process', 'package', undefined, packageDetails, getClientIp(req));
      }

      if (processedCount === 0 && errors.length > 0) {
        return res.status(500).json({ message: "Failed to process packages", errors });
      }

      res.json({
        processed: processedCount,
        skippedForPhotos: packagesWithoutPhotos.length,
        skippedPackages: packagesWithoutPhotos,
        errors: errors.length > 0 ? errors : undefined
      });
    } catch (error: any) {
      console.error("[bulk-process] Error:", error?.message || error);
      res.status(500).json({ message: "Failed to process packages" });
    }
  });

  // Bulk unarchive packages (mark back to active)
  app.post('/api/packages/bulk-unarchive', isAuthenticated, async (req: any, res) => {
    try {
      const parsedIds = idList.safeParse(req.body?.packageIds);
      const packageIds = parsedIds.success ? parsedIds.data : [];

      if (!parsedIds.success) {
        return res.status(400).json({ message: "Package IDs array required" });
      }

      let unarchivedCount = 0;
      const carrierNames: Record<string, string> = { fedex: 'FedEx', ups: 'UPS', usps: 'USPS', amazon: 'Amazon', other: 'Other' };
      const unarchivedPackages: { name: string; trackingNumber: string }[] = [];

      for (const pkgId of packageIds) {
        const pkg = await storage.getPackage(pkgId);
        if (pkg) {
          // Handle archived packages OR processed packages (reset to active/delivered)
          if (pkg.isArchived || pkg.status === 'processed') {
            const updates: any = { isArchived: false };
            // If processed, reset status to delivered (most common prior state)
            if (pkg.status === 'processed') {
              updates.status = 'delivered';
            }
            await storage.updatePackage(pkgId, updates);
            const defaultName = `${carrierNames[pkg.carrier] || 'Unknown'} Package`;
            unarchivedPackages.push({ name: pkg.name || defaultName, trackingNumber: pkg.trackingNumber });
            unarchivedCount++;
          }
        }
      }

      // Log bulk unarchive with package details
      if (unarchivedCount > 0) {
        const packageDetails = unarchivedPackages.map(p => `${p.name}|${p.trackingNumber}`).join(', ');
        await logAudit(req.user.id, 'bulk_unarchive', 'package', undefined, packageDetails, getClientIp(req));
      }

      res.json({ unarchived: unarchivedCount });
    } catch (error) {
      console.error("Error bulk unarchiving packages:", error);
      res.status(500).json({ message: "Failed to unarchive packages" });
    }
  });

  // Refresh all packages at once (shared across all users)
  app.post('/api/packages/refresh-all', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.id;
      // Returns going back to a vendor are refreshed too (ProTech OS, Ben Dec 13).
      const packages = await storage.getPackages({ includeReturns: true });
      // Exclude archived and processed packages - processed packages should retain their status
      const activePackages = packages.filter(p => !p.isArchived && !['processed','canceled','picked_up','delivered'].includes(p.status));



      let refreshedCount = 0;
      const results: any[] = [];

      for (const pkg of activePackages) {
        try {
          const trackingData = await fetchTrackingData(pkg.trackingNumber, pkg.carrier, pkg.amazonTrackingUrl || undefined);

          if (trackingData) {
            const oldStatus = pkg.status;

            // Only set actualDelivery if transitioning to delivered AND not already set
            const shouldSetDeliveryTime = trackingData.status === 'delivered' && !pkg.actualDelivery;

            const updated = await storage.updatePackage(pkg.id, {
              status: trackingData.status,
              currentLocation: trackingData.currentLocation,
              estimatedDelivery: trackingData.estimatedDelivery,
              actualDelivery: shouldSetDeliveryTime ? new Date() : pkg.actualDelivery,
              lastUpdated: new Date(),
            });

            // Add tracking events
            const existingEvents = await storage.getTrackingEvents(pkg.id);
            if (existingEvents.length <= 1 || trackingData.status !== oldStatus) {
              for (const event of trackingData.events) {
                const exists = existingEvents.some(
                  e => e.status === event.status &&
                       new Date(e.timestamp).getTime() === event.timestamp.getTime()
                );

                if (!exists) {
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
            }

            if (updated && updated.status !== oldStatus) {
              // Re-fetch package to get latest data (including P.O. from email scan)
              const freshPkg = await storage.getPackage(pkg.id);
              if (freshPkg) {
                await sendPackageStatusNotification(userId, freshPkg, oldStatus);
              }
            }

            results.push(updated);
            refreshedCount++;
          }
        } catch (err) {
          console.error(`[refresh-all] Error refreshing a package:`, (err as Error)?.message);
        }
      }

      await logAudit(userId, 'refresh', 'package', undefined, `Refreshed tracking for ${refreshedCount} of ${activePackages.length} active package(s)`, getClientIp(req));

      res.json({ refreshed: refreshedCount, total: activePackages.length });
    } catch (error) {
      console.error("Error refreshing all packages:", error);
      res.status(500).json({ message: "Failed to refresh packages" });
    }
  });

  app.post('/api/packages/:id/refresh', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.id;
      const pkg = await storage.getPackage(req.params.id);

      if (!pkg) {
        return res.status(404).json({ message: "Package not found" });
      }

      // Don't refresh processed or canceled packages - they should retain their status.
      // A-TRK-09: nor archived or picked-up ones (the carrier would turn them back to "delivered").
      if (pkg.status === 'processed' || pkg.status === 'canceled' || pkg.status === 'picked_up' || pkg.status === 'delivered' || pkg.isArchived) {
        return res.json(pkg);
      }

      // Fetch tracking data from carrier
      const trackingData = await fetchTrackingData(pkg.trackingNumber, pkg.carrier, pkg.amazonTrackingUrl || undefined);

      if (trackingData) {
        const oldStatus = pkg.status;

        // Only set actualDelivery if transitioning to delivered AND not already set
        const shouldSetDeliveryTime = trackingData.status === 'delivered' && !pkg.actualDelivery;

        // Update package with new status and info
        const updated = await storage.updatePackage(req.params.id, {
          status: trackingData.status,
          currentLocation: trackingData.currentLocation,
          estimatedDelivery: trackingData.estimatedDelivery,
          actualDelivery: shouldSetDeliveryTime ? new Date() : pkg.actualDelivery,
          lastUpdated: new Date(),
        });

        // Clear existing events and add new ones
        const existingEvents = await storage.getTrackingEvents(pkg.id);

        // Only add events if we don't have any yet or if status changed
        if (existingEvents.length <= 1 || trackingData.status !== oldStatus) {
          for (const event of trackingData.events) {
            // Check if this event already exists (by timestamp and status)
            const exists = existingEvents.some(
              e => e.status === event.status &&
                   new Date(e.timestamp).getTime() === event.timestamp.getTime()
            );

            if (!exists) {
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
        }

        // Send notification if status changed
        if (updated && updated.status !== oldStatus) {
          // Re-fetch package to get latest data (including P.O. from email scan)
          const freshPkg = await storage.getPackage(pkg.id);
          if (freshPkg) {
            await sendPackageStatusNotification(userId, freshPkg, oldStatus);
          }
        }

        const refreshSummary = updated && updated.status !== oldStatus
          ? `Refreshed tracking — status changed from ${oldStatus} to ${updated.status}`
          : `Refreshed tracking — no status change`;
        await logAudit(userId, 'refresh', 'package', pkg.id, `${pkg.name}|${pkg.trackingNumber}|${refreshSummary}`, getClientIp(req));

        res.json(updated);
      } else {
        // No carrier response: preserve the last successful update time.
        await logAudit(userId, 'refresh', 'package', pkg.id, `${pkg.name}|${pkg.trackingNumber}|Refreshed tracking — no carrier data available`, getClientIp(req));
        res.json(pkg);
      }
    } catch (error) {
      console.error("Error refreshing package:", error);
      res.status(500).json({ message: "Failed to refresh package" });
    }
  });

  // Tracking events routes (shared across all users)
  app.get('/api/packages/:id/events', isAuthenticated, async (req: any, res) => {
    try {
      const pkg = await storage.getPackage(req.params.id);

      if (!pkg) {
        return res.status(404).json({ message: "Package not found" });
      }

      const events = await storage.getTrackingEvents(req.params.id);
      res.json(events);
    } catch (error) {
      console.error("Error fetching tracking events:", error);
      res.status(500).json({ message: "Failed to fetch tracking events" });
    }
  });

  // Package photo routes
  // Note: Packages are shared across all users, so no user-specific ownership check
  app.post('/api/packages/:id/photos', isAuthenticated, async (req: any, res) => {
    try {
      const pkg = await storage.getPackage(req.params.id);

      if (!pkg) {
        return res.status(404).json({ message: "Package not found" });
      }

      const { photoUrl } = req.body;
      if (!photoUrl) {
        return res.status(400).json({ message: "Photo URL is required" });
      }

      // Validate that photoUrl is from our object storage
      if (!isPhotoPath(photoUrl)) {
        return res.status(400).json({ message: "Invalid photo URL format" });
      }

      // A-TRK-23: appended in one statement, so two uploads at once both stay.
      const updated = await storage.appendPackagePhoto(req.params.id, photoUrl);
      const photoCount = updated?.photos?.length ?? 0;

      const carrierNames: Record<string, string> = { fedex: 'FedEx', ups: 'UPS', usps: 'USPS', amazon: 'Amazon', other: 'Other' };
      const photoDefaultName = `${carrierNames[pkg.carrier] || 'Unknown'} Package`;
      await logAudit(
        req.user.id,
        'add_photo',
        'package',
        req.params.id,
        `${pkg.name || photoDefaultName}|${pkg.trackingNumber}|Photo taken (now ${photoCount} photo(s))`,
        getClientIp(req),
      );
      await sendPhotoUploadNotification({
        packageName: pkg.name || `${carrierNames[pkg.carrier] || 'Unknown'} Package`,
        trackingNumber: pkg.trackingNumber,
        carrier: pkg.carrier,
        photoUrl: photoUrl,
        photoCount,
        poNumber: pkg.poNumber || undefined,
        packageId: pkg.id,
      }).catch(notifyFailure);

      res.json(updated);
    } catch (error) {
      console.error("Error adding photo:", (error as Error)?.message);
      res.status(500).json({ message: "Failed to add photo" });
    }
  });

  app.delete('/api/packages/:id/photos', isAuthenticated, async (req: any, res) => {
    try {
      const pkg = await storage.getPackage(req.params.id);

      if (!pkg) {
        return res.status(404).json({ message: "Package not found" });
      }

      const { photoUrl } = req.body;
      if (!photoUrl) {
        return res.status(400).json({ message: "Photo URL is required" });
      }

      // Validate that photoUrl is from our object storage
      if (typeof photoUrl !== 'string' || !photoUrl.startsWith('/objects/')) {
        return res.status(400).json({ message: "Invalid photo URL format" });
      }

      // A-TRK-23: removed in one statement. The file stays in storage (as in the app).
      const before = (pkg.photos || []).length;
      const updated = await storage.removePackagePhoto(req.params.id, photoUrl);
      const after = updated?.photos?.length ?? 0;

      if (after !== before) {
        const carrierNames: Record<string, string> = { fedex: 'FedEx', ups: 'UPS', usps: 'USPS', amazon: 'Amazon', other: 'Other' };
        const delDefaultName = `${carrierNames[pkg.carrier] || 'Unknown'} Package`;
        await logAudit(
          req.user.id,
          'remove_photo',
          'package',
          req.params.id,
          `${pkg.name || delDefaultName}|${pkg.trackingNumber}|Photo removed (now ${after} photo(s))`,
          getClientIp(req),
        );
      }

      res.json(updated);
    } catch (error) {
      console.error("Error removing photo:", (error as Error)?.message);
      res.status(500).json({ message: "Failed to remove photo" });
    }
  });

  // Unassigned photos routes
  app.get('/api/unassigned-photos', isAuthenticated, async (req: any, res) => {
    try {
      const photos = await storage.getUnassignedPhotos();
      res.json(photos);
    } catch (error) {
      console.error("Error fetching unassigned photos:", (error as Error)?.message);
      res.status(500).json({ message: "Failed to fetch unassigned photos" });
    }
  });

  app.post('/api/unassigned-photos', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.id;
      const { photoUrl, notes } = req.body;

      if (!photoUrl) {
        return res.status(400).json({ message: "Photo URL is required" });
      }

      // Validate that photoUrl is from our object storage
      if (!isPhotoPath(photoUrl)) {
        return res.status(400).json({ message: "Invalid photo URL format" });
      }
      if (notes !== undefined && notes !== null && (typeof notes !== 'string' || notes.length > 2000)) {
        return res.status(400).json({ message: "Invalid notes" });
      }

      const photo = await storage.createUnassignedPhoto({
        userId,
        photoUrl,
        notes: notes || null,
      });

      res.status(201).json(photo);
    } catch (error) {
      console.error("Error creating unassigned photo:", (error as Error)?.message);
      res.status(500).json({ message: "Failed to create unassigned photo" });
    }
  });

  app.patch('/api/unassigned-photos/:id', isAuthenticated, async (req: any, res) => {
    try {
      const photo = await storage.getUnassignedPhoto(req.params.id);

      if (!photo) {
        return res.status(404).json({ message: "Photo not found" });
      }

      // A-TRK-05: only the notes can change (the app let any field through, including the photo address).
      const changes = unassignedPatchSchema.safeParse(req.body);
      if (!changes.success) return res.status(400).json({ message: "Invalid photo data", errors: changes.error.issues });
      const updated = await storage.updateUnassignedPhoto(req.params.id, changes.data);
      res.json(updated);
    } catch (error) {
      console.error("Error updating unassigned photo:", (error as Error)?.message);
      res.status(500).json({ message: "Failed to update photo" });
    }
  });

  app.delete('/api/unassigned-photos/:id', isAuthenticated, async (req: any, res) => {
    try {
      const photo = await storage.getUnassignedPhoto(req.params.id);

      if (!photo) {
        return res.status(404).json({ message: "Photo not found" });
      }

      await storage.deleteUnassignedPhoto(req.params.id);
      res.status(204).send();
    } catch (error) {
      console.error("Error deleting unassigned photo:", (error as Error)?.message);
      res.status(500).json({ message: "Failed to delete photo" });
    }
  });

  // Assign unassigned photo to a package (A-TRK-23: one transaction with both rows locked, and audited)
  app.post('/api/unassigned-photos/:id/assign', isAuthenticated, async (req: any, res) => {
    try {
      const { packageId } = req.body;
      if (!packageId || typeof packageId !== 'string') {
        if (!(await storage.getUnassignedPhoto(req.params.id))) return res.status(404).json({ message: "Photo not found" });
        return res.status(400).json({ message: "Package ID is required" });
      }

      const carrierNames: Record<string, string> = { fedex: 'FedEx', ups: 'UPS', usps: 'USPS', amazon: 'Amazon', other: 'Other' };
      const result = await storage.assignUnassignedPhoto(req.params.id, packageId, req.user.id,
        (pkg, count) => `${pkg.name || `${carrierNames[pkg.carrier] || 'Unknown'} Package`}|${pkg.trackingNumber}|Photo linked from received photos (now ${count} photo(s))`,
        getClientIp(req));
      if ('error' in result) {
        return res.status(404).json({ message: result.error === 'photo' ? "Photo not found" : "Package not found" });
      }

      res.json({ message: "Photo assigned to package successfully" });
    } catch (error) {
      console.error("Error assigning photo to package:", (error as Error)?.message);
      res.status(500).json({ message: "Failed to assign photo to package" });
    }
  });


  // Label routes (shared across all users)
  app.get('/api/labels', isAuthenticated, async (req: any, res) => {
    try {
      const labels = await storage.getLabels();
      res.json(labels);
    } catch (error) {
      console.error("Error fetching labels:", error);
      res.status(500).json({ message: "Failed to fetch labels" });
    }
  });

  // Get all package-label mappings (efficient for filtering)
  app.get('/api/package-labels-map', isAuthenticated, async (req: any, res) => {
    try {
      const mappings = await storage.getAllPackageLabelMappings();
      res.json(mappings);
    } catch (error) {
      console.error("Error fetching package labels map:", error);
      res.status(500).json({ message: "Failed to fetch package labels" });
    }
  });

  app.post('/api/labels', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.id;
      const validatedData = { ...labelSchema.parse(req.body), userId };

      const label = await storage.createLabel(validatedData);
      res.status(201).json(label);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: "Invalid label data", errors: error.issues });
      }
      console.error("Error creating label:", (error as Error)?.message);
      res.status(500).json({ message: "Failed to create label" });
    }
  });

  app.patch('/api/labels/:id', isAuthenticated, async (req: any, res) => {
    try {
      const label = await storage.getLabel(req.params.id);

      if (!label) {
        return res.status(404).json({ message: "Label not found" });
      }

      const changes = labelPatchSchema.safeParse(req.body);
      if (!changes.success) return res.status(400).json({ message: "Invalid label data", errors: changes.error.issues });
      const updated = await storage.updateLabel(req.params.id, changes.data);
      res.json(updated);
    } catch (error) {
      console.error("Error updating label:", error);
      res.status(500).json({ message: "Failed to update label" });
    }
  });

  app.delete('/api/labels/:id', isAuthenticated, async (req: any, res) => {
    try {
      const label = await storage.getLabel(req.params.id);

      if (!label) {
        return res.status(404).json({ message: "Label not found" });
      }

      await storage.deleteLabel(req.params.id);
      res.status(204).send();
    } catch (error) {
      console.error("Error deleting label:", error);
      res.status(500).json({ message: "Failed to delete label" });
    }
  });

  // Package-Label routes (shared across all users)
  app.get('/api/packages/:id/labels', isAuthenticated, async (req: any, res) => {
    try {
      const pkg = await storage.getPackage(req.params.id);

      if (!pkg) {
        return res.status(404).json({ message: "Package not found" });
      }

      const labels = await storage.getPackageLabels(req.params.id);
      res.json(labels);
    } catch (error) {
      console.error("Error fetching package labels:", error);
      res.status(500).json({ message: "Failed to fetch package labels" });
    }
  });

  app.post('/api/packages/:packageId/labels/:labelId', isAuthenticated, async (req: any, res) => {
    try {
      const pkg = await storage.getPackage(req.params.packageId);
      const label = await storage.getLabel(req.params.labelId);

      if (!pkg) {
        return res.status(404).json({ message: "Package not found" });
      }
      if (!label) {
        return res.status(404).json({ message: "Label not found" });
      }

      const packageLabel = await storage.addLabelToPackage(req.params.packageId, req.params.labelId);
      const carrierNames: Record<string, string> = { fedex: 'FedEx', ups: 'UPS', usps: 'USPS', amazon: 'Amazon', other: 'Other' };
      await logAudit(
        req.user.id,
        'add_label',
        'package',
        req.params.packageId,
        `${pkg.name || `${carrierNames[pkg.carrier] || 'Unknown'} Package`}|${pkg.trackingNumber}|Tagged with label "${label.name}"`,
        getClientIp(req),
      );
      res.status(201).json(packageLabel);
    } catch (error) {
      console.error("Error adding label to package:", error);
      res.status(500).json({ message: "Failed to add label to package" });
    }
  });

  app.delete('/api/packages/:packageId/labels/:labelId', isAuthenticated, async (req: any, res) => {
    try {
      const pkg = await storage.getPackage(req.params.packageId);

      if (!pkg) {
        return res.status(404).json({ message: "Package not found" });
      }

      const removedLabel = await storage.getLabel(req.params.labelId);
      await storage.removeLabelFromPackage(req.params.packageId, req.params.labelId);
      const carrierNames: Record<string, string> = { fedex: 'FedEx', ups: 'UPS', usps: 'USPS', amazon: 'Amazon', other: 'Other' };
      await logAudit(
        req.user.id,
        'remove_label',
        'package',
        req.params.packageId,
        `${pkg.name || `${carrierNames[pkg.carrier] || 'Unknown'} Package`}|${pkg.trackingNumber}|Removed label "${removedLabel?.name || 'unknown'}"`,
        getClientIp(req),
      );
      res.status(204).send();
    } catch (error) {
      console.error("Error removing label from package:", error);
      res.status(500).json({ message: "Failed to remove label from package" });
    }
  });

  // Gmail OAuth routes with CSRF protection. ProTech OS: ProTech's Google OAuth client, the gmail.readonly and
  // email scopes only; the one-time state (5 minutes) is stored hashed in Postgres; tokens are sealed.
  app.get('/api/gmail/auth', isAuthenticated, isAdmin, async (req: any, res) => {
    try {
      if (!isGmailConfigured()) {
        return res.status(400).json({ message: "Gmail OAuth not configured. Please set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET." });
      }
      const userId = req.user.id;

      // Generate a secure random state token
      const stateToken = randomToken();
      const redirectUri = gmailRedirectUri(req);

      // Clean up expired states, then store this one (5 minutes)
      await db.delete(gmailOauthStates).where(lt(gmailOauthStates.expiresAt, new Date()));
      await db.insert(gmailOauthStates).values({
        stateHash: sha256(stateToken), userId, redirectUri, expiresAt: new Date(Date.now() + 5 * 60 * 1000),
      });

      const authUrl = getGmailAuthUrl(stateToken, redirectUri);
      res.json({ authUrl });
    } catch (error) {
      console.error("Error generating auth URL:", (error as Error)?.message);
      res.status(500).json({ message: "Failed to generate auth URL" });
    }
  });

  app.get('/api/gmail/callback', async (req: any, res) => {
    try {
      const { code, state } = req.query;

      if (!code || !state || typeof code !== 'string' || typeof state !== 'string') {
        return res.redirect('/protrack?gmail_error=missing_params');
      }

      // Validate state token (one-time use: deleted as it is read)
      const [stateData] = await db.delete(gmailOauthStates).where(eq(gmailOauthStates.stateHash, sha256(state))).returning();
      if (!stateData) {
        return res.redirect('/protrack?gmail_error=invalid_state');
      }

      // Check if state has expired
      if (stateData.expiresAt.getTime() < Date.now()) {
        return res.redirect('/protrack?gmail_error=expired_state');
      }

      const userId = stateData.userId;
      const tokens = await exchangeCodeForTokens(code, stateData.redirectUri);
      const gmailEmail = await getGmailUserEmail(tokens.access_token!);

      await storage.updateUserGmailTokens(userId, {
        gmailAccessToken: sealToken(tokens.access_token!),
        gmailRefreshToken: tokens.refresh_token ? sealToken(tokens.refresh_token) : undefined,
        gmailTokenExpiry: new Date(tokens.expiry_date!),
        gmailEmail: gmailEmail || undefined,
      });

      await logAudit(userId, 'gmail_connect', 'gmail', undefined, `Connected Gmail account${gmailEmail ? `: ${gmailEmail}` : ''}`, getClientIp(req));

      res.redirect('/protrack?gmail_connected=true');
    } catch (error) {
      console.error("Error in Gmail callback:", (error as Error)?.message);
      res.redirect('/protrack?gmail_error=auth_failed');
    }
  });

  app.post('/api/gmail/disconnect', isAuthenticated, isAdmin, async (req: any, res) => {
    try {
      const userId = req.user.id;
      await storage.clearUserGmailTokens(userId);
      await storage.updateUserEmailSettings(userId, { emailScanEnabled: false });
      await logAudit(userId, 'gmail_disconnect', 'gmail', undefined, 'Disconnected Gmail account', getClientIp(req));
      res.json({ success: true });
    } catch (error) {
      console.error("Error disconnecting Gmail:", (error as Error)?.message);
      res.status(500).json({ message: "Failed to disconnect Gmail" });
    }
  });

  // Email integration routes
  // Review is private to the signed-in manager who owns the current Gmail connection.
  const mailboxOwner: RequestHandler = (req:any,res,next) => {
    if (req.principal?.via !== 'session' || !req.user.gmailAccessToken) return res.status(403).json({message:'Connect your mailbox first.'});
    res.set('Cache-Control','private, no-store');
    next();
  };
  app.get('/api/email/review', isAuthenticated, isAdmin, mailboxOwner, async (req:any,res) => {
    try {
      res.json({ items:await reviewMail(req.user) });
    } catch { res.status(500).json({message:'Could not read shipping mail reviews.'}); }
  });
  app.post('/api/email/review/:id', isAuthenticated, isAdmin, mailboxOwner, async (req:any,res) => {
    const body=z.union([
      z.object({trackingNumber:z.string().trim().min(1).max(120)}).strict(),
      z.object({dismiss:z.literal(true)}).strict(),
    ]).safeParse(req.body);
    if (!body.success || !z.string().uuid().safeParse(req.params.id).success) {
      return res.status(400).json({message:'Choose a package or dismiss the review.'});
    }
    try {
      let packageId:string|null=null;
      if ('trackingNumber' in body.data) {
        const pkg=await storage.getPackageByTrackingNumber(body.data.trackingNumber.toUpperCase());
        if (!pkg || pkg.isReturn || pkg.status==='canceled') return res.status(404).json({message:'Add the incoming package first.'});
        packageId=pkg.id;
      }
      if (!await resolveMail(req.user, req.params.id, packageId)) return res.status(409).json({message:'Review no longer available.'});
      await logAudit(req.user.id,'update','shipping_review',req.params.id,packageId ? 'Linked incoming package ' + packageId : 'Dismissed shipping review',getClientIp(req));
      res.json({success:true});
    } catch { res.status(500).json({message:'Could not resolve the shipping review.'}); }
  });

  app.get('/api/email/status', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.id;
      const user = await storage.getUser(userId);
      if (!user) {
        return res.json({ connected: false, configured: isGmailConfigured() });
      }
      const status = getGmailConnectionStatus(user);
      res.json({ ...status, configured: isGmailConfigured() });
    } catch (error) {
      console.error("Error getting email status:", (error as Error)?.message);
      res.json({ connected: false, configured: isGmailConfigured() });
    }
  });

  // Scan now / dashboard sync (TRK-063): the one reconciliation service, under the user's scan lock (A-TRK-06/07).
  app.post('/api/email/scan', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.id;
      const user = await storage.getUser(userId);

      if (!user || !user.gmailAccessToken) {
        return res.status(400).json({ message: "Gmail not connected" });
      }

      const outcome = await runEmailScan(user);
      if (outcome.busy) {
        return res.status(409).json({ message: "An email scan is already running. Try again in a minute." });
      }
      const packagesFound = outcome.packagesFound;

      await logAudit(userId, 'email_scan', 'email', undefined, `Email scan found ${packagesFound} new package(s)`, getClientIp(req));

      res.json({
        success: true,
        packagesFound,
        lastScan: new Date().toISOString(),
      });
    } catch (error) {
      console.error("Error scanning emails:", (error as Error)?.message);
      res.status(500).json({ message: "Failed to scan emails" });
    }
  });

  // Email settings routes
  app.get('/api/email/settings', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.id;
      const user = await storage.getUser(userId);
      if (!user) {
        return res.status(404).json({ message: "User not found" });
      }

      // Check if scan is overdue and ask for it (TRK-097). The app started it in the background; on ProTech OS
      // the next run of the email-check job (every minute) starts it.
      const [state] = await db.select().from(scanState).where(eq(scanState.userId, userId));
      if (isScanOverdue(user, state?.lastStartedAt) && !state?.requestedAt) {
        await requestScan(userId);
      }

      res.json({
        emailScanEnabled: user.emailScanEnabled || false,
        emailScanInterval: user.emailScanInterval || 'manual',
        lastEmailScan: user.lastEmailScan,
      });
    } catch (error) {
      console.error("Error fetching email settings:", (error as Error)?.message);
      res.status(500).json({ message: "Failed to fetch email settings" });
    }
  });

  app.patch('/api/email/settings', isAuthenticated, isAdmin, async (req: any, res) => {
    try {
      const userId = req.user.id;
      const parsed = emailSettingsSchema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ message: "Invalid email settings", errors: parsed.error.issues });
      const { emailScanEnabled, emailScanInterval } = parsed.data;

      const updated = await storage.updateUserEmailSettings(userId, {
        emailScanEnabled,
        emailScanInterval,
      });

      res.json({
        emailScanEnabled: updated?.emailScanEnabled || false,
        emailScanInterval: updated?.emailScanInterval || 'manual',
        lastEmailScan: updated?.lastEmailScan,
      });
    } catch (error) {
      console.error("Error updating email settings:", (error as Error)?.message);
      res.status(500).json({ message: "Failed to update email settings" });
    }
  });


  // App settings routes
  app.get('/api/settings', isAuthenticated, async (req: any, res) => {
    try {
      const settings = await storage.getAppSettings();
      res.json(settings);
    } catch (error) {
      console.error("Error getting app settings:", error);
      res.status(500).json({ message: "Failed to get settings" });
    }
  });

  app.patch('/api/settings', isAuthenticated, isAdmin, async (req: any, res) => {
    try {
      const {
        slackNotificationsEnabled,
        photoRequiredForProcessing,
        slackOutForDeliveryNotifications,
        slackDeliveredNotifications,
        slackPickupNotifications,
        slackArchiveNotifications,
        slackPhotoNotifications,
        slackProcessedNotifications,
        slackNewPackageNotifications
      } = req.body;

      const updates: any = {};
      if (typeof slackNotificationsEnabled === 'boolean') {
        updates.slackNotificationsEnabled = slackNotificationsEnabled;
      }
      if (typeof photoRequiredForProcessing === 'boolean') {
        updates.photoRequiredForProcessing = photoRequiredForProcessing;
      }
      if (typeof slackOutForDeliveryNotifications === 'boolean') {
        updates.slackOutForDeliveryNotifications = slackOutForDeliveryNotifications;
      }
      if (typeof slackDeliveredNotifications === 'boolean') {
        updates.slackDeliveredNotifications = slackDeliveredNotifications;
      }
      if (typeof slackPickupNotifications === 'boolean') {
        updates.slackPickupNotifications = slackPickupNotifications;
      }
      if (typeof slackArchiveNotifications === 'boolean') {
        updates.slackArchiveNotifications = slackArchiveNotifications;
      }
      if (typeof slackPhotoNotifications === 'boolean') {
        updates.slackPhotoNotifications = slackPhotoNotifications;
      }
      if (typeof slackProcessedNotifications === 'boolean') {
        updates.slackProcessedNotifications = slackProcessedNotifications;
      }
      if (typeof slackNewPackageNotifications === 'boolean') {
        updates.slackNewPackageNotifications = slackNewPackageNotifications;
      }

      const settings = await storage.updateAppSettings(updates);
      const changedKeys = Object.keys(updates);
      if (changedKeys.length > 0) {
        await logAudit(
          req.user.id,
          'settings_update',
          'settings',
          undefined,
          `Updated settings: ${changedKeys.join(', ')}`,
          getClientIp(req),
        );
      }
      res.json(settings);
    } catch (error) {
      console.error("Error updating app settings:", error);
      res.status(500).json({ message: "Failed to update settings" });
    }
  });

  // Explicitly retire every legacy integration endpoint, including stale clients.
  app.use('/api/unifi', (_req, res) => {
    res.status(410).json({ message: "UniFi integration has been removed" });
  });


  // TRK-108: package lookup by P.O. for ProTech Projects. In ProTech OS only the Projects module reaches it, over
  // ProTrack's private 127.0.0.1 server with a per-process key (projects-link.ts); the bridge never routes outside
  // callers here. Labels come from one joined query (the app made one query per package).
  app.get('/api/external/packages', async (req, res) => {
    if (!isInternalProjectsKey(req.headers['x-api-key'])) {
      return res.status(401).json({ message: "Invalid or missing API key" });
    }
    try {
      const poNumber = typeof req.query.po === 'string' ? req.query.po : undefined;

      const allPackages = await storage.getPackages();

      let filtered = allPackages;
      if (poNumber) {
        filtered = allPackages.filter(
          (pkg) => pkg.poNumber && pkg.poNumber.toLowerCase().includes(poNumber.toLowerCase())
        );
      }

      const labelsMap = await storage.getPackageLabelsMapForIds(filtered.map((pkg) => pkg.id));
      const results = filtered.map((pkg: Package) => ({
        id: pkg.id,
        trackingNumber: pkg.trackingNumber,
        carrier: pkg.carrier,
        name: pkg.name,
        poNumber: pkg.poNumber,
        status: pkg.status,
        estimatedDelivery: pkg.estimatedDelivery,
        actualDelivery: pkg.actualDelivery,
        currentLocation: pkg.currentLocation,
        processedLocation: pkg.processedLocation,
        isArchived: pkg.isArchived,
        labels: (labelsMap[pkg.id] || []).map((l) => l.name),
        createdAt: pkg.createdAt,
        lastUpdated: pkg.lastUpdated,
      }));

      res.json({ packages: results, total: results.length });
    } catch (error) {
      console.error("Error in external packages API:", (error as Error)?.message);
      res.status(500).json({ message: "Internal server error" });
    }
  });

  return httpServer;
}
