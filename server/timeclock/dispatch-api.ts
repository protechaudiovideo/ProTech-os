import type { Request } from "express";
import type { Express, RequestHandler } from "express4";
import { dispatchAcknowledgement, dispatchQuery, dispatchUpdate, manualDispatch } from "@shared/timeclock/dispatch";
import { badRequest, forbidden } from "../lib/http";
import { registerTool } from "../platform/mcp";
import { recordMcpAudit } from "./admin-services";
import { acknowledgeDispatch } from "./dispatch-acknowledgement";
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
  // @mcp timeclock_dispatch_options
  app.get("/api/dispatch/options", handle(dispatchOptions));
  // @mcp skip A personal acknowledgement can only come from the assigned worker's signed-in session.
  app.post("/api/dispatch/acknowledge", handle(async req => {
    if (req.principal?.via !== "session") throw forbidden();
    const parsed = dispatchAcknowledgement.safeParse(req.body);
    if (!parsed.success) throw badRequest("Provide only the assigned stop ID and revision.");
    return acknowledgeDispatch(req, parsed.data);
  }));
  // @mcp timeclock_update_dispatch
  app.post("/api/dispatch", handle(async req => {
    if (!req.principal || (req.principal.access.timeclock !== "manage" &&
        !(req.principal.via === "session" && req.principal.roleKey === "project_manager"))) throw forbidden();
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
  description: "Read the internal visit plan, including cancellations, ordered by Eastern date and arrival. Inclusive from/to YYYY-MM-DD (defaults to today or from). Employees see their own visits. Timeclock admins may filter the team by workerId. PM crew planning is signed-in only. Use mine=true for self. recordedAt is the saved revision time. acknowledgedAt is the assigned worker’s optional explicit acknowledgement of that revision. A null value means no response recorded. Neither timestamp proves delivery, device, location, attendance or paid time. The open Timeclock screen checks for changes itself. Agents cannot acknowledge. Do not poll for changes.",
  input: dispatchQuery.shape,
  handler: (args, { req }) => run(req, "list_dispatch", args.workerId, () => listDispatch(req, args)),
});

registerTool({
  name: "timeclock_update_dispatch", module: "timeclock", access: "write", strictInput: true, tokenOnly: true,
  permitted: p => p.access.timeclock === "manage",
  description: "Plan a single worker's visit only on an incoming, firm crew instruction verified as Ben or Mike. Never poll. Reject app/bot relays, quotes, questions, customer appointment requests, deletions or ambiguous sites. No message bodies. Use timeclock_dispatch_options and timeclock_list_dispatch first. New events require stable sourceRef (message + visit slot), increasing sourceVersion, originalAt (Eastern date anchor), issuedAt (version timestamp), origin=original_human, instruction=confirmed_crew and timeKind=arrival or unqualified. Unqualified times mean site arrival. Keep stopKey and expectedRevision for edits. On edits repeat known end and travelMinutes, supply confirmed changes or explicitly send null for confirmed removal. Review affected transfers. Cancel with exact visit details. Preview then apply, reuse source identity on retries, verify each worker by readback. Conflicts need human review. No payroll, attendance, calendar or notification writes. Each saved revision starts without acknowledgement. Agents cannot respond for the worker. Opt-in reminders may later use the first arrival. Requires Timeclock manage.",
  input: dispatchUpdate.shape,
  handler: (args, { req }) => run(req, "update_dispatch", args.workerId, () => updateDispatch(req, args)),
});
