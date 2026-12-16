import type { Express } from "express4";
import { desc } from "drizzle-orm";
import { db } from "./db";
import { inventoryDeductionOutbox } from "@shared/schema/projects";
import { isAuthenticated } from "./replit_integrations/auth";

// Internal operational read endpoint, intentionally not surfaced in the UI.
export function registerInventoryDeductionRoutes(app: Express, database = db) {
  app.get("/api/internal/inventory-deduction-outbox", isAuthenticated, async (req, res) => {
    try {
      const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
      const offset = Math.max(0, Number(req.query.offset) || 0);
      if (!Number.isInteger(limit) || !Number.isInteger(offset)) {
        return void res.status(400).json({ message: "Invalid pagination" });
      }
      const rows = await database.select().from(inventoryDeductionOutbox)
        .orderBy(desc(inventoryDeductionOutbox.createdAt), inventoryDeductionOutbox.id)
        .limit(limit).offset(offset);
      res.json({
        data: rows.map(({ pendingDeparture: _internal, ...row }) => row),
        limit, offset, hasMore: rows.length === limit,
      });
    } catch {
      res.status(500).json({ message: "Could not read inventory deduction outbox" });
    }
  });
}
