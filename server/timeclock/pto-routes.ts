import type { Express, Request } from "express4";
import type { User } from "@shared/schema/timeclock";
import { z } from "zod";
import { PayrollError } from "./payroll-calculation";
import { getPayrollDateKey } from "@shared/timeclock/payroll-period";
import { allowanceSchema, getPto, ptoYearSchema, requestPto, requestPtoSchema, reviewPto, reviewPtoSchema, setPtoAllowance } from "./pto";
import { recordLeave, recordLeaveSchema } from "./pto";

export function registerPtoRoutes(app: Express, getUser: (req: Request) => Promise<User | null | undefined>) {
  const handle = (action: (req: Request, user: User) => Promise<unknown>, admin = false) =>
    async (req: Request, res: import("express4").Response) => {
      try {
        const user = await getUser(req);
        if (!user || !user.isActive) return res.status(401).json({ message: "Not authenticated" });
        if (admin && user.role !== "admin") return res.status(403).json({ message: "Admin access required" });
        return res.json(await action(req, user));
      } catch (error) {
        if (error instanceof z.ZodError) return res.status(400).json({ message: error.issues.map(i => i.message).join("; ") });
        if (error instanceof PayrollError) return res.status(error.status).json({ message: error.message });
        console.error("PTO operation failed", error);
        return res.status(500).json({ message: "PTO operation failed. Please try again." });
      }
    };
  app.get("/api/pto", handle((req, user) => getPto(user,
    ptoYearSchema.parse(req.query.year ?? getPayrollDateKey(new Date()).slice(0, 4)))));
  app.put("/api/pto/allowances", handle(req => setPtoAllowance(allowanceSchema.parse(req.body)), true));
  app.post("/api/pto", handle((req, user) => requestPto(user, requestPtoSchema.parse(req.body)), true));
  app.post("/api/leave/requests", handle((req, user) => {
    if (user.role !== "technician" || user.employmentType !== "employee" || !user.loginEnabled) {
      throw new PayrollError("Only employee technicians can request leave", 403);
    }
    // A strict, self-scoped request: callers cannot choose an employee or approval status.
    const data = requestPtoSchema.strict().parse(req.body);
    return requestPto(user, { ...data, leaveType: data.leaveType ?? "sick" });
  }));
  app.post("/api/leave", handle((req, user) => recordLeave(recordLeaveSchema.parse(req.body), user.id), true));
  app.patch("/api/pto/:id", handle((req, user) => reviewPto(user, req.params.id, reviewPtoSchema.parse(req.body)), true));
}
