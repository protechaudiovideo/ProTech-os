import type { Express, Request, Response, NextFunction } from "express4";
import { z } from "zod";
import type { User } from "@shared/schema/timeclock";
import type { Principal } from "../access/permissions";
import { PayrollError } from "./payroll-calculation";
import { paySettings, saveProfile } from "./pay-profiles";
import { approvePayRun, payDashboard, recordReceipt } from "./pay-runs";
import { ensureWorkersForProtechUsers } from "./protech-auth";

export function registerPayRunRoutes(app: Express, getUser: (req: Request) => Promise<User | null | undefined>) {
  const handle =
    (action: (req: Request, actor: string) => Promise<unknown>) =>
    async (req: Request, res: Response, next: NextFunction) => {
      res.setHeader("Cache-Control", "private, no-store");
      try {
        const principal = (req as unknown as { principal?: Principal }).principal;
        if (
          principal?.via !== "session" ||
          principal.access.timeclock !== "manage" ||
          (await getUser(req))?.role !== "admin"
        )
          return res.status(403).json({ message: "Timeclock management access required." });
        return res.json(await action(req, principal.userId));
      } catch (error) {
        if (error instanceof z.ZodError)
          return res.status(400).json({ message: "Check the payroll fields and dates." });
        if (error instanceof PayrollError) return res.status(error.status).json({ message: error.message });
        return next(error);
      }
    };
  app.get(
    "/api/admin/pay-settings",
    handle(async () => {
      await ensureWorkersForProtechUsers();
      return paySettings();
    }),
  );
  app.put(
    "/api/admin/pay-settings/:userId",
    handle((req, actor) => saveProfile(req.params.userId, req.body, actor)),
  );
  app.get(
    "/api/admin/pay-runs",
    handle(async (req) => {
      const date = z.string().date().optional().parse(req.query.date);
      if (!date) await ensureWorkersForProtechUsers();
      return payDashboard(date);
    }),
  );
  app.post(
    "/api/admin/pay-runs/approve",
    handle((req, actor) => approvePayRun(req.body, actor)),
  );
  app.post(
    "/api/admin/pay-runs/receipt",
    handle((req, actor) => recordReceipt(req.body, actor)),
  );

  const retired = handle(async () => {
    throw new PayrollError("Review payroll in Paychecks. Saved paychecks are read-only.", 409);
  });
  app.post("/api/admin/overtime-review/approve", retired);
  app.post("/api/admin/paychecks", retired);
  app.patch("/api/admin/paychecks/:id", retired);
  app.delete("/api/admin/paychecks/:id", retired);
  app.get("/api/admin/paychecks/:id/recalculate-preview", retired);
  app.post("/api/admin/paychecks/:id/recalculate", retired);
}
