import type { Request } from "express";
import type { Express, RequestHandler } from "express4";
import { dispatchQuery, dispatchUpdate, manualDispatch } from "@shared/timeclock/dispatch";
import { badRequest, forbidden } from "../lib/http";
import { registerTool } from "../platform/mcp";
import { recordMcpAudit } from "./admin-services";
import { dispatchOptions, listDispatch, updateDispatch } from "./dispatch";

export function registerDispatchRoutes(app: Express) {
  const handle = (action: (req: Request) => Promise<unknown>): RequestHandler => async (req, res, next) => {
    try {
      res.set("Cache-Control", "private, no-store").json(await action(req as unknown as Request));
    } catch (error) { next(error); }
  };

  // @mcp timeclock_list_dispatch
  app.get("/api/dispatch", handle(async req => {
    const query = { ...req.query } as Record<string, unknown>;
    if (query.mine === "true" || query.mine === "false") query.mine = query.mine === "true";
    const parsed = dispatchQuery.safeParse(query);
    if (!parsed.success) throw badRequest("Invalid dispatch query.");
    return listDispatch(req, parsed.data);
  }));
  // @mcp timeclock_update_dispatch
  app.post("/api/dispatch", handle(async req => {
    if (req.principal?.access.timeclock !== "manage") throw forbidden();
    const schema = req.principal.via === "token" ? dispatchUpdate : manualDispatch;
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) throw badRequest("Invalid dispatch update. Check the source and required visit details.");
    return updateDispatch(req, parsed.data);
  }));
}

// Audit tool access without copying event IDs, worker names, or plan contents.
async function run<T>(req: Request, toolName: string, workerId: string | undefined, operation: () => Promise<T>) {
  const p = req.principal!;
  const serviceAccountId = p.via === "token" ? "token:" + (p.tokenId ?? p.userId) : "user:" + p.userId;
  const entry = { serviceAccountId, toolName, action: toolName, input: { workerId } };
  let value: T;
  try {
    value = await operation();
  } catch (error) {
    await recordMcpAudit({ ...entry, outcome: "error" });
    throw error;
  }
  await recordMcpAudit({ ...entry, outcome: "success" });
  return value;
}

registerTool({
  name: "timeclock_dispatch_options", module: "timeclock", access: "read", strictInput: true,
  permitted: p => p.access.timeclock === "manage",
  description: "Find active workers and selectable Timeclock projects by name and ID for scheduling. No rates, addresses, phone numbers or pay records. Resolve ambiguous matches with Ben or Mike before scheduling. Requires Timeclock manage.",
  input: {},
  handler: (_, { req }) => run(req, "dispatch_options", undefined, () => dispatchOptions(req)),
});

registerTool({
  name: "timeclock_list_dispatch", module: "timeclock", access: "read", strictInput: true,
  description: "Read the internal visit plan, including cancellations, ordered by Eastern date and arrival. Inclusive from/to YYYY-MM-DD (defaults to today or from). Employees see their own visits. Timeclock admins may filter the team by workerId. Use mine=true for self. These are planned arrivals, never worked time.",
  input: dispatchQuery.shape,
  handler: (args, { req }) => run(req, "list_dispatch", args.workerId, () => listDispatch(req, args)),
});

registerTool({
  name: "timeclock_update_dispatch", module: "timeclock", access: "write", strictInput: true, tokenOnly: true,
  permitted: p => p.access.timeclock === "manage",
  description: "Update one worker's internal plan immediately only after verifying a definite instruction from Ben or Mike. Read timeclock_list_dispatch first. Resolve active worker and selectable project via timeclock_dispatch_options. For a move, schedule with the same stopKey and current revision. Cancel with the exact current project, date and arrival. Give additional stops different keys. Reuse sourceRef for retries. If ambiguous or conflicting, stop for review. Preview first, then submit preview=false. Never include message content. No punches, payroll, immediate notifications or external calendar writes. A scheduled first arrival can inform a later clock-in reminder for opted-in employees. Requires Timeclock manage.",
  input: dispatchUpdate.shape,
  handler: (args, { req }) => run(req, "update_dispatch", args.workerId, () => updateDispatch(req, args)),
});
