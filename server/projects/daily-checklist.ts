import type { Express } from "express4";
import { and, asc, desc, eq, inArray, like } from "drizzle-orm";
import { dailyChecklistSchema, type Tech } from "@shared/projects/daily-checklist";
import { dailyChecklists as lists, projects, projectDocuments as docs } from "@shared/schema/projects";
import { users, roles } from "@shared/schema/core";
import { db } from "./db";
import { holdMessage, workRelease } from "./accepted-plan";
import { isAuthenticated, projectsUser, requireRole } from "./replit_integrations/auth";

function comments(crew: Tech[]) {
  return crew.flatMap(t => t.tasks.flatMap(task => [task, ...task.steps].flatMap(row => row.comments)));
}

async function exists(id: string) {
  return (await db.select({ id: projects.id }).from(projects).where(eq(projects.id, id))).length > 0;
}

const conflict = { message: "Another technician changed this day. Reload before saving." };

export function registerDailyChecklists(app: Express) {
  const path = "/api/projects/:id/daily-checklist";
  // @mcp projects_list_daily_checklists
  app.get(path, isAuthenticated, async (req, res, next) => {
    try {
      const id = req.params.id;
      if (!await exists(id)) return res.status(404).json({ message: "Project not found" });
      const [days, names, release] = await Promise.all([
        db.select().from(lists).where(eq(lists.projectId, id)).orderBy(desc(lists.date)),
        db.selectDistinct({ name: users.name }).from(users).innerJoin(roles, eq(users.roleId, roles.id))
          .where(and(eq(users.isActive, true), inArray(roles.key, ["technician", "project_manager", "admin"])))
          .orderBy(asc(users.name)),
        workRelease(db, id),
      ]);
      res.json({ days, ...(release ? { workRelease: release } : {}), technicians: names.map(row => row.name) });
    } catch (error) { next(error); }
  });

  // @mcp projects_set_daily_task
  app.put(path, isAuthenticated, requireRole(["Admin", "Manager"]), async (req, res, next) => {
    try {
      const projectId = req.params.id;
      const parsed = dailyChecklistSchema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ message: parsed.error.issues[0].message });
      if (!await exists(projectId)) return res.status(404).json({ message: "Project not found" });
      const { date, revision, crew, critical, intent } = parsed.data;
      const match = and(eq(lists.projectId, projectId), eq(lists.date, date), eq(lists.revision, revision));
      const [prior] = revision ? await db.select().from(lists).where(match) : [];
      if (revision && !prior) return res.status(409).json(conflict);

      // Allow advance planning, assignments and comments, but never mark
      // new work complete while the proposal deposit is outstanding.
      const rows = (list: Tech[]) => list.flatMap(t => t.tasks.flatMap(a => [a, ...a.steps]));
      const done = new Set(rows(prior?.crew ?? []).filter(r => r.done).map(r => r.id));
      if (rows(crew).some(r => r.done && !done.has(r.id)) && await workRelease(db, projectId) === "pending_deposit")
        return res.status(423).json({ message: holdMessage });

      // Never accept client-provided author names or timestamps. Existing notes
      // can move with their rows but cannot be rewritten under another person's name.
      const user = projectsUser(req)!;
      const author = [user.firstName, user.lastName].filter(Boolean).join(" ") || "Technician";
      const updatedAt = new Date();
      const previous = new Map(comments(prior?.crew ?? []).map(c => [c.id, c]));
      const photos = new Set<string>();
      for (const c of comments(crew)) {
        const old = previous.get(c.id);
        if (old) {
          if (old.text !== c.text || old.link !== c.link || old.documentId !== c.documentId)
            return res.status(400).json({ message: "Post a new comment instead of changing an existing one." });
          Object.assign(c, old);
        } else {
          c.author = author;
          c.at = updatedAt.toISOString();
          if (c.documentId) photos.add(c.documentId);
        }
      }
      if (photos.size) {
        const found = await db.select({ id: docs.id }).from(docs).where(and(
          eq(docs.projectId, projectId), like(docs.mimeType, "image/%"), inArray(docs.id, [...photos]),
        ));
        if (found.length !== photos.size) return res.status(400).json({ message: "Attach photos from this project." });
      }
      const values = { crew, critical, intent, updatedAt, revision: revision + 1 };
      const [saved] = revision
        ? await db.update(lists).set(values).where(match).returning()
        : await db.insert(lists).values({ ...values, projectId, date }).onConflictDoNothing().returning();
      if (!saved) return res.status(409).json(conflict);
      res.json(saved);
    } catch (error) { next(error); }
  });
}
