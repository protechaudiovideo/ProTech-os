import { 
  type User, type InsertUser, 
  type Project, type InsertProject,
  type TimeEntry, type InsertTimeEntry, type TimeEntryWithProject, type ClockInInput,
  type UserCalendarCredentials, type InsertUserCalendarCredentials,
  type ClockInRequest, type InsertClockInRequest, type ClockInRequestWithUser,
  type ClockOutRequest, type InsertClockOutRequest, type ClockOutRequestWithDetails,
  type Paycheck, type InsertPaycheck, type PaycheckWithUser,
  type WiseRecipient, type InsertWiseRecipient,
  users, projects, timeEntries, userCalendarCredentials, clockInRequests, clockOutRequests, paychecks, wiseRecipients, appSettings
} from "@shared/schema/timeclock";
import { db } from "./db";
import type { ProjectDeletionResult } from "./project-deletion";
import { eq, and, gte, lt, lte, isNull, desc, sql } from "drizzle-orm";
import { addEasternDays } from "@shared/timeclock/payroll-period";

export interface IStorage {
  // Users
  getUser(id: string): Promise<User | undefined>;
  getUserByUsername(username: string): Promise<User | undefined>;
  getUserByEmail(email: string): Promise<User | undefined>;
  createUser(user: InsertUser): Promise<User>;
  updateUser(id: string, data: Partial<InsertUser>): Promise<User | undefined>;
  snoozeClockOutReminder(userId: string, until: Date): Promise<void>;
  snoozeClockInReminder(userId: string, until: Date): Promise<void>;
  deleteUser(id: string): Promise<boolean>;
  reactivateUser(id: string): Promise<boolean>;
  getAllUsers(includeInactive?: boolean): Promise<User[]>;
  
  // Projects
  getProject(id: string): Promise<Project | undefined>;
  getAllProjects(): Promise<Project[]>;
  createProject(project: InsertProject): Promise<Project>;
  updateProject(id: string, data: Partial<InsertProject>): Promise<Project | undefined>;
  deleteProject(id: string): Promise<ProjectDeletionResult>;
  
  // Time Entries
  getTimeEntry(id: string): Promise<TimeEntry | undefined>;
  getTimeEntriesForUser(userId: string, weekStart?: Date): Promise<TimeEntryWithProject[]>;
  getAllTimeEntries(weekStart?: Date, periodDays?: number): Promise<TimeEntryWithProject[]>;
  getTimeEntriesByProject(projectId: string): Promise<TimeEntryWithProject[]>;
  getActiveShiftForUser(userId: string): Promise<TimeEntryWithProject | null>;
  createTimeEntry(entry: InsertTimeEntry): Promise<TimeEntry>;
  switchTimeEntry(userId: string, currentEntryId: string, target: ClockInInput, previousNotes?: string): Promise<{ previousEntry: TimeEntry; entry: TimeEntry }>;
  updateTimeEntry(id: string, data: Partial<InsertTimeEntry>): Promise<TimeEntry | undefined>;
  deleteTimeEntry(id: string): Promise<boolean>;
  
  // Calendar Credentials
  getUserCalendarCredentials(userId: string): Promise<UserCalendarCredentials | undefined>;
  saveUserCalendarCredentials(credentials: InsertUserCalendarCredentials): Promise<UserCalendarCredentials>;
  updateUserCalendarCredentials(userId: string, data: Partial<InsertUserCalendarCredentials>): Promise<UserCalendarCredentials | undefined>;
  deleteUserCalendarCredentials(userId: string): Promise<boolean>;
  
  // Clock-in Requests
  getClockInRequest(id: string): Promise<ClockInRequest | undefined>;
  getPendingClockInRequests(): Promise<ClockInRequestWithUser[]>;
  getClockInRequestsForUser(userId: string): Promise<ClockInRequestWithUser[]>;
  createClockInRequest(request: InsertClockInRequest): Promise<ClockInRequest>;
  updateClockInRequest(id: string, data: Partial<ClockInRequest>): Promise<ClockInRequest | undefined>;
  
  // Clock-out Requests
  getClockOutRequest(id: string): Promise<ClockOutRequest | undefined>;
  getPendingClockOutRequests(): Promise<ClockOutRequestWithDetails[]>;
  getClockOutRequestsForUser(userId: string): Promise<ClockOutRequestWithDetails[]>;
  getPendingClockOutRequestForTimeEntry(timeEntryId: string): Promise<ClockOutRequest | null>;
  createClockOutRequest(request: InsertClockOutRequest): Promise<ClockOutRequest>;
  updateClockOutRequest(id: string, data: Partial<ClockOutRequest>): Promise<ClockOutRequest | undefined>;
  
  // Paychecks
  getPaycheck(id: string): Promise<Paycheck | undefined>;
  getAllPaychecks(): Promise<PaycheckWithUser[]>;
  getPaychecksForUser(userId: string): Promise<PaycheckWithUser[]>;
  createPaycheck(paycheck: InsertPaycheck): Promise<Paycheck>;
  updatePaycheck(id: string, data: Partial<Paycheck>): Promise<Paycheck | undefined>;
  deletePaycheck(id: string): Promise<boolean>;
  getTimeEntriesForUserInPeriod(userId: string, periodStart: Date, periodEnd: Date): Promise<TimeEntry[]>;
  
  // Wise Recipients
  getWiseRecipient(id: string): Promise<WiseRecipient | undefined>;
  getWiseRecipientForUser(userId: string): Promise<WiseRecipient | undefined>;
  getAllWiseRecipients(): Promise<WiseRecipient[]>;
  createWiseRecipient(recipient: InsertWiseRecipient): Promise<WiseRecipient>;
  updateWiseRecipient(id: string, data: Partial<InsertWiseRecipient>): Promise<WiseRecipient | undefined>;
  deleteWiseRecipient(id: string): Promise<boolean>;
  
  // App Settings
  getAppSetting(key: string): Promise<string | null>;
  setAppSetting(key: string, value: string): Promise<void>;
  claimAppSetting(key: string, claimValue: string, staleBefore: Date): Promise<boolean>;
  renewAppSettingClaim(key: string, claimValue: string): Promise<boolean>;
  completeAppSettingClaim(key: string, claimValue: string, completedValue: string): Promise<boolean>;
  releaseAppSettingClaim(key: string, claimValue: string): Promise<void>;

}

export class SwitchTimeEntryConflictError extends Error {
  constructor() {
    super("Current time entry is stale or no longer active");
    this.name = "SwitchTimeEntryConflictError";
  }
}

export function appendTimeEntryNotes(existing: string | null, additional?: string): string | null {
  if (additional === undefined || additional.length === 0) return existing;
  if (!existing) return additional;
  return `${existing}\n${additional}`;
}

type SwitchTransactionOperations = {
  lockCurrentEntry(id: string): Promise<TimeEntry | undefined>;
  closeCurrentEntry(id: string, data: Partial<InsertTimeEntry>): Promise<TimeEntry>;
  createTargetEntry(data: InsertTimeEntry): Promise<TimeEntry>;
};

export async function orchestrateTimeEntrySwitch(
  operations: SwitchTransactionOperations,
  userId: string,
  currentEntryId: string,
  target: ClockInInput,
  previousNotes?: string,
  switchedAt = new Date(),
): Promise<{ previousEntry: TimeEntry; entry: TimeEntry }> {
  const currentEntry = await operations.lockCurrentEntry(currentEntryId);
  if (!currentEntry || currentEntry.userId !== userId || currentEntry.clockOutTime !== null) {
    throw new SwitchTimeEntryConflictError();
  }

  let breakMinutes = currentEntry.breakMinutes ?? 0;
  if (currentEntry.breakStartTime) {
    breakMinutes += Math.max(
      0,
      Math.floor((switchedAt.getTime() - currentEntry.breakStartTime.getTime()) / 60000),
    );
  }

  const previousEntry = await operations.closeCurrentEntry(currentEntry.id, {
    clockOutTime: switchedAt,
    breakMinutes,
    breakStartTime: null,
    notes: appendTimeEntryNotes(currentEntry.notes, previousNotes),
  });
  const entry = await operations.createTargetEntry({
    userId,
    clockInTime: switchedAt,
    clockOutTime: null,
    locationType: target.locationType,
    projectId: target.projectId ?? null,
    notes: target.notes ?? null,
    breakMinutes: 0,
    breakStartTime: null,
    isManual: false,
    latitude: target.latitude ?? null,
    longitude: target.longitude ?? null,
    address: target.address ?? null,
  });

  return { previousEntry, entry };
}

export class DatabaseStorage implements IStorage {
  
  // User methods
  async getUser(id: string): Promise<User | undefined> {
    const [user] = await db.select().from(users).where(eq(users.id, id));
    return user;
  }

  async getUserByUsername(username: string): Promise<User | undefined> {
    const [user] = await db.select().from(users).where(eq(users.username, username));
    return user;
  }

  async getUserByEmail(email: string): Promise<User | undefined> {
    // ProTech OS: emails match regardless of case (audit A-TCK-25).
    const [user] = await db.select().from(users).where(sql`lower(${users.email}) = lower(${email})`);
    return user;
  }

  async createUser(insertUser: InsertUser): Promise<User> {
    const [user] = await db.insert(users).values({
      ...insertUser,
      username: insertUser.username,
      email: insertUser.email,
      password: insertUser.password,
      firstName: insertUser.firstName,
      lastName: insertUser.lastName,
      role: insertUser.employmentType === "subcontractor" ? null : insertUser.role || "technician",
      displayName: insertUser.displayName || `${insertUser.firstName} ${insertUser.lastName}`,
    }).returning();
    return user;
  }

  async updateUser(id: string, data: Partial<InsertUser>): Promise<User | undefined> {
    const [user] = await db.update(users)
      .set(data)
      .where(eq(users.id, id))
      .returning();
    return user;
  }

  async snoozeClockOutReminder(userId: string, until: Date): Promise<void> {
    await db.update(users)
      .set({ clockOutReminderSnoozedUntil: until })
      .where(eq(users.id, userId));
  }

  async snoozeClockInReminder(userId: string, until: Date): Promise<void> {
    await db.update(users)
      .set({ clockInReminderSnoozedUntil: until })
      .where(eq(users.id, userId));
  }

  async deleteUser(id: string): Promise<boolean> {
    const result = await db.update(users)
      .set({ isActive: false })
      .where(eq(users.id, id))
      .returning();
    return result.length > 0;
  }

  async reactivateUser(id: string): Promise<boolean> {
    const result = await db.update(users)
      .set({ isActive: true })
      .where(eq(users.id, id))
      .returning();
    return result.length > 0;
  }

  async getAllUsers(includeInactive = false): Promise<User[]> {
    if (includeInactive) {
      return db.select().from(users);
    }
    return db.select().from(users).where(eq(users.isActive, true));
  }

  // Project methods
  async getProject(id: string): Promise<Project | undefined> {
    const [project] = await db.select().from(projects).where(eq(projects.id, id));
    return project;
  }

  async getAllProjects(): Promise<Project[]> {
    return db.select().from(projects);
  }

  async createProject(insertProject: InsertProject): Promise<Project> {
    const [project] = await db.insert(projects).values({
      name: insertProject.name,
      clientName: insertProject.clientName || null,
      address: insertProject.address || null,
      status: insertProject.status || "active",
    }).returning();
    return project;
  }

  async updateProject(id: string, data: Partial<InsertProject>): Promise<Project | undefined> {
    const [project] = await db.update(projects)
      .set(data)
      .where(eq(projects.id, id))
      .returning();
    return project;
  }

  async deleteProject(id: string): Promise<ProjectDeletionResult> {
    // Check dependencies in the delete statement rather than a separate
    // read-then-delete. Never cascade deletion into technicians' time history.
    const result = await db.delete(projects).where(and(
      eq(projects.id, id),
      sql`not exists (select 1 from ${timeEntries} where ${timeEntries.projectId} = ${projects.id})`,
      sql`not exists (select 1 from ${clockInRequests} where ${clockInRequests.projectId} = ${projects.id})`,
    )).returning({ id: projects.id });
    if (result.length) return "deleted";
    return await this.getProject(id) ? "in-use" : "not-found";
  }

  // Time Entry methods
  async getTimeEntry(id: string): Promise<TimeEntry | undefined> {
    const [entry] = await db.select().from(timeEntries).where(eq(timeEntries.id, id));
    return entry;
  }

  private async enrichTimeEntries(entries: TimeEntry[]): Promise<TimeEntryWithProject[]> {
    const allProjects = await this.getAllProjects();
    // ProTech OS: archived workers keep their names on old entries (audit A-TCK-12).
    const allUsers = await this.getAllUsers(true);
    
    return entries.map(entry => ({
      ...entry,
      project: entry.projectId ? allProjects.find(p => p.id === entry.projectId) : undefined,
      user: allUsers.find(u => u.id === entry.userId),
    }));
  }

  async getTimeEntriesForUser(userId: string, weekStart?: Date): Promise<TimeEntryWithProject[]> {
    let query = db.select().from(timeEntries).where(eq(timeEntries.userId, userId));
    
    if (weekStart) {
      // Eastern calendar days, as on Replit (TZ=America/New_York).
      const weekEnd = addEasternDays(weekStart, 7);
      
      query = db.select().from(timeEntries).where(
        and(
          eq(timeEntries.userId, userId),
          gte(timeEntries.clockInTime, weekStart),
          lt(timeEntries.clockInTime, weekEnd)
        )
      );
    }
    
    const entries = await query;
    return this.enrichTimeEntries(entries);
  }

  async getAllTimeEntries(weekStart?: Date, periodDays: number = 7): Promise<TimeEntryWithProject[]> {
    let entries: TimeEntry[];
    
    if (weekStart) {
      const periodEnd = addEasternDays(weekStart, periodDays);
      
      entries = await db.select().from(timeEntries).where(
        and(
          gte(timeEntries.clockInTime, weekStart),
          lt(timeEntries.clockInTime, periodEnd)
        )
      );
    } else {
      entries = await db.select().from(timeEntries);
    }
    
    return this.enrichTimeEntries(entries);
  }

  async getTimeEntriesByProject(projectId: string): Promise<TimeEntryWithProject[]> {
    const entries = await db.select().from(timeEntries).where(eq(timeEntries.projectId, projectId));
    return this.enrichTimeEntries(entries);
  }

  async getActiveShiftForUser(userId: string): Promise<TimeEntryWithProject | null> {
    const [entry] = await db.select().from(timeEntries).where(
      and(
        eq(timeEntries.userId, userId),
        isNull(timeEntries.clockOutTime)
      )
    );
    
    if (!entry) return null;
    
    const enriched = await this.enrichTimeEntries([entry]);
    return enriched[0] || null;
  }

  async createTimeEntry(insertEntry: InsertTimeEntry): Promise<TimeEntry> {
    const [entry] = await db.insert(timeEntries).values({
      userId: insertEntry.userId,
      clockInTime: insertEntry.clockInTime,
      clockOutTime: insertEntry.clockOutTime || null,
      locationType: insertEntry.locationType,
      projectId: insertEntry.projectId || null,
      notes: insertEntry.notes || null,
      breakMinutes: insertEntry.breakMinutes || 0,
      isManual: insertEntry.isManual || false,
      latitude: insertEntry.latitude ?? null,
      longitude: insertEntry.longitude ?? null,
      address: insertEntry.address || null,
    }).returning();
    return entry;
  }

  async switchTimeEntry(
    userId: string,
    currentEntryId: string,
    target: ClockInInput,
    previousNotes?: string,
  ): Promise<{ previousEntry: TimeEntry; entry: TimeEntry }> {
    return db.transaction(async (tx) => {
      const switchedAt = new Date();
      return orchestrateTimeEntrySwitch({
        async lockCurrentEntry(id) {
          const [entry] = await tx
            .select()
            .from(timeEntries)
            .where(eq(timeEntries.id, id))
            .for("update");
          return entry;
        },
        async closeCurrentEntry(id, data) {
          const [entry] = await tx
            .update(timeEntries)
            .set(data)
            .where(eq(timeEntries.id, id))
            .returning();
          return entry;
        },
        async createTargetEntry(data) {
          const [entry] = await tx.insert(timeEntries).values(data).returning();
          return entry;
        },
      }, userId, currentEntryId, target, previousNotes, switchedAt);
    });
  }

  async updateTimeEntry(id: string, data: Partial<InsertTimeEntry>): Promise<TimeEntry | undefined> {
    const [entry] = await db.update(timeEntries)
      .set(data)
      .where(eq(timeEntries.id, id))
      .returning();
    return entry;
  }

  async deleteTimeEntry(id: string): Promise<boolean> {
    const result = await db.delete(timeEntries).where(eq(timeEntries.id, id)).returning();
    return result.length > 0;
  }

  // Calendar Credentials methods
  async getUserCalendarCredentials(userId: string): Promise<UserCalendarCredentials | undefined> {
    const [credentials] = await db.select().from(userCalendarCredentials).where(eq(userCalendarCredentials.userId, userId));
    return credentials;
  }

  async saveUserCalendarCredentials(credentials: InsertUserCalendarCredentials): Promise<UserCalendarCredentials> {
    // Upsert - update if exists, insert if not
    const existing = await this.getUserCalendarCredentials(credentials.userId);
    if (existing) {
      const [updated] = await db.update(userCalendarCredentials)
        .set({
          accessToken: credentials.accessToken,
          refreshToken: credentials.refreshToken || existing.refreshToken,
          expiresAt: credentials.expiresAt,
          scope: credentials.scope,
          googleEmail: credentials.googleEmail,
        })
        .where(eq(userCalendarCredentials.userId, credentials.userId))
        .returning();
      return updated;
    }
    const [inserted] = await db.insert(userCalendarCredentials).values(credentials).returning();
    return inserted;
  }

  async updateUserCalendarCredentials(userId: string, data: Partial<InsertUserCalendarCredentials>): Promise<UserCalendarCredentials | undefined> {
    const [updated] = await db.update(userCalendarCredentials)
      .set(data)
      .where(eq(userCalendarCredentials.userId, userId))
      .returning();
    return updated;
  }

  async deleteUserCalendarCredentials(userId: string): Promise<boolean> {
    const result = await db.delete(userCalendarCredentials).where(eq(userCalendarCredentials.userId, userId)).returning();
    return result.length > 0;
  }

  // Clock-in Request methods
  async getClockInRequest(id: string): Promise<ClockInRequest | undefined> {
    const [request] = await db.select().from(clockInRequests).where(eq(clockInRequests.id, id));
    return request;
  }

  private async enrichClockInRequests(requests: ClockInRequest[]): Promise<ClockInRequestWithUser[]> {
    const allUsers = await this.getAllUsers(true);
    const allProjects = await this.getAllProjects();
    
    return requests.map(request => ({
      ...request,
      user: allUsers.find(u => u.id === request.userId),
      project: request.projectId ? allProjects.find(p => p.id === request.projectId) : undefined,
    }));
  }

  async getPendingClockInRequests(): Promise<ClockInRequestWithUser[]> {
    const requests = await db.select()
      .from(clockInRequests)
      .where(eq(clockInRequests.status, "pending"))
      .orderBy(desc(clockInRequests.createdAt));
    return this.enrichClockInRequests(requests);
  }

  async getClockInRequestsForUser(userId: string): Promise<ClockInRequestWithUser[]> {
    const requests = await db.select()
      .from(clockInRequests)
      .where(eq(clockInRequests.userId, userId))
      .orderBy(desc(clockInRequests.createdAt));
    return this.enrichClockInRequests(requests);
  }

  async createClockInRequest(request: InsertClockInRequest): Promise<ClockInRequest> {
    const [created] = await db.insert(clockInRequests).values({
      userId: request.userId,
      requestedClockInTime: request.requestedClockInTime,
      requestedClockOutTime: request.requestedClockOutTime || null,
      breakMinutes: request.breakMinutes || null,
      locationType: request.locationType,
      projectId: request.projectId || null,
      notes: request.notes || null,
      latitude: request.latitude || null,
      longitude: request.longitude || null,
      address: request.address || null,
      timeEntryId: request.timeEntryId || null,
    }).returning();
    return created;
  }

  async updateClockInRequest(id: string, data: Partial<ClockInRequest>): Promise<ClockInRequest | undefined> {
    const [updated] = await db.update(clockInRequests)
      .set(data)
      .where(eq(clockInRequests.id, id))
      .returning();
    return updated;
  }

  // Clock-out Request methods
  async getClockOutRequest(id: string): Promise<ClockOutRequest | undefined> {
    const [request] = await db.select().from(clockOutRequests).where(eq(clockOutRequests.id, id));
    return request;
  }

  private async enrichClockOutRequests(requests: ClockOutRequest[]): Promise<ClockOutRequestWithDetails[]> {
    const allUsers = await this.getAllUsers(true);
    const allTimeEntries = await db.select().from(timeEntries);
    
    return requests.map(request => ({
      ...request,
      user: allUsers.find(u => u.id === request.userId),
      timeEntry: allTimeEntries.find(t => t.id === request.timeEntryId),
    }));
  }

  async getPendingClockOutRequests(): Promise<ClockOutRequestWithDetails[]> {
    const requests = await db.select()
      .from(clockOutRequests)
      .where(eq(clockOutRequests.status, "pending"))
      .orderBy(desc(clockOutRequests.createdAt));
    return this.enrichClockOutRequests(requests);
  }

  async getClockOutRequestsForUser(userId: string): Promise<ClockOutRequestWithDetails[]> {
    const requests = await db.select()
      .from(clockOutRequests)
      .where(eq(clockOutRequests.userId, userId))
      .orderBy(desc(clockOutRequests.createdAt));
    return this.enrichClockOutRequests(requests);
  }

  async getPendingClockOutRequestForTimeEntry(timeEntryId: string): Promise<ClockOutRequest | null> {
    const [request] = await db.select()
      .from(clockOutRequests)
      .where(and(
        eq(clockOutRequests.timeEntryId, timeEntryId),
        eq(clockOutRequests.status, "pending")
      ));
    return request || null;
  }

  async createClockOutRequest(request: InsertClockOutRequest): Promise<ClockOutRequest> {
    const [created] = await db.insert(clockOutRequests).values({
      userId: request.userId,
      timeEntryId: request.timeEntryId,
      requestedClockOutTime: request.requestedClockOutTime,
      originalClockOutTime: request.originalClockOutTime || null,
      address: request.address || null,
      notes: request.notes || null,
    }).returning();
    return created;
  }

  async updateClockOutRequest(id: string, data: Partial<ClockOutRequest>): Promise<ClockOutRequest | undefined> {
    const [updated] = await db.update(clockOutRequests)
      .set(data)
      .where(eq(clockOutRequests.id, id))
      .returning();
    return updated;
  }

  // Paycheck methods
  async getPaycheck(id: string): Promise<Paycheck | undefined> {
    const [paycheck] = await db.select().from(paychecks).where(eq(paychecks.id, id));
    return paycheck;
  }

  private async enrichPaychecks(records: Paycheck[]): Promise<PaycheckWithUser[]> {
    const allUsers = await this.getAllUsers(true);
    return records.map(p => ({
      ...p,
      user: allUsers.find(u => u.id === p.userId),
      createdByUser: allUsers.find(u => u.id === p.createdBy),
    }));
  }

  async getAllPaychecks(): Promise<PaycheckWithUser[]> {
    const records = await db.select().from(paychecks).orderBy(desc(paychecks.createdAt));
    return this.enrichPaychecks(records);
  }

  async getPaychecksForUser(userId: string): Promise<PaycheckWithUser[]> {
    const records = await db.select().from(paychecks)
      .where(eq(paychecks.userId, userId))
      .orderBy(desc(paychecks.createdAt));
    return this.enrichPaychecks(records);
  }

  async createPaycheck(paycheck: InsertPaycheck): Promise<Paycheck> {
    const [created] = await db.insert(paychecks).values(paycheck).returning();
    return created;
  }

  async updatePaycheck(id: string, data: Partial<Paycheck>): Promise<Paycheck | undefined> {
    const [updated] = await db.update(paychecks).set(data).where(eq(paychecks.id, id)).returning();
    return updated;
  }

  async deletePaycheck(id: string): Promise<boolean> {
    const result = await db.delete(paychecks).where(eq(paychecks.id, id)).returning();
    return result.length > 0;
  }

  async getTimeEntriesForUserInPeriod(userId: string, periodStart: Date, periodEnd: Date): Promise<TimeEntry[]> {
    return db.select().from(timeEntries).where(
      and(
        eq(timeEntries.userId, userId),
        gte(timeEntries.clockInTime, periodStart),
        lte(timeEntries.clockInTime, periodEnd)
      )
    );
  }

  // Wise Recipient methods
  async getWiseRecipient(id: string): Promise<WiseRecipient | undefined> {
    const [recipient] = await db.select().from(wiseRecipients).where(eq(wiseRecipients.id, id));
    return recipient;
  }

  async getWiseRecipientForUser(userId: string): Promise<WiseRecipient | undefined> {
    const [recipient] = await db.select().from(wiseRecipients).where(eq(wiseRecipients.userId, userId));
    return recipient;
  }

  async getAllWiseRecipients(): Promise<WiseRecipient[]> {
    return db.select().from(wiseRecipients).orderBy(desc(wiseRecipients.createdAt));
  }

  async createWiseRecipient(recipient: InsertWiseRecipient): Promise<WiseRecipient> {
    const [created] = await db.insert(wiseRecipients).values(recipient).returning();
    return created;
  }

  async updateWiseRecipient(id: string, data: Partial<InsertWiseRecipient>): Promise<WiseRecipient | undefined> {
    const [updated] = await db.update(wiseRecipients).set(data).where(eq(wiseRecipients.id, id)).returning();
    return updated;
  }

  async deleteWiseRecipient(id: string): Promise<boolean> {
    const result = await db.delete(wiseRecipients).where(eq(wiseRecipients.id, id)).returning();
    return result.length > 0;
  }

  async getAppSetting(key: string): Promise<string | null> {
    const [row] = await db.select().from(appSettings).where(eq(appSettings.key, key));
    return row?.value ?? null;
  }

  async setAppSetting(key: string, value: string): Promise<void> {
    await db.insert(appSettings)
      .values({ key, value, updatedAt: new Date() })
      .onConflictDoUpdate({
        target: appSettings.key,
        set: { value, updatedAt: new Date() },
      });
  }

  async claimAppSetting(
    key: string,
    claimValue: string,
    staleBefore: Date,
  ): Promise<boolean> {
    const inserted = await db.insert(appSettings)
      .values({ key, value: claimValue, updatedAt: new Date() })
      .onConflictDoNothing({ target: appSettings.key })
      .returning();
    if (inserted.length > 0) return true;

    const reclaimed = await db.update(appSettings)
      .set({ value: claimValue, updatedAt: new Date() })
      .where(and(
        eq(appSettings.key, key),
        lt(appSettings.updatedAt, staleBefore),
        sql`${appSettings.value} LIKE 'pending:%'`,
      ))
      .returning();
    return reclaimed.length > 0;
  }

  async completeAppSettingClaim(
    key: string,
    claimValue: string,
    completedValue: string,
  ): Promise<boolean> {
    const completed = await db.update(appSettings)
      .set({ value: completedValue, updatedAt: new Date() })
      .where(and(
        eq(appSettings.key, key),
        eq(appSettings.value, claimValue),
      ))
      .returning();
    return completed.length > 0;
  }

  async renewAppSettingClaim(key: string, claimValue: string): Promise<boolean> {
    const renewed = await db.update(appSettings)
      .set({ updatedAt: new Date() })
      .where(and(
        eq(appSettings.key, key),
        eq(appSettings.value, claimValue),
      ))
      .returning();
    return renewed.length > 0;
  }

  async releaseAppSettingClaim(key: string, claimValue: string): Promise<void> {
    await db.delete(appSettings).where(and(
      eq(appSettings.key, key),
      eq(appSettings.value, claimValue),
    ));
  }
  // ProTech OS: no seed users, passwords or demo data (audit A-TCK-03).
}

export const storage = new DatabaseStorage();
