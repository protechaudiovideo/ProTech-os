// The Replit app's routes (server/routes.ts), run in an Express 4 sub-app behind ProTech OS sign-in
// (server/timeclock/index.ts). Changes for ProTech OS are marked "ProTech OS:"; everything else is as the app had it.
import type { Express, Request, Response, NextFunction } from "express4";
import type { Server } from "http";
import { and, eq, gte, lt } from "drizzle-orm";
import { storage, SwitchTimeEntryConflictError } from "./storage";
import { saveManualProject, DirectoryConflict, projectDirectory, reviewCsv, selectableProject, syncProjectDirectory } from "./project-directory";
import { createDeleteProjectHandler } from "./project-deletion";
import { managerClockInError, managerClockInRequestError } from "./manager-clock-in";
import { addEasternDays, getPayrollDateKey, payrollDateRange, easternDateTime, endOfEasternDay } from "@shared/timeclock/payroll-period";
import { loadPaycheckReadData, paycheckOvertime } from "./paycheck-read-report";
import { PayrollError } from "./payroll-calculation";
import { registerPtoRoutes } from "./pto-routes";
import { approvedPtoMinutes } from "./pto";
import { db } from "./db";
import { osmAddress } from "../lib/osm-address";
import {
  previewPaycheck, recalculatePaycheck, createPayrollPaycheck,
  editPayrollPaycheck, deletePayrollPaycheck,
} from "./payroll";
import { clockInSchema, switchTimeEntrySchema, manualEntrySchema, submitClockInRequestSchema, submitClockOutRequestSchema, JOB_LOCATION_TYPES, LOCATION_TYPES, clockInRequests, clockOutRequests, ptoRequests, users, type User, type TimeEntry } from "@shared/schema/timeclock";
import { canAdjustTimes } from "@shared/timeclock/permissions";
import {
  auditedCreateTimeEntry,
  auditedUpdateTimeEntry,
  auditedDeleteTimeEntry,
} from "./time-change-audit";
import { computeDriveExclusionsForUser } from "@shared/timeclock/drive-time";
import { z } from "zod";
import { createWorker, updateWorker } from "./worker-management";
import { canWorkerLogin, isEmployee, receivesWorkerReminders } from "@shared/timeclock/worker-policy";
import {
  buildPlacesAutocompleteRequest,
  normalizePlaceSuggestions,
  parseCoordinates,
} from "./address-geocoding";
import { CALENDAR_SETTINGS_PATH } from "../integrations/calendar";
import { CALENDAR_NOT_CONNECTED, calendarStatus, getEventsBetween } from "./google-calendar";
import { sendCalendarDigest } from "./jobs";
import {
  formatClockInNotification,
  formatClockOutNotification,
  formatClockInRequestNotification,
  formatClockOutRequestNotification,
} from "./notify-format";
import { sendSlackNotification, sendClocktrackSlackNotification } from "./notifications";
import type { Principal } from "../access/permissions";
import { asSignedInUser, coreUserIdForWorker, ensureWorkersForProtechUsers, workerForPrincipal } from "./protech-auth";
import { getCompanySettings, setCompanySettings } from "./company-settings";
import { REMINDER_ACTIONS, validReminderActionToken, type ReminderAction } from "./signing";
import { listMcpAudits } from "./admin-services";
import { outboundEnabled } from "../env";

/** ProTech OS: the place in ProTech OS to open from a notification (the app's own paths, under /timeclock). */
const APP_URL_BASE = "/timeclock";

// The picker is advisory. Recheck its selection at submission and approval, even
// when company policy allows job time without a project.
async function entrySelection(data: {
  locationType: string;
  projectId?: string | null;
  address?: string | null;
  latitude?: number | null;
  longitude?: number | null;
}, admin = false) {
  const job = (JOB_LOCATION_TYPES as readonly string[]).includes(data.locationType);
  if (job && !data.projectId && (await getCompanySettings()).requireProjectForJobs) {
    return { error: "Project is required for this location type" };
  }
  const project = data.projectId && job ? await selectableProject(data.projectId) : undefined;
  if (data.projectId && !project) return { error: "An active project is required for this location type" };

  // A device's GPS observation belongs to the shift, never the job directory.
  // Without a fix, workers can only record the address from their selected job.
  const { latitude, longitude } = data;
  const gps = latitude != null && longitude != null && Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180;
  if (!gps && (latitude != null || longitude != null)) return { error: "Invalid GPS coordinates" };
  const address = project?.address || (admin || gps ? data.address?.trim() : null) || null;
  return { project, address };
}

export async function registerRoutes(
  httpServer: Server,
  app: Express
): Promise<Server> {

  // ProTech OS: sign-in is ProTech OS's (D-07). The bridge (index.ts) has checked the person and their
  // Timeclock level; here they become the app's user: their worker row, with the role from that level
  // (protech-auth.ts). Archived workers and workers whose sign-in was turned off cannot use Timeclock.
  const getCurrentUser = async (req: Request) => {
    const principal = (req as unknown as { principal?: Principal }).principal;
    if (!principal) return null;
    const worker = await workerForPrincipal(principal);
    return canWorkerLogin(worker) ? asSignedInUser(worker, principal) : null;
  };

  // ProTech OS: one check for every time change from a request, the same as an admin edit (audit A-TCK-06).
  const timeChangeError = (clockIn: Date, clockOut: Date | null | undefined, breakMinutes: number | null | undefined): string | null => {
    if (Number.isNaN(clockIn.getTime()) || (clockOut && Number.isNaN(clockOut.getTime()))) return "Invalid date or time";
    if (clockOut && clockOut <= clockIn) return "Clock-out time must be after clock-in time";
    if (clockOut && (breakMinutes || 0) > (clockOut.getTime() - clockIn.getTime()) / 60000) return "Break time cannot exceed the entry duration";
    return null;
  };

  // ProTech OS: approve/reject claim the request first, so a double click or two admins cannot apply it twice
  // (audit A-TCK-08; the bots' path already did this).
  const claimRequest = async (table: typeof clockInRequests | typeof clockOutRequests, id: string, to: "processing" | "rejected", set: Record<string, unknown> = {}) => {
    const rows = await db.update(table).set({ status: to, ...set } as never)
      .where(and(eq(table.id, id), eq(table.status, "pending"))).returning();
    return rows.length > 0;
  };
  const finishRequest = (table: typeof clockInRequests | typeof clockOutRequests, id: string, set: Record<string, unknown>) =>
    db.update(table).set(set as never).where(and(eq(table.id, id), eq(table.status, "processing")));

  // ProTech OS: the Requests page tells the admin that a rejection reason "will be shared with the
  // technician"; it now is, as a notification, and My Requests lists recent decisions (audit A-TCK-24).
  const notifyRejection = async (workerId: string, kind: "clock-in" | "clock-out", requested: Date, reason: string | null) => {
    const coreUserId = await coreUserIdForWorker(workerId);
    if (!coreUserId) return;
    const when = new Date(requested).toLocaleString("en-US", { timeZone: "America/New_York", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
    await sendClocktrackSlackNotification({
      text: `Your ${kind} time change request for ${when} was rejected${reason ? `: ${reason}` : "."}`,
    }, { kind: "request-rejected", onlyTo: [coreUserId], url: `${APP_URL_BASE}/my-requests` });
  };

  // Auth routes
  registerPtoRoutes(app, getCurrentUser);

  app.get("/api/auth/me", async (req, res) => {
    const user = await getCurrentUser(req);
    if (user) {
      // Don't send password to client
      const { password, ...safeUser } = user;
      return res.json(safeUser);
    }
    return res.status(401).json({ message: "Not authenticated" });
  });

  // ProTech OS: no sign-up, login or logout here: ProTech OS login replaces them (D-07, A-TCK-25).

  // Projects routes
  // Only admins manage the directory. Workers can select eligible projects.
  app.get("/api/projects", async (req, res, next) => {
    res.set("Cache-Control", "private, no-store");
    try {
      const user = await getCurrentUser(req);
      if (!user) return res.status(401).json({ message: "Not authenticated" });
      res.json(await projectDirectory(user.role === "admin"));
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/projects/review.csv", async (req, res, next) => {
    res.set("Cache-Control", "private, no-store");
    try {
      const user = await getCurrentUser(req);
      if (user?.role !== "admin") return res.status(403).json({ message: "Admin access required" });
      const csv = await reviewCsv();
      res.type("text/csv").attachment("Timeclock-project-review.csv").send(csv);
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/projects/sync", async (req, res, next) => {
    try {
      const user = await getCurrentUser(req);
      if (user?.role !== "admin") return res.status(403).json({ message: "Admin access required" });
      res.json(await syncProjectDirectory());
    } catch (error) {
      next(error);
    }
  });

  const projectFields = z.object({
    name: z.string().trim().min(1).max(200),
    clientName: z.string().trim().max(200).nullable().optional(),
    address: z.string().trim().max(2000).nullable().optional(),
    status: z.enum(["active", "archived"]).optional(),
  }).strict();

  app.post("/api/projects", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user) return res.status(401).json({ message: "Not authenticated" });
    if (user.role !== "admin") return res.status(403).json({ message: "Admin access required" });
    try {
      const data = projectFields.parse(req.body);
      const project = await saveManualProject(data);
      res.status(201).json(project);
    } catch (error) {
      if (error instanceof DirectoryConflict) return res.status(409).json({ message: error.message });
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: error.issues[0].message });
      }
      res.status(500).json({ message: "Failed to create project" });
    }
  });

  app.get("/api/projects/:id/time-entries", async (req, res) => {
    try {
      const user = await getCurrentUser(req);
      if (!user) return res.status(401).json({ message: "Not authenticated" });
      if (user.role !== "admin" && user.role !== "manager") {
        return res.status(403).json({ message: "Forbidden" });
      }
      const project = await storage.getProject(req.params.id);
      if (!project) return res.status(404).json({ message: "Project not found" });
      const entries = await storage.getTimeEntriesByProject(req.params.id);
      res.json({ project, entries });
    } catch (error) {
      console.error("Failed to fetch project time entries:", error);
      res.status(500).json({ message: "Failed to fetch project time entries" });
    }
  });

  const projectPatchSchema = projectFields.partial();

  app.patch("/api/projects/:id", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user) return res.status(401).json({ message: "Not authenticated" });
    if (user.role !== "admin") return res.status(403).json({ message: "Admin access required" });
    const parsed = projectPatchSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: parsed.error.issues[0]?.message ?? "Invalid project" });
    try {
      const project = await saveManualProject(parsed.data, req.params.id);
      if (!project) {
        return res.status(404).json({ message: "Project not found" });
      }
      res.json(project);
    } catch (error) {
      if (error instanceof DirectoryConflict) return res.status(409).json({ message: error.message });
      res.status(500).json({ message: "Failed to update project" });
    }
  });

  app.delete("/api/projects/:id", createDeleteProjectHandler({
    getCurrentUser,
    deleteProject: id => storage.deleteProject(id),
  }));

  // Time entries routes
  app.get("/api/time-entries", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user) {
      return res.status(401).json({ message: "Not authenticated" });
    }

    const weekStart = req.query.weekStart
      ? new Date(req.query.weekStart as string)
      : undefined;

    const entries = await storage.getTimeEntriesForUser(user.id, weekStart);
    res.json(entries);
  });

  app.get("/api/time-entries/active", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user) {
      return res.status(401).json({ message: "Not authenticated" });
    }

    const activeShift = await storage.getActiveShiftForUser(user.id);
    res.json(activeShift);
  });

  app.post("/api/time-entries/clock-in", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user) {
      return res.status(401).json({ message: "Not authenticated" });
    }

    try {
      const data = clockInSchema.parse(req.body);
      const managerError = managerClockInError(user.role, data.locationType);
      if (managerError) return res.status(403).json({ message: managerError });

      // Check if already clocked in
      const activeShift = await storage.getActiveShiftForUser(user.id);
      if (activeShift) {
        return res.status(400).json({ message: "Already clocked in" });
      }

      const selection = await entrySelection(data, user.role === "admin");
      if (selection.error) return res.status(400).json({ message: selection.error });

      const entry = await storage.createTimeEntry({
        userId: user.id,
        clockInTime: new Date(),
        clockOutTime: null,
        locationType: data.locationType,
        projectId: selection.project?.id ?? null,
        notes: data.notes || null,
        breakMinutes: 0,
        isManual: false,
        latitude: data.latitude ?? null,
        longitude: data.longitude ?? null,
        address: selection.address,
      });

      // Send Slack notification (don't await - fire and forget)
      if ((await getCompanySettings()).notifyClockEvents && user.notifyClockEvents !== false) {
        await sendSlackNotification(
          formatClockInNotification(
            user.displayName || user.username,
            data.locationType,
            new Date(entry.clockInTime),
            selection.project?.name,
            selection.address ?? undefined
          )
        );
      }

      res.status(201).json(entry);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: error.issues[0].message });
      }
      res.status(500).json({ message: "Failed to clock in" });
    }
  });

  app.post("/api/time-entries/switch", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user) {
      return res.status(401).json({ message: "Not authenticated" });
    }

    try {
      const data = switchTimeEntrySchema.parse(req.body);
      const managerError = managerClockInError(user.role, data.locationType);
      if (managerError) return res.status(403).json({ message: managerError });
      const selection = await entrySelection(data, user.role === "admin");
      if (selection.error) return res.status(400).json({ message: selection.error });

      const target = {
        locationType: data.locationType,
        projectId: selection.project?.id,
        notes: data.notes,
        latitude: data.latitude,
        longitude: data.longitude,
        address: selection.address ?? undefined,
      };
      const result = await storage.switchTimeEntry(
        user.id,
        data.currentEntryId,
        target,
        data.previousNotes,
      );

      if ((await getCompanySettings()).notifyClockEvents && user.notifyClockEvents !== false) {
        try {
          const breakMinutes = result.previousEntry.breakMinutes ?? 0;
          const elapsedMinutes = Math.floor(
            (result.previousEntry.clockOutTime!.getTime() - result.previousEntry.clockInTime.getTime()) / 60000,
          );
          const workedMinutes = Math.max(0, elapsedMinutes - breakMinutes);
          const hours = Math.floor(workedMinutes / 60);
          const mins = workedMinutes % 60;
          const hoursWorked = hours > 0 ? `${hours}h ${mins}m` : `${mins}m`;

          await Promise.resolve(sendSlackNotification(
            formatClockOutNotification(
              user.displayName || user.username,
              result.previousEntry.clockOutTime!,
              hoursWorked,
              breakMinutes,
            ),
          )).catch(error => console.error("Failed to send switch clock-out notification:", error));
          await Promise.resolve(sendSlackNotification(
            formatClockInNotification(
              user.displayName || user.username,
              result.entry.locationType,
              result.entry.clockInTime,
              selection.project?.name,
              result.entry.address ?? undefined,
            ),
          )).catch(error => console.error("Failed to send switch clock-in notification:", error));
        } catch (error) {
          console.error("Failed to prepare switch notifications:", error);
        }
      }

      return res.json(result);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: error.issues[0].message });
      }
      if (error instanceof SwitchTimeEntryConflictError) {
        return res.status(409).json({ message: error.message });
      }
      console.error("Failed to switch time entries:", error);
      return res.status(500).json({ message: "Failed to switch time entries" });
    }
  });

  app.post("/api/time-entries/clock-out", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user) {
      return res.status(401).json({ message: "Not authenticated" });
    }

    try {
      const activeShift = await storage.getActiveShiftForUser(user.id);
      if (!activeShift) {
        return res.status(400).json({ message: "Not currently clocked in" });
      }

      const notes = req.body.notes;

      // If currently on break, end the break first and add break time
      let totalBreakMinutes = activeShift.breakMinutes || 0;
      if (activeShift.breakStartTime) {
        const breakDuration = Math.floor((new Date().getTime() - new Date(activeShift.breakStartTime).getTime()) / 60000);
        totalBreakMinutes += breakDuration;
      }

      const clockOutTime = new Date();
      const updatedEntry = await storage.updateTimeEntry(activeShift.id, {
        clockOutTime,
        notes: notes || activeShift.notes,
        breakMinutes: totalBreakMinutes,
        breakStartTime: null,
      });

      // Calculate hours worked for Slack notification
      const totalMinutes = Math.floor((clockOutTime.getTime() - new Date(activeShift.clockInTime).getTime()) / 60000);
      const workedMinutes = totalMinutes - totalBreakMinutes;
      const hours = Math.floor(workedMinutes / 60);
      const mins = workedMinutes % 60;
      const hoursWorked = hours > 0 ? `${hours}h ${mins}m` : `${mins}m`;

      // Send Slack notification (don't await - fire and forget)
      if ((await getCompanySettings()).notifyClockEvents && user.notifyClockEvents !== false) {
        await sendSlackNotification(
          formatClockOutNotification(
            user.displayName || user.username,
            new Date(updatedEntry!.clockOutTime!),
            hoursWorked,
            totalBreakMinutes
          )
        );
      }

      res.json(updatedEntry);
    } catch (error) {
      res.status(500).json({ message: "Failed to clock out" });
    }
  });

  // Start break endpoint
  app.post("/api/time-entries/start-break", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user) {
      return res.status(401).json({ message: "Not authenticated" });
    }

    try {
      const activeShift = await storage.getActiveShiftForUser(user.id);
      if (!activeShift) {
        return res.status(400).json({ message: "Not currently clocked in" });
      }

      if (activeShift.breakStartTime) {
        return res.status(400).json({ message: "Already on break" });
      }

      const updatedEntry = await storage.updateTimeEntry(activeShift.id, {
        breakStartTime: new Date(),
      });

      res.json(updatedEntry);
    } catch (error) {
      res.status(500).json({ message: "Failed to start break" });
    }
  });

  // End break endpoint
  app.post("/api/time-entries/end-break", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user) {
      return res.status(401).json({ message: "Not authenticated" });
    }

    try {
      const activeShift = await storage.getActiveShiftForUser(user.id);
      if (!activeShift) {
        return res.status(400).json({ message: "Not currently clocked in" });
      }

      if (!activeShift.breakStartTime) {
        return res.status(400).json({ message: "Not currently on break" });
      }

      // Calculate break duration in minutes
      const breakDuration = Math.floor(
        (new Date().getTime() - new Date(activeShift.breakStartTime).getTime()) / 60000
      );

      const updatedEntry = await storage.updateTimeEntry(activeShift.id, {
        breakStartTime: null,
        breakMinutes: (activeShift.breakMinutes || 0) + breakDuration,
      });

      res.json(updatedEntry);
    } catch (error) {
      res.status(500).json({ message: "Failed to end break" });
    }
  });

  app.post("/api/time-entries/manual", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user) {
      return res.status(401).json({ message: "Not authenticated" });
    }
    if (user.role !== "admin") {
      return res.status(403).json({ message: "Only admins can create manual entries directly. Use the Record a Day request flow instead." });
    }

    try {
      const data = manualEntrySchema.parse(req.body);

      // Parse date and times (Eastern wall time, as on Replit where TZ=America/New_York).
      const clockInTime = easternDateTime(data.date, data.startTime);
      const clockOutTime = easternDateTime(data.date, data.endTime);

      if (clockOutTime <= clockInTime) {
        return res.status(400).json({ message: "End time must be after start time" });
      }

      const selection = await entrySelection(data, true);
      if (selection.error) return res.status(400).json({ message: selection.error });

      const targetUserId = data.userId || user.id;
      if (data.userId && data.userId !== user.id) {
        const targetUser = await storage.getUser(data.userId);
        if (!targetUser) {
          return res.status(404).json({ message: "User not found" });
        }
        if (!targetUser.isActive) return res.status(400).json({ message: "Worker is archived. Reactivate before adding time." });
      }

      const entry = await auditedCreateTimeEntry(user, {
        userId: targetUserId,
        clockInTime,
        clockOutTime,
        locationType: data.locationType,
        projectId: selection.project?.id ?? null,
        notes: data.notes || null,
        breakMinutes: data.breakMinutes,
        isManual: true,
        address: selection.address,
      });

      res.status(201).json(entry);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: error.issues[0].message });
      }
      res.status(500).json({ message: "Failed to create manual entry" });
    }
  });

  app.delete("/api/time-entries/:id", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user) {
      return res.status(401).json({ message: "Not authenticated" });
    }

    try {
      const entry = await storage.getTimeEntry(req.params.id);
      if (!entry) {
        return res.status(404).json({ message: "Time entry not found" });
      }

      // ProTech OS: only admins delete time entries (audit A-TCK-05). The app let technicians delete their
      // own entries, including paid ones, with no approval (no technician screen used it).
      if (user.role !== "admin") {
        return res.status(403).json({ message: "Not authorized to delete this entry" });
      }

      await auditedDeleteTimeEntry(user, req.params.id, "user_delete");
      res.json({ message: "Entry deleted" });
    } catch (error) {
      res.status(500).json({ message: "Failed to delete entry" });
    }
  });

  // Admin routes
  app.get("/api/admin/users", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user || user.role !== "admin") {
      return res.status(403).json({ message: "Admin access required" });
    }
    // ProTech OS: everyone with Timeclock access has a worker row, so admins can set rates and reminders.
    await ensureWorkersForProtechUsers();
    const allUsers = await storage.getAllUsers(true); // include inactive for admin view
    const safeUsers = allUsers.map(({ password, ...user }) => user);
    res.json(safeUsers);
  });

  app.post("/api/admin/users", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user || user.role !== "admin") {
      return res.status(403).json({ message: "Admin access required" });
    }

    // ProTech OS: employees are ProTech OS users (Admin > Users) and appear here once they have Timeclock
    // access (D-07); this page adds tracking-only subcontractors.
    if ((req.body?.employmentType ?? "employee") === "employee") {
      return res.status(400).json({ message: "Employees are added in ProTech OS (Admin → Users). They appear here once their role can open Timeclock." });
    }
    try {
      const newUser = await createWorker({
        ...req.body, displayName: req.body.displayName || req.body.username,
      });

      const { password: _, ...safeUser } = newUser;
      res.status(201).json(safeUser);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: error.issues[0].message });
      }
      res.status(400).json({ message: error instanceof Error ? error.message : "Failed to create user" });
    }
  });

  app.patch("/api/admin/users/:id", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user || user.role !== "admin") {
      return res.status(403).json({ message: "Admin access required" });
    }

    try {
      const data = { ...req.body };
      if (data.password === "") delete data.password;
      // ProTech OS: passwords are ProTech OS's (D-07).
      if (data.password !== undefined || data.initialPassword !== undefined) {
        return res.status(400).json({ message: "Passwords are managed in ProTech OS (Admin → Users)." });
      }
      const updatedUser = await updateWorker(req.params.id, data);
      if (!updatedUser) {
        return res.status(404).json({ message: "User not found" });
      }
      const { password, ...safeUser } = updatedUser;
      res.json(safeUser);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: error.issues[0].message });
      }
      console.error("Failed to update user:", error);
      res.status(400).json({ message: error instanceof Error ? error.message : "Failed to update user" });
    }
  });

  app.delete("/api/admin/users/:id", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user || user.role !== "admin") {
      return res.status(403).json({ message: "Admin access required" });
    }

    try {
      const success = await storage.deleteUser(req.params.id);
      if (!success) {
        return res.status(404).json({ message: "User not found" });
      }
      res.json({ message: "User deactivated" });
    } catch (error) {
      res.status(500).json({ message: "Failed to deactivate user" });
    }
  });

  app.post("/api/admin/users/:id/reactivate", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user || user.role !== "admin") {
      return res.status(403).json({ message: "Admin access required" });
    }
    try {
      const success = await storage.reactivateUser(req.params.id);
      if (!success) {
        return res.status(404).json({ message: "User not found" });
      }
      res.json({ message: "User reactivated" });
    } catch (error) {
      res.status(500).json({ message: "Failed to reactivate user" });
    }
  });

  app.get("/api/admin/time-entries", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user || !canAdjustTimes(user.role)) {
      return res.status(403).json({ message: "Time adjustment access required" });
    }

    const weekStart = req.query.weekStart
      ? new Date(req.query.weekStart as string)
      : undefined;
    const periodDays = req.query.periodDays ? parseInt(req.query.periodDays as string) : 7;

    const entries = await storage.getAllTimeEntries(weekStart, periodDays);
    res.json(entries);
  });

  // Admin: Edit a time entry (adjust clock-in/out, break, notes, address)
  app.put("/api/admin/time-entries/:id", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user || !canAdjustTimes(user.role)) {
      return res.status(403).json({ message: "Time adjustment access required" });
    }

    try {
      const dateInput = z.union([
        z.date(),
        z.string().datetime({ offset: true }),
      ]).transform(value => new Date(value));
      const updateSchema = z.object({
        clockInTime: dateInput.optional(),
        clockOutTime: z.union([dateInput, z.null()]).optional(),
        breakMinutes: z.number().int().min(0).max(1440).optional(),
        notes: z.string().max(10000).nullable().optional(),
        address: z.string().max(2000).nullable().optional(),
        locationType: z.enum(LOCATION_TYPES).optional(),
        projectId: z.string().nullable().optional(),
      }).strict();
      const updateData = updateSchema.parse(req.body);
      const current = await storage.getTimeEntry(req.params.id);
      if (!current) return res.status(404).json({ message: "Time entry not found" });
      const merged = { ...current, ...updateData };
      const start = new Date(merged.clockInTime);
      const end = merged.clockOutTime ? new Date(merged.clockOutTime) : null;
      if (end && end <= start) {
        return res.status(400).json({ message: "Clock-out time must be after clock-in time" });
      }
      if (end && (merged.breakMinutes || 0) > (end.getTime() - start.getTime()) / 60000) {
        return res.status(400).json({ message: "Break time cannot exceed the entry duration" });
      }
      // A time-only correction must still work after the original project is archived.
      if (merged.projectId !== current.projectId || merged.locationType !== current.locationType) {
        const selection = await entrySelection({ locationType: merged.locationType, projectId: merged.projectId });
        if (selection.error) return res.status(400).json({ message: selection.error });
      }

      const entry = await auditedUpdateTimeEntry(user, req.params.id, updateData, "admin_time_entry_edit");
      if (!entry) {
        return res.status(404).json({ message: "Time entry not found" });
      }
      res.json(entry);
    } catch (error: any) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: error.issues[0].message });
      }
      res.status(400).json({ message: error.message || "Failed to update time entry" });
    }
  });

  app.get("/api/time-adjustment/users", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user) return res.status(401).json({ message: "Not authenticated" });
    if (!canAdjustTimes(user.role)) {
      return res.status(403).json({ message: "Time adjustment access required" });
    }
    await ensureWorkersForProtechUsers();
    const users = await storage.getAllUsers(true);
    res.json(users.map(({ id, username, displayName, role, driveTimeAllowance, employmentType, isActive }) => ({
      id, username, displayName, role, driveTimeAllowance, employmentType, isActive,
    })));
  });

  // Clock-in Request routes
  app.post("/api/clock-in-requests", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user) {
      return res.status(401).json({ message: "Not authenticated" });
    }

    try {
      const data = submitClockInRequestSchema.parse(req.body);
      const managerError = managerClockInError(user.role, data.locationType);
      if (managerError) return res.status(403).json({ message: managerError });

      let projectName: string | undefined;
      if (data.timeEntryId) {
        const timeEntry = await storage.getTimeEntry(data.timeEntryId);
        if (!timeEntry) {
          return res.status(404).json({ message: "Time entry not found" });
        }
        if (timeEntry.userId !== user.id && user.role !== "admin") {
          return res.status(403).json({ message: "Not authorized to modify this time entry" });
        }
        const existingEntryError = managerClockInError(user.role, timeEntry.locationType);
        if (existingEntryError) return res.status(403).json({ message: existingEntryError });
        const changeError = timeChangeError(new Date(data.requestedClockInTime), timeEntry.clockOutTime, timeEntry.breakMinutes);
        if (changeError) return res.status(400).json({ message: changeError });

        const existingRequests = await storage.getClockInRequestsForUser(user.id);
        const duplicateForEntry = existingRequests.some(
          r => r.status === "pending" && r.timeEntryId === data.timeEntryId
        );
        if (duplicateForEntry) {
          return res.status(400).json({ message: "You already have a pending clock-in change request for this entry" });
        }
        // This request changes only the time. Show the approver the real assignment
        // and GPS evidence, including on an archived job.
        if (data.projectId && data.projectId !== timeEntry.projectId) {
          return res.status(400).json({ message: "A time correction cannot change projects." });
        }
        data.locationType = z.enum(LOCATION_TYPES).parse(timeEntry.locationType);
        data.projectId = timeEntry.projectId;
        data.latitude = timeEntry.latitude;
        data.longitude = timeEntry.longitude;
        data.address = timeEntry.address;
        if (timeEntry.projectId) projectName = (await storage.getProject(timeEntry.projectId))?.name;
      } else {
        const selection = await entrySelection(data, user.role === "admin");
        if (selection.error) return res.status(400).json({ message: selection.error });
        data.projectId = selection.project?.id ?? null;
        data.address = selection.address;
        projectName = selection.project?.name;
        const changeError = timeChangeError(new Date(data.requestedClockInTime),
          data.requestedClockOutTime ? new Date(data.requestedClockOutTime) : null, data.breakMinutes);
        if (changeError) return res.status(400).json({ message: changeError });
      }

      const request = await storage.createClockInRequest({
        userId: user.id,
        requestedClockInTime: new Date(data.requestedClockInTime),
        requestedClockOutTime: data.requestedClockOutTime ? new Date(data.requestedClockOutTime) : null,
        breakMinutes: data.breakMinutes || null,
        locationType: data.locationType,
        projectId: data.projectId || null,
        notes: data.notes || null,
        latitude: data.latitude ?? null,
        longitude: data.longitude ?? null,
        address: data.address || null,
        timeEntryId: data.timeEntryId || null,
      });

      const requireApprovalSetting = await storage.getAppSetting("require_time_change_approval");
      const requireApproval = requireApprovalSetting !== "false";
      const shouldAutoApprove = user.role === "admin" || !requireApproval;

      if (shouldAutoApprove) {
        let entry;
        if (data.timeEntryId) {
          entry = await auditedUpdateTimeEntry(user, data.timeEntryId, {
            clockInTime: new Date(data.requestedClockInTime),
          }, "autoapproved_clock_in_request");
        } else {
          entry = await auditedCreateTimeEntry(user, {
            userId: user.id,
            clockInTime: new Date(data.requestedClockInTime),
            clockOutTime: data.requestedClockOutTime ? new Date(data.requestedClockOutTime) : null,
            locationType: data.locationType,
            projectId: data.projectId || null,
            notes: data.notes || null,
            breakMinutes: data.breakMinutes || 0,
            isManual: !!data.requestedClockOutTime,
            latitude: data.latitude ?? null,
            longitude: data.longitude ?? null,
            address: data.address || null,
          }, "autoapproved_clock_in_request");
        }

        if (!entry) {
          return res.status(500).json({ message: "Failed to apply time entry change" });
        }

        await storage.updateClockInRequest(request.id, {
          status: "approved",
          reviewedAt: new Date(),
          reviewedBy: user.role === "admin" ? user.id : "auto",
        });

        if (user.role !== "admin") {
          const appUrl = APP_URL_BASE;
          await sendSlackNotification(
            formatClockInRequestNotification(
              user.displayName || user.username,
              new Date(data.requestedClockInTime),
              data.locationType,
              projectName,
              data.address || undefined,
              appUrl,
              true
            )
          );
        }

        return res.status(201).json({ ...request, status: "approved", entry });
      }

      if ((await getCompanySettings()).notifyApprovals && user.notifyApprovals !== false) {
        const appUrl = APP_URL_BASE;
        await sendSlackNotification(
          formatClockInRequestNotification(
            user.displayName || user.username,
            new Date(data.requestedClockInTime),
            data.locationType,
            projectName,
            data.address || undefined,
            appUrl
          )
        );
      }

      res.status(201).json(request);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: error.issues[0].message });
      }
      console.error("Clock-in request error:", error);
      res.status(500).json({ message: "Failed to submit clock-in request" });
    }
  });

  app.get("/api/clock-in-requests/pending", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user) {
      return res.status(401).json({ message: "Not authenticated" });
    }

    const requests = await storage.getClockInRequestsForUser(user.id);
    const pendingRequests = requests.filter(r => r.status === "pending");
    res.json(pendingRequests);
  });

  // ProTech OS: the user's decided requests from the last 30 days, with the rejection reason (audit A-TCK-24).
  app.get("/api/my-requests/recent", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user) return res.status(401).json({ message: "Not authenticated" });
    const since = Date.now() - 30 * 86_400_000;
    const decided = (r: { status: string; reviewedAt: Date | null }) =>
      (r.status === "approved" || r.status === "rejected") && !!r.reviewedAt && new Date(r.reviewedAt).getTime() >= since;
    const clockIn = (await storage.getClockInRequestsForUser(user.id)).filter(decided).slice(0, 20);
    const clockOut = (await storage.getClockOutRequestsForUser(user.id)).filter(decided).slice(0, 20);
    res.json({ clockIn, clockOut });
  });

  app.get("/api/admin/clock-in-requests", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user || user.role !== "admin") {
      return res.status(403).json({ message: "Admin access required" });
    }

    const requests = await storage.getPendingClockInRequests();
    res.json(requests);
  });

  app.post("/api/admin/clock-in-requests/:id/approve", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user || user.role !== "admin") {
      return res.status(403).json({ message: "Admin access required" });
    }

    try {
      const request = await storage.getClockInRequest(req.params.id);
      if (!request) {
        return res.status(404).json({ message: "Request not found" });
      }

      if (request.status !== "pending") {
        return res.status(400).json({ message: "Request already processed" });
      }
      const managerError = await managerClockInRequestError(
        request,
        id => storage.getUser(id),
        id => storage.getTimeEntry(id),
      );
      if (managerError) return res.status(403).json({ message: managerError });
      const target = request.timeEntryId ? await storage.getTimeEntry(request.timeEntryId) : undefined;
      if (request.timeEntryId && !target) return res.status(404).json({ message: "Time entry not found" });
      const selection = target ? null : await entrySelection(request);
      if (selection?.error) return res.status(400).json({ message: selection.error });
      const changeError = target
        ? timeChangeError(request.requestedClockInTime, target.clockOutTime, target.breakMinutes)
        : timeChangeError(request.requestedClockInTime, request.requestedClockOutTime, request.breakMinutes);
      if (changeError) return res.status(400).json({ message: changeError });

      if (!await claimRequest(clockInRequests, req.params.id, "processing")) {
        return res.status(400).json({ message: "Request already processed" });
      }
      let entry;
      try {
        if (request.timeEntryId) {
          entry = await auditedUpdateTimeEntry(user, request.timeEntryId, {
            clockInTime: request.requestedClockInTime,
          }, "approved_clock_in_request");
        } else {
          entry = await auditedCreateTimeEntry(user, {
            userId: request.userId,
            clockInTime: request.requestedClockInTime,
            clockOutTime: request.requestedClockOutTime || null,
            locationType: request.locationType,
            projectId: selection?.project?.id ?? null,
            notes: request.notes || null,
            breakMinutes: request.breakMinutes || 0,
            isManual: true,
            latitude: request.latitude ?? null,
            longitude: request.longitude ?? null,
            address: selection?.address ?? null,
          }, "approved_clock_in_request");
        }
      } catch (error) {
        await finishRequest(clockInRequests, req.params.id, { status: "pending" });
        throw error;
      }

      await finishRequest(clockInRequests, req.params.id, {
        status: "approved",
        reviewedAt: new Date(),
        reviewedBy: user.id,
      });

      // Get requester info for Slack notification
      const requester = await storage.getUser(request.userId);
      if (requester) {
        const projectName = target?.projectId ? (await storage.getProject(target.projectId))?.name : selection?.project?.name;
        if ((await getCompanySettings()).notifyClockEvents && requester.notifyClockEvents !== false) {
          await sendSlackNotification(
            formatClockInNotification(
              requester.displayName || requester.username,
              target?.locationType ?? request.locationType,
              new Date(request.requestedClockInTime),
              projectName,
              entry?.address ?? undefined
            )
          );
        }
      }

      res.json({ message: "Request approved", entry });
    } catch (error) {
      console.error("Approve request error:", error);
      res.status(500).json({ message: "Failed to approve request" });
    }
  });

  app.post("/api/admin/clock-in-requests/:id/reject", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user || user.role !== "admin") {
      return res.status(403).json({ message: "Admin access required" });
    }

    try {
      const request = await storage.getClockInRequest(req.params.id);
      if (!request) {
        return res.status(404).json({ message: "Request not found" });
      }

      if (request.status !== "pending") {
        return res.status(400).json({ message: "Request already processed" });
      }

      const rejectionReason = req.body.reason || null;

      if (!await claimRequest(clockInRequests, req.params.id, "rejected", {
        reviewedAt: new Date(),
        reviewedBy: user.id,
        rejectionReason,
      })) {
        return res.status(400).json({ message: "Request already processed" });
      }
      await notifyRejection(request.userId, "clock-in", request.requestedClockInTime, rejectionReason);

      res.json({ message: "Request rejected" });
    } catch (error) {
      console.error("Reject request error:", error);
      res.status(500).json({ message: "Failed to reject request" });
    }
  });

  // Clock-out Request routes
  app.post("/api/clock-out-requests", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user) {
      return res.status(401).json({ message: "Not authenticated" });
    }

    try {
      const data = submitClockOutRequestSchema.parse(req.body);
      // A worker may request a different end time, never overwrite the check-in location.
      if (user.role !== "admin") data.address = null;

      // Verify the time entry belongs to this user
      const timeEntry = await storage.getTimeEntry(data.timeEntryId);
      if (!timeEntry) {
        return res.status(404).json({ message: "Time entry not found" });
      }
      if (timeEntry.userId !== user.id) {
        return res.status(403).json({ message: "Not authorized to modify this time entry" });
      }

      const changeError = timeChangeError(timeEntry.clockInTime, new Date(data.requestedClockOutTime), timeEntry.breakMinutes);
      if (changeError) return res.status(400).json({ message: changeError });

      // Check for existing pending request for this time entry
      const existingRequest = await storage.getPendingClockOutRequestForTimeEntry(data.timeEntryId);
      if (existingRequest) {
        return res.status(400).json({ message: "You already have a pending clock-out change request for this entry" });
      }

      const request = await storage.createClockOutRequest({
        userId: user.id,
        timeEntryId: data.timeEntryId,
        requestedClockOutTime: new Date(data.requestedClockOutTime),
        originalClockOutTime: data.originalClockOutTime ? new Date(data.originalClockOutTime) : null,
        address: data.address || null,
        notes: data.notes || null,
      });

      const requireApprovalSetting = await storage.getAppSetting("require_time_change_approval");
      const requireApproval = requireApprovalSetting !== "false";
      const shouldAutoApprove = user.role === "admin" || !requireApproval;

      if (shouldAutoApprove) {
        const updateData: any = {
          clockOutTime: new Date(data.requestedClockOutTime),
        };
        if (data.address) {
          updateData.address = data.address;
        }
        const updatedEntry = await auditedUpdateTimeEntry(user, data.timeEntryId, updateData, "autoapproved_clock_out_request");

        if (!updatedEntry) {
          return res.status(500).json({ message: "Failed to apply time entry change" });
        }

        await storage.updateClockOutRequest(request.id, {
          status: "approved",
          reviewedAt: new Date(),
          reviewedBy: user.role === "admin" ? user.id : "auto",
        });

        if (user.role !== "admin") {
          const appUrl = APP_URL_BASE;
          await sendSlackNotification(
            formatClockOutRequestNotification(
              user.displayName || user.username,
              new Date(data.requestedClockOutTime),
              data.originalClockOutTime ? new Date(data.originalClockOutTime) : null,
              appUrl,
              true
            )
          );
        }

        return res.status(201).json({ ...request, status: "approved", entry: updatedEntry });
      }

      if ((await getCompanySettings()).notifyApprovals && user.notifyApprovals !== false) {
        const appUrl = APP_URL_BASE;
        await sendSlackNotification(
          formatClockOutRequestNotification(
            user.displayName || user.username,
            new Date(data.requestedClockOutTime),
            data.originalClockOutTime ? new Date(data.originalClockOutTime) : null,
            appUrl
          )
        );
      }

      res.status(201).json(request);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: error.issues[0].message });
      }
      console.error("Clock-out request error:", error);
      res.status(500).json({ message: "Failed to submit clock-out request" });
    }
  });

  app.get("/api/clock-out-requests/pending", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user) {
      return res.status(401).json({ message: "Not authenticated" });
    }

    // Check if user has any pending requests
    const requests = await storage.getClockOutRequestsForUser(user.id);
    const pendingRequests = requests.filter(r => r.status === "pending");
    res.json(pendingRequests);
  });

  app.get("/api/admin/clock-out-requests", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user || user.role !== "admin") {
      return res.status(403).json({ message: "Admin access required" });
    }

    const requests = await storage.getPendingClockOutRequests();
    res.json(requests);
  });

  app.post("/api/admin/clock-out-requests/:id/approve", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user || user.role !== "admin") {
      return res.status(403).json({ message: "Admin access required" });
    }

    try {
      const request = await storage.getClockOutRequest(req.params.id);
      if (!request) {
        return res.status(404).json({ message: "Request not found" });
      }

      if (request.status !== "pending") {
        return res.status(400).json({ message: "Request already processed" });
      }
      const target = await storage.getTimeEntry(request.timeEntryId);
      if (!target) return res.status(404).json({ message: "Time entry not found" });
      const changeError = timeChangeError(target.clockInTime, request.requestedClockOutTime, target.breakMinutes);
      if (changeError) return res.status(400).json({ message: changeError });

      const updateData: any = {
        clockOutTime: request.requestedClockOutTime,
      };
      // Admin-submitted addresses are applied immediately. A queued worker request
      // (including one submitted before this change) can only change the end time.
      if (!await claimRequest(clockOutRequests, req.params.id, "processing")) {
        return res.status(400).json({ message: "Request already processed" });
      }
      let updatedEntry: TimeEntry | undefined;
      try {
        updatedEntry = await auditedUpdateTimeEntry(user, request.timeEntryId, updateData, "approved_clock_out_request");
      } catch (error) {
        await finishRequest(clockOutRequests, req.params.id, { status: "pending" });
        throw error;
      }

      // Update request status
      await finishRequest(clockOutRequests, req.params.id, {
        status: "approved",
        reviewedAt: new Date(),
        reviewedBy: user.id,
      });

      // Get requester info for Slack notification
      const requester = await storage.getUser(request.userId);
      if (requester && updatedEntry) {
        const clockIn = new Date(updatedEntry.clockInTime);
        const clockOut = new Date(request.requestedClockOutTime);
        const totalMinutes = Math.floor((clockOut.getTime() - clockIn.getTime()) / (1000 * 60));
        const breakMinutes = updatedEntry.breakMinutes || 0;
        const workedMinutes = totalMinutes - breakMinutes;
        const hours = Math.floor(workedMinutes / 60);
        const mins = workedMinutes % 60;
        const hoursWorked = hours > 0 ? `${hours}h ${mins}m` : `${mins}m`;

        if ((await getCompanySettings()).notifyClockEvents && requester.notifyClockEvents !== false) {
          await sendSlackNotification(
            formatClockOutNotification(
              requester.displayName || requester.username,
              new Date(request.requestedClockOutTime),
              hoursWorked,
              breakMinutes
            )
          );
        }
      }

      res.json({ message: "Request approved", entry: updatedEntry });
    } catch (error) {
      console.error("Approve clock-out request error:", error);
      res.status(500).json({ message: "Failed to approve request" });
    }
  });

  app.post("/api/admin/clock-out-requests/:id/reject", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user || user.role !== "admin") {
      return res.status(403).json({ message: "Admin access required" });
    }

    try {
      const request = await storage.getClockOutRequest(req.params.id);
      if (!request) {
        return res.status(404).json({ message: "Request not found" });
      }

      if (request.status !== "pending") {
        return res.status(400).json({ message: "Request already processed" });
      }

      const rejectionReason = req.body.reason || null;

      if (!await claimRequest(clockOutRequests, req.params.id, "rejected", {
        reviewedAt: new Date(),
        reviewedBy: user.id,
        rejectionReason,
      })) {
        return res.status(400).json({ message: "Request already processed" });
      }
      await notifyRejection(request.userId, "clock-out", request.requestedClockOutTime, rejectionReason);

      res.json({ message: "Request rejected" });
    } catch (error) {
      console.error("Reject clock-out request error:", error);
      res.status(500).json({ message: "Failed to reject request" });
    }
  });

  // Geocoding autocomplete route (Google Places API - New)
  // ProTech OS: only signed-in people may search, at most 60 searches a minute each (audit A-TCK-02).
  const geocodeCalls = new Map<string, { count: number; reset: number }>();
  app.get("/api/geocode/autocomplete", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user) return res.status(401).json({ message: "Not authenticated" });
    const now = Date.now();
    const calls = geocodeCalls.get(user.id);
    if (!calls || calls.reset < now) geocodeCalls.set(user.id, { count: 1, reset: now + 60_000 });
    else if (++calls.count > 60) return res.status(429).json({ message: "Too many address searches. Try again in a minute." });
    try {
      const query = typeof req.query.q === "string" ? req.query.q.trim() : "";

      if (query.length < 3) {
        return res.json([]);
      }
      if (query.length > 200) {
        return res.status(400).json({ message: "Address search is too long." });
      }

      const apiKey = process.env.GOOGLE_PLACES_API_KEY;
      if (!apiKey) {
        console.error("GOOGLE_PLACES_API_KEY not configured");
        return res.status(503).json({ message: "Address search is not configured." });
      }

      const hasAnyCoordinate = req.query.lat !== undefined || req.query.lon !== undefined;
      const coords = parseCoordinates(req.query.lat, req.query.lon);
      if (hasAnyCoordinate && !coords) {
        return res.status(400).json({ message: "Invalid location bias coordinates." });
      }
      const requestBody = buildPlacesAutocompleteRequest(query, coords);

      const response = await fetch(
        "https://places.googleapis.com/v1/places:autocomplete",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Goog-Api-Key": apiKey,
          },
          body: JSON.stringify(requestBody),
        }
      );

      if (!response.ok) {
        console.error("Google Places API request failed with status:", response.status);
        return res.status(502).json({
          message: "Address search provider is temporarily unavailable.",
        });
      }

      const data: unknown = await response.json();
      res.json(normalizePlaceSuggestions(data));
    } catch (error) {
      console.error("Geocoding error:", error);
      res.status(502).json({ message: "Address search provider is temporarily unavailable." });
    }
  });

  // ProTech OS: GPS → street address. The app's pages asked OpenStreetMap Nominatim straight from the
  // browser; ProTech OS's page security only lets the browser talk to ProTech OS, so the same lookup goes
  // through here (no key; the reply's address parts go back unchanged for the page to format).
  app.get("/api/geocode/reverse", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user) return res.status(401).json({ message: "Not authenticated" });
    const coords = parseCoordinates(req.query.lat, req.query.lon);
    if (!coords) return res.status(400).json({ message: "Invalid coordinates." });
    try {
      res.json({ address: await osmAddress(db, coords.latitude, coords.longitude) });
    } catch {
      res.status(502).json({ message: "Geocoding request failed" });
    }
  });

  // Google Calendar (TCK-043, TCK-044). ProTech OS has one Google Calendar connection, made by an admin in
  // Admin → Integrations (D-44), instead of one per person. The Calendar page shows it to Time Clock admins; the
  // Settings card links to Admin → Integrations instead of having its own Connect button.
  const CONNECT_ELSEWHERE = "Google Calendar is connected once for all of ProTech OS, in Admin → Integrations.";
  app.get("/api/calendar/connect", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user) {
      return res.status(401).json({ message: "Not authenticated" });
    }
    res.status(409).json({ message: CONNECT_ELSEWHERE, url: CALENDAR_SETTINGS_PATH });
  });

  // Old clients must never disconnect the shared service or delete legacy data.
  app.post("/api/calendar/disconnect", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user) {
      return res.status(401).json({ message: "Not authenticated" });
    }

    res.status(409).json({ message: CONNECT_ELSEWHERE, url: CALENDAR_SETTINGS_PATH });
  });

  app.get("/api/calendar/status", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user) {
      return res.status(401).json({ message: "Not authenticated" });
    }

    try {
      const status = await calendarStatus();
      // It is Ben's calendar: the Calendar page shows it to Time Clock admins only.
      if (user.role !== "admin") {
        const { connected, available, message, managedIn } = status;
        return res.json({ connected, available, message, managedIn, canView: false });
      }
      const principal = (req as unknown as { principal?: Principal }).principal;
      res.json({ ...status, canView: true, canConfigure: principal?.isAdmin === true });
    } catch (error) {
      res.json({ connected: false });
    }
  });

  // Admin-only overlay, independent of the read-only Google connection and its digest.
  // Use the approved rows directly so cancellations disappear without a second write.
  app.get("/api/calendar/leave", async (req, res, next) => {
    try {
      const user = await getCurrentUser(req);
      if (!user) return res.status(401).json({ message: "Not authenticated" });
      if (user.role !== "admin") return res.status(403).json({ message: "Admin access required" });
      const start = z.iso.date().safeParse(req.query.weekStart).data;
      if (!start || start < "2000-01-01" || start > "2100-12-31") {
        return res.status(400).json({ message: "Invalid weekStart" });
      }
      const end = getPayrollDateKey(addEasternDays(easternDateTime(start, "00:00"), 7));
      const rows = await db.select({
        id: ptoRequests.id, date: ptoRequests.date, leaveType: ptoRequests.leaveType,
        displayName: users.displayName, username: users.username,
      }).from(ptoRequests).innerJoin(users, eq(users.id, ptoRequests.userId)).where(and(
        eq(ptoRequests.status, "approved"), gte(ptoRequests.date, start), lt(ptoRequests.date, end),
      )).orderBy(ptoRequests.date, users.displayName, users.username);
      res.set("Cache-Control", "private, no-store");
      res.json(rows.map(row => ({
        id: `leave-${row.id}`,
        title: `${row.leaveType === "sick" ? "Sick day" : "PTO"} · ${row.displayName || row.username}`,
        start: row.date,
        end: getPayrollDateKey(addEasternDays(easternDateTime(row.date, "00:00"), 1)),
        allDay: true,
        calendarName: "Timeclock",
      })));
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/calendar/events", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user) {
      return res.status(401).json({ message: "Not authenticated" });
    }
    if (user.role !== "admin") {
      return res.status(403).json({ message: "The calendar connected in Admin → Integrations is shown to Time Clock admins only." });
    }
    const weekStart = req.query.weekStart ? new Date(String(req.query.weekStart)) : new Date();
    if (Number.isNaN(weekStart.getTime())) return res.status(400).json({ message: "Invalid weekStart" });
    try {
      res.json(await getEventsBetween(weekStart, new Date(weekStart.getTime() + 7 * 24 * 60 * 60 * 1000)));
    } catch (error) {
      const message = error instanceof Error ? error.message : "Google Calendar could not be read";
      res.status(message === CALENDAR_NOT_CONNECTED ? 503 : 502).json({ message });
    }
  });

  app.get("/api/settings/excluded-emails", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user) {
      return res.status(401).json({ message: "Not authenticated" });
    }
    res.json({ emails: user.digestExcludedEmails || [] });
  });

  app.put("/api/settings/excluded-emails", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user) {
      return res.status(401).json({ message: "Not authenticated" });
    }
    const { emails } = req.body;
    if (!Array.isArray(emails) || !emails.every((e: any) => typeof e === "string")) {
      return res.status(400).json({ message: "emails must be an array of strings" });
    }
    const cleaned = emails.map((e: string) => e.trim().toLowerCase()).filter((e: string) => e.length > 0);
    await storage.updateUser(user.id, { digestExcludedEmails: cleaned });
    res.json({ emails: cleaned });
  });

  // Reminder time settings
  // ProTech OS: company settings (audit A-TCK-09), not the signed-in admin's own row.
  app.get("/api/settings/reminder-times", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user) return res.status(401).json({ message: "Not authenticated" });
    const company = await getCompanySettings();
    res.json({
      clockInReminderTime: company.clockInReminderTime,
      clockOutReminderTime: company.clockOutReminderTime,
    });
  });

  app.put("/api/settings/reminder-times", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user) return res.status(401).json({ message: "Not authenticated" });
    if (user.role !== "admin") return res.status(403).json({ message: "Admin only" });
    const { clockInReminderTime, clockOutReminderTime } = req.body;
    const timeRegex = /^([01]\d|2[0-3]):([0-5]\d)$/;
    if (clockInReminderTime && !timeRegex.test(clockInReminderTime)) {
      return res.status(400).json({ message: "Invalid clock-in time format. Use HH:MM (24-hour)." });
    }
    if (clockOutReminderTime && !timeRegex.test(clockOutReminderTime)) {
      return res.status(400).json({ message: "Invalid clock-out time format. Use HH:MM (24-hour)." });
    }
    const updates: any = {};
    if (clockInReminderTime) updates.clockInReminderTime = clockInReminderTime;
    if (clockOutReminderTime) updates.clockOutReminderTime = clockOutReminderTime;
    await setCompanySettings(updates);
    const company = await getCompanySettings();
    res.json({
      clockInReminderTime: company.clockInReminderTime,
      clockOutReminderTime: company.clockOutReminderTime,
    });
  });

  // Drive time allowance settings
  app.get("/api/settings/drive-time-allowance", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user) return res.status(401).json({ message: "Not authenticated" });
    res.json({ driveTimeAllowance: (await getCompanySettings()).driveTimeAllowance });
  });

  app.put("/api/settings/drive-time-allowance", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user) return res.status(401).json({ message: "Not authenticated" });
    if (user.role !== "admin") return res.status(403).json({ message: "Admin only" });
    const { driveTimeAllowance } = req.body;
    if (driveTimeAllowance == null || typeof driveTimeAllowance !== "number" || driveTimeAllowance < 0) {
      return res.status(400).json({ message: "driveTimeAllowance must be a non-negative number" });
    }
    // ProTech OS: a company setting that sets every employee's allowance (payroll reads each worker's).
    await setCompanySettings({ driveTimeAllowance: Math.round(driveTimeAllowance) });
    res.json({ driveTimeAllowance: Math.round(driveTimeAllowance) });
  });

  // Require a project on job clock-ins (on-site, service call, consultation): a company setting, default on (MNY-054).
  app.get("/api/settings/require-project", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user) return res.status(401).json({ message: "Not authenticated" });
    res.json({ requireProject: (await getCompanySettings()).requireProjectForJobs });
  });

  app.put("/api/admin/settings/require-project", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user) return res.status(401).json({ message: "Not authenticated" });
    if (user.role !== "admin") return res.status(403).json({ message: "Admin only" });
    const { requireProject } = req.body;
    if (typeof requireProject !== "boolean") return res.status(400).json({ message: "requireProject must be a boolean" });
    await setCompanySettings({ requireProjectForJobs: requireProject });
    res.json({ requireProject });
  });

  app.get("/api/admin/settings/require-approval", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user) return res.status(401).json({ message: "Not authenticated" });
    if (user.role !== "admin") return res.status(403).json({ message: "Admin only" });
    const val = await storage.getAppSetting("require_time_change_approval");
    res.json({ requireApproval: val !== "false" });
  });

  app.put("/api/admin/settings/require-approval", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user) return res.status(401).json({ message: "Not authenticated" });
    if (user.role !== "admin") return res.status(403).json({ message: "Admin only" });
    const { requireApproval } = req.body;
    if (typeof requireApproval !== "boolean") {
      return res.status(400).json({ message: "requireApproval must be a boolean" });
    }
    await storage.setAppSetting("require_time_change_approval", String(requireApproval));
    res.json({ requireApproval });
  });

  // Notification preferences (the app's Slack switches; ProTech OS notifications now, D-16)
  app.get("/api/settings/notification-preferences", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user) return res.status(401).json({ message: "Not authenticated" });
    const company = await getCompanySettings();
    res.json({
      notifyClockEvents: company.notifyClockEvents,
      notifyReminders: company.notifyReminders,
      notifyApprovals: company.notifyApprovals,
      notifyCalendarDigest: company.notifyCalendarDigest,
      notifyDriveAlerts: company.notifyDriveAlerts,
    });
  });

  app.put("/api/settings/notification-preferences", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user) return res.status(401).json({ message: "Not authenticated" });
    if (user.role !== "admin") return res.status(403).json({ message: "Admin only" });
    const { notifyClockEvents, notifyReminders, notifyApprovals, notifyCalendarDigest, notifyDriveAlerts } = req.body;
    const updateData: Record<string, boolean> = {};
    if (typeof notifyClockEvents === "boolean") updateData.notifyClockEvents = notifyClockEvents;
    if (typeof notifyReminders === "boolean") updateData.notifyReminders = notifyReminders;
    if (typeof notifyApprovals === "boolean") updateData.notifyApprovals = notifyApprovals;
    if (typeof notifyCalendarDigest === "boolean") updateData.notifyCalendarDigest = notifyCalendarDigest;
    if (typeof notifyDriveAlerts === "boolean") updateData.notifyDriveAlerts = notifyDriveAlerts;
    await setCompanySettings(updateData);
    res.json({ ...updateData });
  });

  // Session-only setup. Managers can read weekly totals and request quotes, never send funds.
  const routingHandler = (action: "status" | "preview" | "save" | "week" | "quote") =>
    async (req: Request, res: Response, next: NextFunction) => {
      res.setHeader("Cache-Control", "private, no-store");
      try {
        const principal = (req as unknown as { principal?: Principal }).principal;
        const setup = action === "preview" || action === "save";
        if (principal?.via !== "session" || principal.access.timeclock !== "manage" ||
            (setup && !principal.isAdmin) || (await getCurrentUser(req))?.role !== "admin")
          return res.status(403).json({message:"Payroll access required."});
        const { routingStatus, weeklyReview } = await import("./payroll-routing");
        if (action === "status") return res.json({ ...await routingStatus(), canConfigure: principal.isAdmin });
        if (action === "week") return res.json(await weeklyReview(req.query.start));
        if (!req.is("application/json") || !req.body || typeof req.body !== "object" || Array.isArray(req.body))
          return res.status(400).json({message:"Invalid payroll request."});
        if (action === "quote") {
          const { start, totalPay } = req.body;
          if (typeof start !== "string" || !Number.isFinite(totalPay) || totalPay <= 0)
            return res.status(400).json({message:"Review the selected week first."});
          return res.json(await weeklyReview(start, { totalPay }));
        }
        return res.json(await routingStatus(req.body, action === "save" ? principal.userId : undefined));
      } catch (error) {
        if (error instanceof PayrollError) return res.status(error.status).json({message:error.message});
        return next(error);
      }
    };
  app.get("/api/admin/payroll-routing", routingHandler("status"));
  app.post("/api/admin/payroll-routing/preview", routingHandler("preview"));
  app.post("/api/admin/payroll-routing", routingHandler("save"));
  app.get("/api/admin/wise/week", routingHandler("week"));
  app.post("/api/admin/wise/week/quote", routingHandler("quote"));

  // Paycheck routes (admin only)
  // Session-only. Report viewers and API tokens cannot approve employee time.
  const overtimeHandler = (approve: boolean) => async (req: Request, res: Response, next: NextFunction) => {
    res.setHeader("Cache-Control", "private, no-store");
    try {
      const principal = (req as unknown as { principal?: Principal }).principal;
      if (principal?.via !== "session" || principal.access.timeclock !== "manage" ||
          (await getCurrentUser(req))?.role !== "admin") {
        return res.status(403).json({message:"Timeclock management access required."});
      }
      const input = approve ? req.body : req.query;
      if (typeof input?.start !== "string" || (approve && typeof input?.version !== "string"))
        return res.status(400).json({message:"Review the pay period first."});
      const { approveOvertime, overtimeView } = await import("./overtime-approval");
      const result = approve ? await approveOvertime(input.start, input.version, principal.userId) : await overtimeView(input.start);
      return res.json(result);
    } catch (error) {
      if (error instanceof PayrollError) return res.status(error.status).json({message:error.message});
      return next(error);
    }
  };
  app.get("/api/admin/overtime-review", overtimeHandler(false));
  app.post("/api/admin/overtime-review/approve", overtimeHandler(true));

  app.get("/api/admin/paychecks", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user) return res.status(401).json({ message: "Not authenticated" });
    if (user.role !== "admin") return res.status(403).json({ message: "Admin access required" });

    const allPaychecks = await storage.getAllPaychecks();
    res.json(allPaychecks);
  });

  app.get("/api/admin/paychecks/calculate", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user) return res.status(401).json({ message: "Not authenticated" });
    if (user.role !== "admin") return res.status(403).json({ message: "Admin access required" });

    const { userId, periodStart, periodEnd } = req.query;
    if (!userId || !periodStart || !periodEnd) {
      return res.status(400).json({ message: "userId, periodStart, and periodEnd are required" });
    }

    let start: Date, end: Date;
    try {
      if (typeof userId !== "string" || typeof periodStart !== "string" || typeof periodEnd !== "string") {
        throw new Error("Payroll dates and userId must be strings");
      }
      ({ start, end } = payrollDateRange(periodStart, periodEnd));
    } catch (error: any) {
      return res.status(400).json({ message: error.message });
    }

    const entries = await storage.getTimeEntriesForUserInPeriod(userId as string, start, end);
    const completedEntries = entries.filter(e => e.clockOutTime);

    const targetUser = await storage.getUser(userId as string);
    if (!targetUser) return res.status(404).json({ message: "Employee not found" });
    if (!isEmployee(targetUser)) return res.status(400).json({ message: "Subcontractors are excluded from employee payroll" });
    const driveTimeAllowance = targetUser?.driveTimeAllowance ?? 45;

    const driveExclusions = computeDriveExclusionsForUser(completedEntries, driveTimeAllowance);

    let driveMinutes = 0;
    let excludedDriveMinutes = 0;
    for (const entry of completedEntries) {
      const clockIn = new Date(entry.clockInTime).getTime();
      const clockOut = new Date(entry.clockOutTime!).getTime();
      const durationMinutes = (clockOut - clockIn) / (1000 * 60);
      const netMinutes = Math.round(Math.max(0, durationMinutes - (entry.breakMinutes || 0)));
      if (entry.locationType === "drive") {
        driveMinutes += netMinutes;
        excludedDriveMinutes += driveExclusions.get(entry.id) || 0;
      }
    }

    const overtimeReport = paycheckOvertime(
      { userId, periodStart, periodEnd } as { userId: string; periodStart: string; periodEnd: string },
      await loadPaycheckReadData({ userId, periodStart, periodEnd } as { userId: string; periodStart: string; periodEnd: string }),
    );
    const ptoMinutes = await approvedPtoMinutes(db, userId, start, end);

    res.json({
      totalMinutes: overtimeReport.totals.regularMinutes,
      overtimeMinutes: overtimeReport.totals.overtimeMinutes,
      weeks: overtimeReport.weeks,
      existingPaychecks: overtimeReport.existingPaychecks,
      ptoMinutes,
      driveMinutes: Math.round(driveMinutes),
      excludedDriveMinutes: overtimeReport.totals.excludedDriveMinutes,
      entryCount: completedEntries.length,
      entries: completedEntries,
    });
  });

  app.post("/api/admin/paychecks", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user) return res.status(401).json({ message: "Not authenticated" });
    if (user.role !== "admin") return res.status(403).json({ message: "Admin access required" });

    const { userId, periodStart, periodEnd, hourlyRate, totalMinutes, totalPay, notes, overtimeMinutes } = req.body;

    if (!userId || !periodStart || !periodEnd || hourlyRate == null || totalMinutes == null || totalPay == null) {
      return res.status(400).json({ message: "Missing required fields" });
    }

    try {
      if (typeof userId !== "string" || typeof periodStart !== "string" || typeof periodEnd !== "string") {
        throw new PayrollError("Payroll dates and userId must be strings", 400);
      }
      let range;
      try { range = payrollDateRange(periodStart, periodEnd); }
      catch (error: any) { throw new PayrollError(error.message, 400); }
      const rate = Number(hourlyRate);
      if (overtimeMinutes !== undefined && (!Number.isSafeInteger(overtimeMinutes) || overtimeMinutes < 0 || overtimeMinutes > 527040)) {
        throw new PayrollError("Invalid overtime minutes", 400);
      }
      if (!Number.isFinite(rate) || rate <= 0 || rate > 10000 ||
          !Number.isSafeInteger(Number(totalMinutes)) || Number(totalMinutes) < 0 || Number(totalMinutes) > 527040 ||
          !Number.isFinite(Number(totalPay)) || Number(totalPay) < 0 || Number(totalPay) > 87840000) {
        throw new PayrollError("Invalid payroll amounts", 400);
      }
      const paycheck = await createPayrollPaycheck({
        userId, periodStart: range.start, periodEnd: range.end, hourlyRate: rate,
        totalMinutes: 0, totalPay: 0, notes: notes || null, createdBy: user.id,
        ...(overtimeMinutes !== undefined ? { overtimeMinutes } : {}),
      });
      res.json(paycheck);
    } catch (error: any) {
      res.status(error instanceof PayrollError ? error.status : 500).json({ message: error.message });
    }
  });

  app.get("/api/admin/paychecks/:id/recalculate-preview", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user) return res.status(401).json({ message: "Not authenticated" });
    if (user.role !== "admin") return res.status(403).json({ message: "Admin access required" });
    try { res.json(await previewPaycheck(req.params.id)); }
    catch (error: any) {
      res.status(error instanceof PayrollError ? error.status : 500).json({ message: error.message });
    }
  });

  app.post("/api/admin/paychecks/:id/recalculate", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user) return res.status(401).json({ message: "Not authenticated" });
    if (user.role !== "admin") return res.status(403).json({ message: "Admin access required" });
    try { res.json(await recalculatePaycheck(req.params.id, req.body?.expectedSnapshot)); }
    catch (error: any) {
      res.status(error instanceof PayrollError ? error.status : 500).json({ message: error.message });
    }
  });

  app.patch("/api/admin/paychecks/:id", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user) return res.status(401).json({ message: "Not authenticated" });
    if (user.role !== "admin") return res.status(403).json({ message: "Admin access required" });

    const { totalMinutes, overtimeMinutes, hourlyRate, notes } = req.body;
    const updateData: any = {};

    if (totalMinutes !== undefined) {
      const val = Number(totalMinutes);
      if (!Number.isSafeInteger(val) || val < 0 || val > 527040) return res.status(400).json({ message: "Invalid total minutes" });
      updateData.totalMinutes = val;
    }
    if (overtimeMinutes !== undefined) {
      const val = Number(overtimeMinutes);
      if (!Number.isSafeInteger(val) || val < 0 || val > 527040) return res.status(400).json({ message: "Invalid overtime minutes" });
      updateData.overtimeMinutes = val;
    }
    if (hourlyRate !== undefined) {
      const val = Number(hourlyRate);
      if (!Number.isFinite(val) || val <= 0 || val > 10000) return res.status(400).json({ message: "Invalid hourly rate" });
      updateData.hourlyRate = val;
    }
    if (notes !== undefined) updateData.notes = notes;

    try { res.json(await editPayrollPaycheck(req.params.id, updateData)); }
    catch (error: any) {
      res.status(error instanceof PayrollError ? error.status : 500).json({ message: error.message });
    }
  });

  app.delete("/api/admin/paychecks/:id", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user) return res.status(401).json({ message: "Not authenticated" });
    if (user.role !== "admin") return res.status(403).json({ message: "Admin access required" });

    try {
      await deletePayrollPaycheck(req.params.id);
      res.json({ success: true });
    } catch (error: any) {
      res.status(error instanceof PayrollError ? error.status : 500).json({ message: error.message });
    }
  });

  // ===== Wise Integration Routes =====

  // Get Wise profile info and check if configured
  app.get("/api/admin/wise/status", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user) return res.status(401).json({ message: "Not authenticated" });
    if (user.role !== "admin") return res.status(403).json({ message: "Admin access required" });

    try {
      const { isWiseConfigured, getWiseProfile } = await import("./wise");
      if (!isWiseConfigured()) {
        return res.json({ configured: false, profile: null });
      }
      const profile = await getWiseProfile();
      res.json({ configured: !!profile, profile });
    } catch (error: any) {
      res.json({ configured: false, profile: null, error: error.message });
    }
  });

  app.post("/api/admin/wise/quote", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user) return res.status(401).json({ message: "Not authenticated" });
    if (user.role !== "admin") return res.status(403).json({ message: "Admin access required" });

    try {
      const { sourceAmount, sourceCurrency, targetCurrency, recipientAccountType } = req.body;
      if (!sourceAmount || !sourceCurrency || !targetCurrency) {
        return res.status(400).json({ message: "sourceAmount, sourceCurrency, and targetCurrency are required" });
      }

      const { isWiseConfigured, getWiseProfile, createQuote } = await import("./wise");
      if (!isWiseConfigured()) {
        return res.status(400).json({ message: "Wise is not configured" });
      }

      const profile = await getWiseProfile();
      if (!profile) {
        return res.status(500).json({ message: "Could not get Wise profile" });
      }

      const payOut = recipientAccountType === "email" ? "BALANCE" : undefined;
      const quote = await createQuote(profile.id, sourceAmount, sourceCurrency, targetCurrency, payOut);

      const enabledOptions = (quote.paymentOptions || []).filter((po: any) => !po.disabled);

      const preferredPayIn = ["DIRECT_DEBIT", "BALANCE", "DEBIT", "BANK_TRANSFER"];
      let paymentOption = null;
      for (const method of preferredPayIn) {
        paymentOption = enabledOptions.find((po: any) => po.payIn === method);
        if (paymentOption) break;
      }
      if (!paymentOption) {
        paymentOption = enabledOptions.sort((a: any, b: any) => (a.fee?.total ?? 999) - (b.fee?.total ?? 999))[0]
          || quote.paymentOptions?.[0];
      }

      const fee = paymentOption?.fee?.total ?? 0;
      const feeCurrency = paymentOption?.sourceCurrency ?? sourceCurrency;
      const rate = quote.rate ?? 1;
      const optTargetAmount = paymentOption?.targetAmount ?? quote.targetAmount ?? sourceAmount;

      res.json({
        sourceAmount,
        targetAmount: Math.round(optTargetAmount * 100) / 100,
        sourceCurrency: quote.sourceCurrency ?? sourceCurrency,
        targetCurrency: quote.targetCurrency ?? targetCurrency,
        rate,
        fee: Math.round(fee * 100) / 100,
        feeCurrency,
      });
    } catch (error: any) {
      console.error("Error getting Wise quote:", error);
      res.status(500).json({ message: error.message });
    }
  });

  // Only expose recipient identifiers and display names, never bank details.
  app.get("/api/admin/wise/saved-recipients", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user) return res.status(401).json({ message: "Not authenticated" });
    if (user.role !== "admin") return res.status(403).json({ message: "Admin access required" });
    try {
      const { getWiseProfile, getRecipients } = await import("./wise");
      const profile = await getWiseProfile();
      if (!profile) return res.status(400).json({ message: "Connect Wise first." });
      const recipients = await getRecipients(profile.id);
      if (!Array.isArray(recipients)) throw new Error("Unexpected recipient response");
      res.json(recipients.filter((r: any) => r.active !== false).map((r: any) => ({
        id: r.id, name: r.accountHolderName, currency: r.currency, type: r.type,
      })));
    } catch {
      res.status(502).json({ message: "Could not load your saved Wise recipients. Check your Wise connection and try again." });
    }
  });

  app.post("/api/admin/wise/link-recipient", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user) return res.status(401).json({ message: "Not authenticated" });
    if (user.role !== "admin") return res.status(403).json({ message: "Admin access required" });
    const parsed = z.object({ userId: z.string().min(1), recipientId: z.number().int().positive() }).strict().safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "Select an employee and a saved Wise recipient." });
    try {
      if (!await storage.getUser(parsed.data.userId)) return res.status(404).json({ message: "Employee not found" });
      const { getWiseProfile, getRecipients } = await import("./wise");
      const profile = await getWiseProfile();
      if (!profile) return res.status(400).json({ message: "Connect Wise first." });
      const recipients = await getRecipients(profile.id);
      const selected = Array.isArray(recipients) && recipients.find((r: any) => r.id === parsed.data.recipientId && r.active !== false);
      if (!selected) return res.status(400).json({ message: "Recipient is not available in your Wise profile. Refresh and select again." });
      const data = {
        userId: parsed.data.userId, name: selected.accountHolderName, currency: selected.currency,
        accountType: selected.type, wiseRecipientId: selected.id, email: null, accountDetails: null,
      };
      const existing = await storage.getWiseRecipientForUser(parsed.data.userId);
      const saved = existing ? await storage.updateWiseRecipient(existing.id, data) : await storage.createWiseRecipient(data);
      const { accountDetails: _accountDetails, ...safe } = saved!;
      res.json(safe);
    } catch {
      res.status(502).json({ message: "Could not link the Wise recipient. Please try again." });
    }
  });

  // List Wise recipients from our database
  app.get("/api/admin/wise/recipients", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user) return res.status(401).json({ message: "Not authenticated" });
    if (user.role !== "admin") return res.status(403).json({ message: "Admin access required" });

    const recipients = await storage.getAllWiseRecipients();
    // ProTech OS: bank details are never returned (audit A-TCK-19).
    res.json(recipients.map(({ accountDetails: _accountDetails, ...recipient }) => recipient));
  });

  // Get Wise recipient for a specific user
  app.get("/api/admin/wise/recipients/user/:userId", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user) return res.status(401).json({ message: "Not authenticated" });
    if (user.role !== "admin") return res.status(403).json({ message: "Admin access required" });

    const recipient = await storage.getWiseRecipientForUser(req.params.userId);
    if (!recipient) return res.json(null);
    const { accountDetails: _accountDetails, ...safe } = recipient;
    res.json(safe);
  });

  // Create/save a Wise recipient (links a technician to their Wise account details)
  app.post("/api/admin/wise/recipients", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user) return res.status(401).json({ message: "Not authenticated" });
    if (user.role !== "admin") return res.status(403).json({ message: "Admin access required" });

    try {
      const { userId, name, email, currency, accountType, accountDetails } = req.body;
      if (!userId || !name || !accountType) {
        return res.status(400).json({ message: "userId, name, and accountType are required" });
      }

      const { isWiseConfigured, getWiseProfile, createRecipient } = await import("./wise");

      let wiseRecipientId: number | null = null;

      // ProTech OS: creating a recipient changes Wise, an outside system, so it only happens once outbound
      // sends are switched on (plan §1); bank details are passed to Wise but never stored (audit A-TCK-19).
      if (isWiseConfigured() && outboundEnabled() && accountDetails) {
        const profile = await getWiseProfile();
        if (profile) {
          try {
            const parsedDetails = typeof accountDetails === "string" ? JSON.parse(accountDetails) : accountDetails;
            const wiseRecipient = await createRecipient(profile.id, {
              accountHolderName: name,
              currency: currency || "USD",
              type: accountType,
              details: parsedDetails,
            });
            wiseRecipientId = wiseRecipient.id;
          } catch (wiseError: any) {
            console.error("Failed to create Wise recipient:", wiseError.message);
          }
        }
      }

      const recipient = await storage.createWiseRecipient({
        userId,
        name,
        email: email || null,
        currency: currency || "USD",
        accountType,
        accountDetails: null,
        wiseRecipientId,
      });

      const { accountDetails: _stored, ...safe } = recipient;
      res.json(safe);
    } catch (error: any) {
      console.error("Error creating Wise recipient:", error);
      res.status(500).json({ message: error.message });
    }
  });

  // Delete a Wise recipient
  app.delete("/api/admin/wise/recipients/:id", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user) return res.status(401).json({ message: "Not authenticated" });
    if (user.role !== "admin") return res.status(403).json({ message: "Admin access required" });

    const deleted = await storage.deleteWiseRecipient(req.params.id);
    if (!deleted) return res.status(404).json({ message: "Recipient not found" });
    res.json({ success: true });
  });

  // Send a paycheck via Wise.
  // ProTech OS: this route must never send money (Q4; audit A-TCK-20/28: the screen never used it and its
  // amount rule disagrees with the payroll SOP). It is kept so a caller gets a clear answer; "Pay via Wise"
  // (quote, then open wise.com) is how paychecks are paid.
  const WISE_SEND_OFF = "Sending money through Wise is not switched on in ProTech OS. Use Pay via Wise, which opens wise.com with the amount to send.";
  app.post("/api/admin/paychecks/:id/send-wise", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user) return res.status(401).json({ message: "Not authenticated" });
    if (user.role !== "admin") return res.status(403).json({ message: "Admin access required" });
    res.status(501).json({ message: WISE_SEND_OFF, sent: false });
  });

  // Check Wise transfer status for a paycheck (ProTech OS: the saved status only; Wise is not contacted).
  app.get("/api/admin/paychecks/:id/wise-status", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user) return res.status(401).json({ message: "Not authenticated" });
    if (user.role !== "admin") return res.status(403).json({ message: "Admin access required" });
    const paycheck = await storage.getPaycheck(req.params.id);
    if (!paycheck) return res.status(404).json({ message: "Paycheck not found" });
    if (!paycheck.wiseTransferId) return res.json({ status: "not_sent" });
    res.json({ status: paycheck.wiseStatus, transferId: paycheck.wiseTransferId, message: WISE_SEND_OFF });
  });

  // Send daily calendar digest (admin only): today's events from the calendar connected in Admin → Integrations.
  app.post("/api/admin/calendar-digest", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user) {
      return res.status(401).json({ message: "Not authenticated" });
    }
    if (user.role !== "admin") {
      return res.status(403).json({ message: "Admin access required" });
    }
    try {
      const out = await sendCalendarDigest(new Date(), { manual: true });
      if (!out.sent) return res.status(400).json({ message: out.message });
      res.json(out);
    } catch (error) {
      res.status(502).json({ message: error instanceof Error ? error.message : "Google Calendar could not be read" });
    }
  });

  // The 7 AM digest, reminders, drive alerts, overtime watch and paycheck generation ran on in-process
  // timers here. ProTech OS: they are scheduled jobs (jobs.ts, vercel.json; audit A-TCK-10).

  // Reminder actions: the Slack buttons "Snooze for 1 Hour", "Day Off" and "Clock Out Now".
  // ProTech OS: the notification opens the Timeclock reminder page, which confirms with a POST here
  // (never a GET that changes data). Each action has its own token that ends with the Eastern day,
  // checked in constant time before anything about the worker is read (audit A-TCK-18).
  app.post("/api/reminder-actions/:action", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user) return res.status(401).json({ message: "Not authenticated" });
    const action = req.params.action as ReminderAction;
    const parsed = z.object({ userId: z.string().min(1).max(200), token: z.string().min(10).max(300) }).safeParse(req.body);
    if (!(REMINDER_ACTIONS as readonly string[]).includes(action) || !parsed.success) {
      return res.status(400).json({ message: "Invalid reminder action" });
    }
    const { userId, token } = parsed.data;
    if (!await validReminderActionToken(action, userId, token)) {
      return res.status(403).json({ message: "Invalid or expired link. A new link is included in each reminder." });
    }
    const worker = await storage.getUser(userId);
    if (!worker || !receivesWorkerReminders(worker)) {
      return res.status(404).json({ message: "User not found" });
    }
    const name = worker.displayName || `${worker.firstName} ${worker.lastName}`;
    const workerCoreId = worker.coreUserId;

    if (action === "snooze-clock-in" || action === "snooze-clock-out") {
      const snoozeUntil = new Date(Date.now() + 60 * 60 * 1000);
      const clockIn = action === "snooze-clock-in";
      if (clockIn) await storage.snoozeClockInReminder(userId, snoozeUntil);
      else await storage.snoozeClockOutReminder(userId, snoozeUntil);
      const which = clockIn ? "clock-in" : "clock-out";
      const resumes = clockIn ? "if still not clocked in" : "if still clocked in";
      await sendClocktrackSlackNotification({
        text: `${name}'s ${which} reminders have been snoozed for 1 hour.`,
        blocks: [{ type: "section", text: { type: "mrkdwn", text: `*${clockIn ? "Clock-In" : "Clock-Out"} Reminder Snoozed*\n${name}'s ${which} reminders have been snoozed for 1 hour. They will resume after that ${resumes}.` } }],
      }, { kind: "reminder-snoozed", alsoNotify: [workerCoreId] });
      return res.json({
        title: `${clockIn ? "Clock-in" : "Clock-out"} reminders snoozed`,
        message: `${name}, your ${which} reminders have been snoozed for 1 hour. They will resume after that ${clockIn ? "if you're still not clocked in" : "if you're still clocked in"}.`,
      });
    }

    if (action === "day-off") {
      const endOfDayUTC = endOfEasternDay();
      await storage.updateUser(userId, { remindersMutedUntil: endOfDayUTC });
      await storage.snoozeClockInReminder(userId, endOfDayUTC);
      await storage.snoozeClockOutReminder(userId, endOfDayUTC);
      await sendClocktrackSlackNotification({
        text: `${name} has marked today as a day off. All reminders muted for the rest of the day.`,
        blocks: [{ type: "section", text: { type: "mrkdwn", text: `*Day Off* :palm_tree:\n${name} has marked today as a day off. All reminders have been muted for the rest of the day.` } }],
      }, { kind: "reminder-day-off", alsoNotify: [workerCoreId] });
      return res.json({
        title: "Day Off - Reminders Muted",
        message: `${name}, all reminders have been muted for the rest of today. They will automatically resume tomorrow.`,
      });
    }

    // drive-clock-out
    const activeShift = await storage.getActiveShiftForUser(userId);
    if (!activeShift) {
      return res.json({ title: "No active shift", message: "You don't have an active shift to clock out from." });
    }
    const clockOutTime = new Date();
    const updateData: any = { clockOutTime };
    if (activeShift.breakStartTime) {
      const breakElapsed = Math.round((clockOutTime.getTime() - new Date(activeShift.breakStartTime).getTime()) / 60000);
      updateData.breakMinutes = (activeShift.breakMinutes || 0) + breakElapsed;
      updateData.breakStartTime = null;
    }
    // ProTech OS: through the audited path like every other time change (the app wrote it directly).
    await auditedUpdateTimeEntry(user, activeShift.id, updateData, "drive_time_alert_clock_out");
    await sendClocktrackSlackNotification({
      text: `${name} clocked out via drive time alert.`,
      blocks: [{ type: "section", text: { type: "mrkdwn", text: `:white_check_mark: *${name}* has clocked out via the drive time alert.` } }],
    }, { kind: "reminder-drive-clock-out", alsoNotify: [workerCoreId] });
    return res.json({ title: "Clocked Out Successfully", message: `${name}, you have been clocked out.` });
  });

  // GrokBot MCP access (Settings). ProTech OS: bots use ProTech OS bot tokens (Admin → Bot tokens) on the one
  // ProTech OS MCP endpoint, with the timeclock:read / timeclock:write scopes; the app's own credentials are
  // not issued here. The audit list of the bots' Timeclock tool calls stays (TCK-172).
  const botTokensMoved = (_req: Request, res: Response) =>
    res.status(410).json({ message: "Bot tokens are managed in ProTech OS (Admin → Bot tokens)." });
  app.get("/api/admin/mcp/accounts", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user || user.role !== "admin") return res.status(403).json({ message: "Admin access required" });
    res.json([]);
  });
  app.post("/api/admin/mcp/accounts", botTokensMoved);
  app.post("/api/admin/mcp/accounts/:id/revoke", botTokensMoved);
  app.get("/api/admin/mcp/audits", async (req, res) => {
    const user = await getCurrentUser(req);
    if (!user || user.role !== "admin") return res.status(403).json({ message: "Admin access required" });
    res.json(await listMcpAudits(Number(req.query.limit) || 100));
  });

  return httpServer;
}

