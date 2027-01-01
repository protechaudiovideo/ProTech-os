import type { StageSnapshot } from "./staging";
import { allowanceLabor } from "./transfer-labor";
import { randomUUID } from "crypto";
import { withPickupDefault } from "@shared/projects/item-defaults";
import { classifyManual, type ManualCategory } from "@shared/projects/manual-categories";
import { mapProjectDetailRow, mapProjectListRow, projectScopeColumns } from "./project-row-mapping";
import { 
  projects, 
  items, 
  dropdownOptions, 
  PACKAGE_SYNC_SETTING_ID,
  PACKAGE_SYNC_SETTING_KEY,
  itemActivityLog,
  itemComments,
  userRoles,
  productManuals,
  itemManuals,
  projectDocuments,
  technicianChecklists,
  type Project, 
  type InsertProject,
  type Item,
  type InsertItem,
  type DropdownOption,
  type InsertDropdownOption,
  type ItemActivityLog,
  type InsertItemActivityLog,
  type ItemComment,
  type InsertItemComment,
  type UserRole,
  type InsertUserRole,
  type ProjectWithStats,
  type ProductManual,
  type InsertProductManual,
  type ItemManual,
  type InsertItemManual,
  type ItemManualWithDetails,
  type ProjectDocument,
  type InsertProjectDocument,
  type TechnicianChecklist,
  type InsertTechnicianChecklist,
} from "@shared/schema/projects";
import { db } from "./db";
import { unreservedCopy } from "./stock-stage";
import { updateItemWithDeduction } from "./inventory-deduction";
import { COUNTED_ITEM_SQL } from "@shared/projects/item-visibility";
import { withoutInventoryNote } from "@shared/projects/inventory-note";
import { eq, and, sql, desc, inArray } from "drizzle-orm";

// PRO-303 option F: counters skip Returned rows and dropped rows
// (see isDroppedItem in shared/item-visibility.ts).
const counted = sql.raw(COUNTED_ITEM_SQL);

export interface IStorage {
  // Projects
  getProjects(withClients?: boolean): Promise<ProjectWithStats[]>;
  getProject(id: string): Promise<ProjectWithStats | undefined>;
  createProject(project: InsertProject): Promise<Project>;
  updateProject(id: string, updates: Partial<InsertProject>): Promise<Project | undefined>;
  setProjectScopeOfWork(id: string, scopeOfWork: string): Promise<boolean>;
  deleteProject(id: string): Promise<void>;
  duplicateProject(id: string, newName: string): Promise<Project | undefined>;

  // Items
  getItemsByProject(projectId: string): Promise<Item[]>;
  getItem(id: string): Promise<Item | undefined>;
  createItem(item: InsertItem): Promise<Item>;
  updateItem(id: string, updates: Partial<InsertItem>, expectedStage?: StageSnapshot): Promise<Item | undefined>;
  deleteItem(id: string): Promise<void>;
  createManyItems(items: InsertItem[]): Promise<Item[]>;

  // Dropdown Options
  getDropdownOptions(): Promise<DropdownOption[]>;
  getDropdownOptionsByType(type: string): Promise<DropdownOption[]>;
  getDToolsItemLocations(): Promise<string[]>;
  createDropdownOption(option: InsertDropdownOption): Promise<DropdownOption>;
  updateDropdownOption(id: string, updates: Partial<InsertDropdownOption>): Promise<DropdownOption | undefined>;
  deleteDropdownOption(id: string): Promise<void>;

  // Application Settings
  getPackageSyncEnabled(): Promise<boolean>;
  setPackageSyncEnabled(enabled: boolean): Promise<boolean>;

  // Activity Log
  getActivityLogByItem(itemId: string): Promise<ItemActivityLog[]>;
  createActivityLog(log: InsertItemActivityLog): Promise<ItemActivityLog>;

  // Comments
  getCommentsByItem(itemId: string): Promise<ItemComment[]>;
  createComment(comment: InsertItemComment): Promise<ItemComment>;
  getCommentCountsByProject(projectId: string): Promise<Record<string, number>>;

  // User Roles
  getUserRole(userId: string): Promise<UserRole | undefined>;
  setUserRole(userId: string, role: string): Promise<UserRole>;

  // Project Documents
  getProjectDocuments(projectId: string): Promise<ProjectDocument[]>;
  getProjectDocument(id: string): Promise<ProjectDocument | undefined>;
  createProjectDocument(document: InsertProjectDocument): Promise<ProjectDocument>;
  deleteProjectDocument(id: string): Promise<void>;

  // Technician Checklists
  getTechnicianChecklist(projectId: string): Promise<TechnicianChecklist | undefined>;
  createTechnicianChecklist(checklist: InsertTechnicianChecklist): Promise<TechnicianChecklist>;
  reserveTechnicianChecklist(
    checklist: InsertTechnicianChecklist,
  ): Promise<{ checklist: TechnicianChecklist; created: boolean }>;
  updateTechnicianChecklist(
    id: string,
    updates: Partial<InsertTechnicianChecklist>,
  ): Promise<TechnicianChecklist | undefined>;
  completeTechnicianChecklist(
    id: string,
    generationVersion: string,
    sourceHash: string,
    sections: unknown,
    updatedBy?: string | null,
  ): Promise<TechnicianChecklist | undefined>;
  failTechnicianChecklist(
    id: string,
    generationVersion: string,
    sourceHash: string,
    message: string,
  ): Promise<TechnicianChecklist | undefined>;
  updateTechnicianChecklistIfRevision(
    id: string,
    revision: string,
    updates: Partial<InsertTechnicianChecklist>,
  ): Promise<TechnicianChecklist | undefined>;

  // Product Manuals
  getProductManuals(): Promise<ProductManual[]>;
  getProductManual(id: string): Promise<ProductManual | undefined>;
  createProductManual(manual: InsertProductManual): Promise<ProductManual>;
  updateProductManualName(id: string, name: string): Promise<void>;
  updateProductManualCategory(id: string, category: ManualCategory): Promise<void>;
  classifyUncategorizedManuals(): Promise<number>;
  updateProductManualFileUrl(id: string, fileUrl: string): Promise<void>;
  deleteProductManual(id: string): Promise<void>;

  // Item Manuals
  getItemManuals(itemId: string): Promise<ItemManualWithDetails[]>;
  linkItemManual(itemId: string, manualId: string, matchScore?: number): Promise<ItemManual>;
  unlinkItemManual(id: string): Promise<void>;
  getItemManualsByProject(projectId: string): Promise<Record<string, ItemManualWithDetails[]>>;

  // Seeding
  seedDropdownOptions(): Promise<void>;
  seedDemoProject(): Promise<void>;
}

export class DatabaseStorage implements IStorage {
  private buildProjectWithStats(project: any, stats: any): ProjectWithStats {
    const totalItems = Number(stats?.total_items ?? 0);
    const readyItems = Number(stats?.ready_items ?? 0);
    return {
      ...project,
      totalItems,
      missingItems: Number(stats?.missing_items ?? 0),
      unaccountedItems: Number(stats?.unaccounted_items ?? 0),
      readyItems,
      installedItems: Number(stats?.installed_items ?? 0),
      testedItems: Number(stats?.tested_items ?? 0),
      totalCost: Number(stats?.total_cost ?? 0),
      percentReady: totalItems > 0 ? Math.round((readyItems / totalItems) * 100) : 0,
      percentComplete: totalItems > 0 ? Math.round((Number(stats?.installed_items ?? 0) / totalItems) * 100) : 0,
    };
  }

  async getProjects(withClients = false): Promise<ProjectWithStats[]> {
    // Only enrich the dashboard for people with Clients access. Keep contacts out of
    // the item aggregation so multiple contacts can never multiply equipment counts.
    const client = withClients ? sql`(
      SELECT json_build_object(
        'kind', c.kind, 'jobName', job.name, 'display', c.display_name, 'company', c.company_name, 'address', site.address,
        'person', concat_ws(' ', c.first_name, c.last_name),
        'contact', (SELECT min(ct.name) FROM core.contacts ct
                    WHERE ct.customer_id = c.id AND ct.is_primary AND c.kind = 'commercial'
                    HAVING count(*) = 1)
      )
      FROM core.projects job JOIN core.customers c ON c.id = job.customer_id
      LEFT JOIN intake.property_keys site ON site.id = job.property_id AND site.customer_id = c.id
      WHERE job.id = coalesce(p.core_project_id, p.history_job_id) AND c.removed_at IS NULL AND c.merged_into_id IS NULL
    )` : sql`NULL`;
    const rows = await db.execute(sql`
      SELECT p.*, ${client} AS linked_client,
        ${projectScopeColumns},
        COUNT(i.id) FILTER (WHERE ${counted})::int AS total_items,
        COUNT(i.id) FILTER (WHERE ${counted} AND i.in_bin_ready = 'No')::int AS missing_items,
        COUNT(i.id) FILTER (WHERE ${counted} AND COALESCE(i.in_bin_ready,'No') != 'Yes' AND COALESCE(i.in_bin_ready,'No') != 'N/A' AND COALESCE(i.installed,'No') != 'Yes')::int AS unaccounted_items,
        COUNT(i.id) FILTER (WHERE ${counted} AND i.in_bin_ready = 'Yes')::int AS ready_items,
        COUNT(i.id) FILTER (WHERE ${counted} AND i.installed = 'Yes')::int AS installed_items,
        COUNT(i.id) FILTER (WHERE ${counted} AND i.tested_provisioned = 'Yes')::int AS tested_items,
        COALESCE(SUM(i.extended_cost::numeric) FILTER (WHERE ${counted}), 0)::float AS total_cost
      FROM projects.projects p
      LEFT JOIN projects.items i ON i.project_id = p.id
      GROUP BY p.id, p.core_project_id
      ORDER BY p.updated_at DESC
    `);

    return (rows.rows as any[]).map((row) => {
      // Lists never carry WiFi names or passwords (see project-row-mapping).
      const project = mapProjectListRow(row);
      return this.buildProjectWithStats(project, row);
    });
  }

  async getProject(id: string): Promise<ProjectWithStats | undefined> {
    const rows = await db.execute(sql`
      SELECT p.*,
        ${projectScopeColumns},
        COUNT(i.id) FILTER (WHERE ${counted})::int AS total_items,
        COUNT(i.id) FILTER (WHERE ${counted} AND i.in_bin_ready = 'No')::int AS missing_items,
        COUNT(i.id) FILTER (WHERE ${counted} AND COALESCE(i.in_bin_ready,'No') != 'Yes' AND COALESCE(i.in_bin_ready,'No') != 'N/A' AND COALESCE(i.installed,'No') != 'Yes')::int AS unaccounted_items,
        COUNT(i.id) FILTER (WHERE ${counted} AND i.in_bin_ready = 'Yes')::int AS ready_items,
        COUNT(i.id) FILTER (WHERE ${counted} AND i.installed = 'Yes')::int AS installed_items,
        COUNT(i.id) FILTER (WHERE ${counted} AND i.tested_provisioned = 'Yes')::int AS tested_items,
        COALESCE(SUM(i.extended_cost::numeric) FILTER (WHERE ${counted}), 0)::float AS total_cost
      FROM projects.projects p
      LEFT JOIN projects.items i ON i.project_id = p.id
      WHERE p.id = ${id}
      GROUP BY p.id
    `);

    if (rows.rows.length === 0) return undefined;
    const row = rows.rows[0] as any;
    const project = mapProjectDetailRow(row);
    const result = this.buildProjectWithStats(project, row);
    if (project.dtoolsProjectId) result.allowanceLabor = await allowanceLabor(db, id);
    return result;
  }

  async createProject(project: InsertProject): Promise<Project> {
    const [newProject] = await db.insert(projects).values(project).returning();
    return newProject;
  }

  /** Writes only the scope_of_work column (used by the D-Tools scope refresh). */
  async setProjectScopeOfWork(id: string, scopeOfWork: string): Promise<boolean> {
    const updated = await db
      .update(projects)
      .set({ scopeOfWork })
      .where(eq(projects.id, id))
      .returning({ id: projects.id });
    return updated.length > 0;
  }

  async updateProject(id: string, updates: Partial<InsertProject>): Promise<Project | undefined> {
    const [updated] = await db
      .update(projects)
      .set({ ...updates, updatedAt: new Date() })
      .where(eq(projects.id, id))
      .returning();
    return updated;
  }

  async deleteProject(id: string): Promise<void> {
    await db.delete(projects).where(eq(projects.id, id));
  }

  async duplicateProject(id: string, newName: string): Promise<Project | undefined> {
    const original = await this.getProject(id);
    if (!original || original.historyOfId) return undefined;

    const newProject = await this.createProject({
      name: newName,
      projectDate: original.projectDate,
      notes: original.notes,
      scopeOfWork: original.scopeOfWork,
      clientName: original.clientName,
      siteAddress: original.siteAddress,
      status: "Active",
      createdById: original.createdById,
    });

    const originalItems = await this.getItemsByProject(id);
    for (const item of originalItems) {
      const { id: _, projectId: __, createdAt, updatedAt, ...itemData } = item;
      await this.createItem({ ...unreservedCopy(itemData), projectId: newProject.id });
    }

    return newProject;
  }

  // Items
  async getItemsByProject(projectId: string): Promise<Item[]> {
    return db.select().from(items).where(eq(items.projectId, projectId)).orderBy(items.group, items.itemName);
  }

  async getItem(id: string): Promise<Item | undefined> {
    const [item] = await db.select().from(items).where(eq(items.id, id));
    return item;
  }

  async createItem(item: InsertItem): Promise<Item> {
    item = withPickupDefault(withoutInventoryNote(item));
    const qty = item.qtyRequired || 0;
    const cost = parseFloat(String(item.costPerUnit || 0));
    const discount = parseFloat(String(item.discount || 0));
    const extendedCost = String(qty * cost - discount);
    const [newItem] = await db.insert(items).values({ ...item, extendedCost }).returning();
    return newItem;
  }

  async updateItem(id: string, updates: Partial<InsertItem>, expectedStage?: StageSnapshot): Promise<Item | undefined> {
    return updateItemWithDeduction(db, id, updates, expectedStage);
  }

  async deleteItem(id: string): Promise<void> {
    await db.delete(items).where(eq(items.id, id));
  }

  async createManyItems(itemsToCreate: InsertItem[]): Promise<Item[]> {
    const itemsWithCost = itemsToCreate.map(item => {
      item = withoutInventoryNote(item);
      const qty = item.qtyRequired || 0;
      const cost = parseFloat(String(item.costPerUnit || 0));
      const discount = parseFloat(String(item.discount || 0));
      return {
        ...item,
        extendedCost: String(qty * cost - discount),
      };
    });
    return db.insert(items).values(itemsWithCost).returning();
  }

  // Dropdown Options
  async getDropdownOptions(): Promise<DropdownOption[]> {
    return db.select().from(dropdownOptions).orderBy(dropdownOptions.type, dropdownOptions.sortOrder);
  }

  // Room names come from item locations on D-Tools imported projects. The
  // list is derived (no separate table), so typing a new room on an item is
  // enough for it to appear here afterwards.
  async getDToolsItemLocations(): Promise<string[]> {
    const rows = await db
      .selectDistinct({ location: sql<string>`trim(${items.location})` })
      .from(items)
      .innerJoin(projects, eq(items.projectId, projects.id))
      .where(sql`${projects.dtoolsProjectId} IS NOT NULL AND coalesce(trim(${items.location}), '') <> ''`);
    return rows
      .map(row => row.location)
      .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
  }

  async getDropdownOptionsByType(type: string): Promise<DropdownOption[]> {
    return db.select().from(dropdownOptions).where(eq(dropdownOptions.type, type)).orderBy(dropdownOptions.sortOrder);
  }

  async createDropdownOption(option: InsertDropdownOption): Promise<DropdownOption> {
    const [newOption] = await db.insert(dropdownOptions).values(option).returning();
    return newOption;
  }

  async updateDropdownOption(id: string, updates: Partial<InsertDropdownOption>): Promise<DropdownOption | undefined> {
    const [updated] = await db
      .update(dropdownOptions)
      .set({ ...updates, updatedAt: new Date() })
      .where(eq(dropdownOptions.id, id))
      .returning();
    return updated;
  }

  async deleteDropdownOption(id: string): Promise<void> {
    await db.delete(dropdownOptions).where(eq(dropdownOptions.id, id));
  }

  // Application Settings
  async getPackageSyncEnabled(): Promise<boolean> {
    const [setting] = await db
      .select({ enabled: dropdownOptions.isActive })
      .from(dropdownOptions)
      .where(eq(dropdownOptions.id, PACKAGE_SYNC_SETTING_ID));
    // ProTech OS: no stored setting means off, as packageSyncEnabled() (the sync itself) treats it.
    return setting?.enabled ?? false;
  }

  async setPackageSyncEnabled(enabled: boolean): Promise<boolean> {
    const [setting] = await db
      .insert(dropdownOptions)
      .values({
        id: PACKAGE_SYNC_SETTING_ID,
        type: "app_setting",
        value: PACKAGE_SYNC_SETTING_KEY,
        isActive: enabled,
        sortOrder: 0,
      })
      .onConflictDoUpdate({
        target: dropdownOptions.id,
        set: { isActive: enabled, updatedAt: new Date() },
      })
      .returning({ enabled: dropdownOptions.isActive });
    return setting.enabled ?? enabled;
  }

  // Activity Log
  async getActivityLogByItem(itemId: string): Promise<ItemActivityLog[]> {
    return db.select().from(itemActivityLog).where(eq(itemActivityLog.itemId, itemId)).orderBy(desc(itemActivityLog.createdAt));
  }

  async createActivityLog(log: InsertItemActivityLog): Promise<ItemActivityLog> {
    const [newLog] = await db.insert(itemActivityLog).values(log).returning();
    return newLog;
  }

  // Comments
  async getCommentsByItem(itemId: string): Promise<ItemComment[]> {
    return db.select().from(itemComments).where(eq(itemComments.itemId, itemId)).orderBy(desc(itemComments.createdAt));
  }

  async createComment(comment: InsertItemComment): Promise<ItemComment> {
    const [newComment] = await db.insert(itemComments).values(comment).returning();
    return newComment;
  }

  async getCommentCountsByProject(projectId: string): Promise<Record<string, number>> {
    const rows = await db.execute(sql`
      SELECT ic.item_id, COUNT(ic.id)::int AS count
      FROM projects.item_comments ic
      INNER JOIN projects.items i ON i.id = ic.item_id
      WHERE i.project_id = ${projectId}
      GROUP BY ic.item_id
    `);

    const counts: Record<string, number> = {};
    for (const row of rows.rows as any[]) {
      counts[row.item_id] = row.count;
    }
    return counts;
  }

  // User Roles
  async getUserRole(userId: string): Promise<UserRole | undefined> {
    const [role] = await db.select().from(userRoles).where(eq(userRoles.userId, userId));
    return role;
  }

  async setUserRole(userId: string, role: string): Promise<UserRole> {
    const existing = await this.getUserRole(userId);
    if (existing) {
      const [updated] = await db
        .update(userRoles)
        .set({ role, updatedAt: new Date() })
        .where(eq(userRoles.userId, userId))
        .returning();
      return updated;
    }
    const [newRole] = await db.insert(userRoles).values({ userId, role }).returning();
    return newRole;
  }

  // Project Documents
  async getProjectDocuments(projectId: string): Promise<ProjectDocument[]> {
    return db
      .select()
      .from(projectDocuments)
      .where(eq(projectDocuments.projectId, projectId))
      .orderBy(desc(projectDocuments.createdAt));
  }

  async getProjectDocument(id: string): Promise<ProjectDocument | undefined> {
    const [document] = await db
      .select()
      .from(projectDocuments)
      .where(eq(projectDocuments.id, id));
    return document;
  }

  async createProjectDocument(document: InsertProjectDocument): Promise<ProjectDocument> {
    const [created] = await db.insert(projectDocuments).values(document).returning();
    return created;
  }

  async deleteProjectDocument(id: string): Promise<void> {
    await db.delete(projectDocuments).where(eq(projectDocuments.id, id));
  }

  // Technician Checklists
  async getTechnicianChecklist(projectId: string): Promise<TechnicianChecklist | undefined> {
    const [checklist] = await db
      .select()
      .from(technicianChecklists)
      .where(eq(technicianChecklists.projectId, projectId));
    return checklist;
  }

  async createTechnicianChecklist(checklist: InsertTechnicianChecklist): Promise<TechnicianChecklist> {
    const [created] = await db.insert(technicianChecklists).values(checklist).returning();
    return created;
  }

  /**
   * Reserve the single project row without replacing an existing draft. This
   * is the concurrency guard for lazy generation on a project detail page.
   */
  async reserveTechnicianChecklist(
    checklist: InsertTechnicianChecklist,
  ): Promise<{ checklist: TechnicianChecklist; created: boolean }> {
    const [created] = await db
      .insert(technicianChecklists)
      .values(checklist)
      .onConflictDoNothing({ target: technicianChecklists.projectId })
      .returning();
    return {
      checklist: created || (await this.getTechnicianChecklist(checklist.projectId))!,
      created: Boolean(created),
    };
  }

  async updateTechnicianChecklist(
    id: string,
    updates: Partial<InsertTechnicianChecklist>,
  ): Promise<TechnicianChecklist | undefined> {
    const [updated] = await db
      .update(technicianChecklists)
      .set({ ...updates, revision: randomUUID(), updatedAt: new Date() })
      .where(eq(technicianChecklists.id, id))
      .returning();
    return updated;
  }

  async updateTechnicianChecklistIfRevision(
    id: string,
    revision: string,
    updates: Partial<InsertTechnicianChecklist>,
  ): Promise<TechnicianChecklist | undefined> {
    const [updated] = await db
      .update(technicianChecklists)
      .set({ ...updates, revision: randomUUID(), updatedAt: new Date() })
      .where(and(
        eq(technicianChecklists.id, id),
        eq(technicianChecklists.revision, revision),
      ))
      .returning();
    return updated;
  }

  /**
   * Complete an AI generation only when the row is still the pending
   * generation that started this request. A manual save or newer generation
   * changes status/version and therefore makes this update a no-op.
   */
  async completeTechnicianChecklist(
    id: string,
    generationVersion: string,
    sourceHash: string,
    sections: unknown,
    updatedBy?: string | null,
  ): Promise<TechnicianChecklist | undefined> {
    const [updated] = await db
      .update(technicianChecklists)
      .set({
        sections,
        status: "draft",
        generationVersion: null,
        revision: randomUUID(),
        generationError: null,
        generatedAt: new Date(),
        updatedBy: updatedBy || null,
        updatedAt: new Date(),
      })
      .where(and(
        eq(technicianChecklists.id, id),
        eq(technicianChecklists.status, "pending"),
        eq(technicianChecklists.generationVersion, generationVersion),
        eq(technicianChecklists.sourceHash, sourceHash),
      ))
      .returning();
    return updated;
  }

  async failTechnicianChecklist(
    id: string,
    generationVersion: string,
    sourceHash: string,
    message: string,
  ): Promise<TechnicianChecklist | undefined> {
    const [updated] = await db
      .update(technicianChecklists)
      .set({
        status: "failed",
        generationVersion: null,
        revision: randomUUID(),
        generationError: message.slice(0, 2000),
        updatedAt: new Date(),
      })
      .where(and(
        eq(technicianChecklists.id, id),
        eq(technicianChecklists.status, "pending"),
        eq(technicianChecklists.generationVersion, generationVersion),
        eq(technicianChecklists.sourceHash, sourceHash),
      ))
      .returning();
    return updated;
  }

  // Product Manuals
  async getProductManuals(): Promise<ProductManual[]> {
    return await db.select().from(productManuals).orderBy(desc(productManuals.createdAt));
  }

  async getProductManual(id: string): Promise<ProductManual | undefined> {
    const [manual] = await db.select().from(productManuals).where(eq(productManuals.id, id));
    return manual;
  }

  async createProductManual(manual: InsertProductManual): Promise<ProductManual> {
    // ProTech OS (D-51): every new manual gets its category from its name unless one is given.
    const category = manual.category ?? classifyManual(manual.name, manual.fileName);
    const [created] = await db.insert(productManuals).values({ ...manual, category }).returning();
    return created;
  }

  async updateProductManualName(id: string, name: string): Promise<void> {
    // A category that was worked out from the old name follows the new one (AI matching renames uploads to the
    // product's name); one an admin chose stays.
    const [current] = await db.select().from(productManuals).where(eq(productManuals.id, id));
    const automatic = current && (!current.category || current.category === classifyManual(current.name, current.fileName));
    const set = automatic ? { name, category: classifyManual(name, current.fileName) } : { name };
    await db.update(productManuals).set(set).where(eq(productManuals.id, id));
  }

  async updateProductManualCategory(id: string, category: ManualCategory): Promise<void> {
    await db.update(productManuals).set({ category }).where(eq(productManuals.id, id));
  }

  /** Gives every manual without a category (rows from before D-51, rows the data move copies) its category. Idempotent. */
  async classifyUncategorizedManuals(): Promise<number> {
    const rows = await db
      .select({ id: productManuals.id, name: productManuals.name, fileName: productManuals.fileName })
      .from(productManuals)
      .where(sql`${productManuals.category} is null`);
    const byCategory = new Map<ManualCategory, string[]>();
    for (const row of rows) {
      const category = classifyManual(row.name, row.fileName);
      byCategory.set(category, [...(byCategory.get(category) ?? []), row.id]);
    }
    for (const [category, ids] of byCategory) {
      await db
        .update(productManuals)
        .set({ category })
        .where(and(inArray(productManuals.id, ids), sql`${productManuals.category} is null`));
    }
    return rows.length;
  }

  async updateProductManualFileUrl(id: string, fileUrl: string): Promise<void> {
    await db.update(productManuals).set({ fileUrl }).where(eq(productManuals.id, id));
  }

  async deleteProductManual(id: string): Promise<void> {
    await db.delete(productManuals).where(eq(productManuals.id, id));
  }

  // Item Manuals
  async getItemManuals(itemId: string): Promise<ItemManualWithDetails[]> {
    const rows = await db
      .select()
      .from(itemManuals)
      .innerJoin(productManuals, eq(itemManuals.manualId, productManuals.id))
      .where(eq(itemManuals.itemId, itemId));
    return rows.map(r => ({
      ...r.item_manuals,
      manual: r.product_manuals,
    }));
  }

  async linkItemManual(itemId: string, manualId: string, matchScore?: number): Promise<ItemManual> {
    const existing = await db.select().from(itemManuals)
      .where(and(eq(itemManuals.itemId, itemId), eq(itemManuals.manualId, manualId)));
    if (existing.length > 0) return existing[0];
    const [created] = await db.insert(itemManuals).values({
      itemId,
      manualId,
      matchScore: matchScore ? String(matchScore) : null,
    }).returning();
    return created;
  }

  async unlinkItemManual(id: string): Promise<void> {
    await db.delete(itemManuals).where(eq(itemManuals.id, id));
  }

  async getItemManualsByProject(projectId: string): Promise<Record<string, ItemManualWithDetails[]>> {
    const projectItems = await db.select({ id: items.id }).from(items).where(eq(items.projectId, projectId));
    if (projectItems.length === 0) return {};
    const itemIds = projectItems.map(i => i.id);
    const rows = await db
      .select()
      .from(itemManuals)
      .innerJoin(productManuals, eq(itemManuals.manualId, productManuals.id))
      .where(inArray(itemManuals.itemId, itemIds)); // ProTech OS: drizzle 0.45 sends a JS array as a list, not a Postgres array
    const result: Record<string, ItemManualWithDetails[]> = {};
    for (const r of rows) {
      const key = r.item_manuals.itemId;
      if (!result[key]) result[key] = [];
      result[key].push({
        ...r.item_manuals,
        manual: r.product_manuals,
      });
    }
    return result;
  }

  // Seeding
  async seedDropdownOptions(): Promise<void> {
    const existingOptions = await this.getDropdownOptions();
    if (existingOptions.length > 0) {
      const hasReturnedStatus = existingOptions.some(
        option => option.type === "status" && option.value.toLowerCase() === "returned",
      );
      if (!hasReturnedStatus) {
        await db.insert(dropdownOptions).values({
          type: "status",
          value: "Returned",
          sortOrder: 9,
          color: "red",
        });
      }
      return;
    }

    const seedData: InsertDropdownOption[] = [
      // Pickup Locations
      { type: "pickup_location", value: "Staples", sortOrder: 1 },
      { type: "pickup_location", value: "Locker", sortOrder: 2 },
      { type: "pickup_location", value: "Ben's House", sortOrder: 3 },
      { type: "pickup_location", value: "Client's House", sortOrder: 4 },
      { type: "pickup_location", value: "SnapAV", sortOrder: 5 },
      { type: "pickup_location", value: "Home Depot", sortOrder: 6 },
      { type: "pickup_location", value: "Lowes", sortOrder: 7 },

      // Statuses
      { type: "status", value: "Not Ordered", sortOrder: 1 },
      { type: "status", value: "Ordered/Not Shipped", sortOrder: 2 },
      { type: "status", value: "In Transit", sortOrder: 3 },
      { type: "status", value: "Delivered", sortOrder: 4 },
      { type: "status", value: "Ben's House", sortOrder: 5 },
      { type: "status", value: "Locker", sortOrder: 6 },
      { type: "status", value: "Van", sortOrder: 7 },
      { type: "status", value: "Onsite", sortOrder: 8 },
      { type: "status", value: "Returned", sortOrder: 9, color: "red" },

      // Groups
      { type: "group", value: "NETWORK", sortOrder: 1 },
      { type: "group", value: "VIDEO", sortOrder: 2 },
      { type: "group", value: "AUDIO", sortOrder: 3 },
      { type: "group", value: "SECURITY", sortOrder: 4 },
      { type: "group", value: "LIGHTING", sortOrder: 5 },
      { type: "group", value: "RETURNS", sortOrder: 6 },
      { type: "group", value: "OTHER SUNDRIES", sortOrder: 7 },

      // Item Types
      { type: "item_type", value: "Equipment", sortOrder: 1 },
      { type: "item_type", value: "Sundries", sortOrder: 2 },

      // Vendors (sample)
      { type: "vendor", value: "SnapAV", sortOrder: 1 },
      { type: "vendor", value: "Amazon", sortOrder: 2 },
      { type: "vendor", value: "Home Depot", sortOrder: 3 },
      { type: "vendor", value: "Lowes", sortOrder: 4 },
      { type: "vendor", value: "Staples", sortOrder: 5 },
      { type: "vendor", value: "B&H Photo", sortOrder: 6 },

      // Brands (sample)
      { type: "brand", value: "Ubiquiti", sortOrder: 1 },
      { type: "brand", value: "Sonos", sortOrder: 2 },
      { type: "brand", value: "Control4", sortOrder: 3 },
      { type: "brand", value: "Lutron", sortOrder: 4 },
      { type: "brand", value: "Samsung", sortOrder: 5 },
      { type: "brand", value: "LG", sortOrder: 6 },

      // Categories (sample)
      { type: "category", value: "Cables", sortOrder: 1 },
      { type: "category", value: "Mounts", sortOrder: 2 },
      { type: "category", value: "Displays", sortOrder: 3 },
      { type: "category", value: "Speakers", sortOrder: 4 },
      { type: "category", value: "Networking", sortOrder: 5 },

      // Supplier
      { type: "who_supplies", value: "ProTech", sortOrder: 1 },
      { type: "who_supplies", value: "Client", sortOrder: 2 },
    ];

    await db.transaction(async tx => {
      await tx.execute(sql`set local protech.seeding_options = 'on'`);
      await tx.insert(dropdownOptions).values(seedData);
    });
  }

  async seedDemoProject(): Promise<void> {
    const existingProjects = await db.select().from(projects);
    if (existingProjects.length > 0) return; // Already has projects

    // Create demo project
    const [demoProject] = await db.insert(projects).values({
      name: "Demo - Smith Residence",
      clientName: "John Smith",
      siteAddress: "123 Main St, Anytown, USA",
      notes: "Demo project with sample materials for testing",
      status: "Active",
    }).returning();

    // Add demo items
    const demoItems: InsertItem[] = [
      {
        projectId: demoProject.id,
        group: "NETWORK",
        itemType: "Equipment",
        itemName: "Ubiquiti Dream Machine Pro",
        system: "Network Infrastructure",
        qtyRequired: 1,
        qtyOrdered: 1,
        costPerUnit: "379.00",
        vendor: "SnapAV",
        brand: "Ubiquiti",
        inBinReady: "Yes",
        lastUpdatedStatus1: "Locker",
        installed: "No",
        testedProvisioned: "Yes",
      },
      {
        projectId: demoProject.id,
        group: "NETWORK",
        itemType: "Equipment",
        itemName: "Ubiquiti Switch Pro 24",
        system: "Network Infrastructure",
        qtyRequired: 1,
        qtyOrdered: 1,
        costPerUnit: "699.00",
        vendor: "SnapAV",
        brand: "Ubiquiti",
        inBinReady: "Yes",
        lastUpdatedStatus1: "Locker",
        installed: "No",
        testedProvisioned: "No",
      },
      {
        projectId: demoProject.id,
        group: "NETWORK",
        itemType: "Sundries",
        itemName: "Cat6 Ethernet Cable (1000ft)",
        system: "Network Infrastructure",
        qtyRequired: 2,
        qtyOrdered: 2,
        costPerUnit: "89.99",
        vendor: "Amazon",
        inBinReady: "Yes",
        lastUpdatedStatus1: "Locker",
      },
      {
        projectId: demoProject.id,
        group: "VIDEO",
        itemType: "Equipment",
        itemName: "Samsung 65\" QLED TV",
        system: "Living Room Display",
        qtyRequired: 1,
        qtyOrdered: 0,
        costPerUnit: "1299.00",
        vendor: "B&H Photo",
        brand: "Samsung",
        inBinReady: "No",
        lastUpdatedStatus1: "Not Ordered",
      },
      {
        projectId: demoProject.id,
        group: "VIDEO",
        itemType: "Equipment",
        itemName: "Apple TV 4K",
        system: "Living Room Display",
        qtyRequired: 2,
        qtyOrdered: 2,
        costPerUnit: "179.00",
        vendor: "Amazon",
        brand: "Apple",
        inBinReady: "Yes",
        lastUpdatedStatus1: "Locker",
        installed: "No",
      },
      {
        projectId: demoProject.id,
        group: "AUDIO",
        itemType: "Equipment",
        itemName: "Sonos Arc Soundbar",
        system: "Living Room Audio",
        qtyRequired: 1,
        qtyOrdered: 1,
        costPerUnit: "899.00",
        vendor: "SnapAV",
        brand: "Sonos",
        inBinReady: "- -",
        lastUpdatedStatus1: "In Transit",
      },
      {
        projectId: demoProject.id,
        group: "AUDIO",
        itemType: "Equipment",
        itemName: "Sonos Sub (Gen 3)",
        system: "Living Room Audio",
        qtyRequired: 1,
        qtyOrdered: 1,
        costPerUnit: "749.00",
        vendor: "SnapAV",
        brand: "Sonos",
        inBinReady: "- -",
        lastUpdatedStatus1: "In Transit",
      },
      {
        projectId: demoProject.id,
        group: "LIGHTING",
        itemType: "Equipment",
        itemName: "Lutron Caseta Dimmer Switch",
        system: "Lighting Control",
        qtyRequired: 8,
        qtyOrdered: 8,
        costPerUnit: "64.95",
        vendor: "Home Depot",
        brand: "Lutron",
        inBinReady: "Yes",
        lastUpdatedStatus1: "Locker",
        installed: "No",
      },
    ];

    await this.createManyItems(demoItems);
  }
}

export const storage = new DatabaseStorage();
