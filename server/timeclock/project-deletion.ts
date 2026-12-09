import type { Request, RequestHandler } from "express4";

export type ProjectDeletionResult = "deleted" | "in-use" | "not-found";

export function createDeleteProjectHandler(dependencies: {
  getCurrentUser(request: Request): Promise<{ role: string | null } | undefined | null>;
  deleteProject(id: string): Promise<ProjectDeletionResult>;
}): RequestHandler {
  return async (req, res) => {
    try {
      const user = await dependencies.getCurrentUser(req);
      if (!user) {
        res.status(401).json({ message: "Not authenticated" });
        return;
      }
      if (user.role !== "admin") {
        res.status(403).json({ message: "Admin access required" });
        return;
      }
      const result = await dependencies.deleteProject(req.params.id);
      if (result === "not-found") {
        res.status(404).json({ message: "Project not found" });
        return;
      }
      if (result === "in-use") {
        res.status(409).json({
          message: "This project has time entries or time-change requests and cannot be deleted. Archive it instead to preserve time history.",
        });
        return;
      }
      res.json({ message: "Project deleted" });
    } catch {
      res.status(500).json({ message: "Failed to delete project" });
    }
  };
}