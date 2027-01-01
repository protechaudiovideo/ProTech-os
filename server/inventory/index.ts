// Inventory module (the Replit "ProTech Inventory" app, plan §3). Like Projects, its Express 4 routes run
// unchanged in a sub-app: ProTech OS signs people in and checks the Inventory level first.
//  - view → the app's viewer (reads); edit → technician; manage → admin
//  - the app's sign-in, password reset, user admin and own /mcp are ProTech OS's (D-07, plan §5)
//  - outbound messages stay off: Slack alerts become ProTech OS notifications (D-16), Gavin alerts stay queued
//    until OUTBOUND_ENABLED, and nothing calls the live Replit apps
//  - removed (cut list A1/A2/A3, Dec 14 2026): voice search, inventory by text message, the edit lock
import http from "node:http";
import { warehouseRoutes } from "../purchasing/warehouse-routes";
import { randomUUID } from "node:crypto";
import { type NextFunction, type Request, type Response, Router } from "express";
// The app was written for Express 4 (route syntax, query parsing), so its routes run on Express 4.
import express from "express4";
import { atLeast } from "@shared/modules";
import { badRequest, forbidden, unauthorized } from "../lib/http";
import { hasScope } from "../access/middleware";
import type { Principal } from "../access/permissions";
import { registerRoutes } from "./routes";
import { reservationOverview } from "./reservation-overview";
import { reservationConflictReview } from "./integrations/reservation-conflict-notice";
import { internalProjectsKey, isInternalProjectsKey } from "./projects-key";

let ready: Promise<express.Express> | undefined;

function subApp(): Promise<express.Express> {
  ready ??= (async () => {
    const app = express();
    app.disable("x-powered-by");
    // ProTech OS has already parsed JSON bodies; Express 4's body-parser skips a request marked _body.
    app.use((req, _res, next) => {
      if (req.body !== undefined) (req as unknown as { _body: boolean })._body = true;
      next();
    });
    app.use(express.json({ limit: "5mb", verify: (req, _res, buf) => { (req as any).rawBody = buf; } }));
    app.use(express.urlencoded({ extended: false }));
    await registerRoutes(null as never, app);
    app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      const status = err.status || err.statusCode || 500;
      if (status >= 500) console.error("[inventory]", err?.message ?? err);
      res.status(status).json({ message: err.message || "Internal Server Error" });
    });
    return app;
  })().catch((e) => {
    ready = undefined;
    throw e;
  });
  return ready;
}

/** Test hook: rebuild the sub-app (and rerun its start-up seeding) after the database is reset. */
export function resetInventoryApp() {
  ready = undefined;
}

export function inventoryRoutes(): Router {
  const r = Router();
  r.use(warehouseRoutes());
  r.use(async (req: Request, res: Response, next: NextFunction) => {
    try {
      const p = req.principal;
      if (!p) return next(unauthorized());
      const reading = req.method === "GET" || req.method === "HEAD";
      const level = reading ? "view" : "edit";
      if (!atLeast(p.access.inventory ?? "none", level)) return next(forbidden());
      if (p.via === "token" && !hasScope(p, "inventory", level)) return next(forbidden("This token does not have that scope."));
      // This read also runs from Projects. Keep it outside the legacy app's startup
      // routines, which initialize settings, seed locations and migrate existing rows.
      if (/^\/reservation-overview\/?$/i.test(req.path)) {
        if (!reading) return res.set("Allow", "GET, HEAD").sendStatus(405);
        const projectId = req.query.projectId;
        if (projectId !== undefined && (typeof projectId !== "string" || !projectId.trim() || projectId.length > 500 || projectId.includes("\0"))) {
          return next(badRequest("Invalid project ID."));
        }
        const canReadProjects = atLeast(p.access.projects ?? "none", "view") && hasScope(p, "projects", "view");
        if (projectId !== undefined && !canReadProjects) return next(forbidden());
        const canEditProjects = p.via === "session" && atLeast(p.access.projects ?? "none", "edit");
        const overview = await reservationOverview(canReadProjects, projectId, undefined, canEditProjects);
        if (!projectId && req.query.conflict !== undefined) {
          const conflict = await reservationConflictReview(p, req.query.conflict, new Set(overview.folders.map(f => f.id)));
          if (conflict) return res.json({ ...overview, conflict });
        }
        return res.json(overview);
      }
      // /api/inventory/x → /api/x; /api/inventory/_root/uploads/x → /uploads/x (item photos).
      req.url = req.url.startsWith("/_root/") ? req.url.slice("/_root".length) : `/api${req.url}`;
      // Express 5 gives req.query through a prototype getter, which Express 4 drops when it swaps the request's
      // prototype; an own, empty query lets Express 4 parse it itself (its extended "qs" parser, as before).
      Object.defineProperty(req, "query", { value: undefined, writable: true, configurable: true, enumerable: true });
      (await subApp())(req as never, res as never, next);
    } catch (e) {
      next(e);
    }
  });
  return r;
}

// ---------------------------------------------------------------------------------------------------------
// The app's MCP tools call its own HTTP API (mcp/bridge.ts). In ProTech OS they call the sub-app through a
// private server on 127.0.0.1, with a one-time key that stands for the bot token's ProTech OS principal.
// ---------------------------------------------------------------------------------------------------------
const callers = new Map<string, Principal>();
let internal: Promise<string> | undefined;

export function internalBase(): Promise<string> {
  internal ??= new Promise<string>((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      // The Projects module (projects-link.ts) reaches only the app's Projects integration routes, which check
      // the same key again; they never act as a person.
      if (isInternalProjectsKey(req.headers["x-api-key"]) && (req.url ?? "").startsWith("/api/integrations/projects/")) {
        (await subApp())(req as never, res as never);
        return;
      }
      const principal = callers.get(String(req.headers.authorization ?? ""));
      if (!principal) {
        res.statusCode = 401;
        res.end(JSON.stringify({ message: "Unauthorized" }));
        return;
      }
      (req as any).principal = principal;
      (await subApp())(req as never, res as never);
    });
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.unref();
      resolve(`http://127.0.0.1:${(server.address() as { port: number }).port}`);
    });
  });
  return internal;
}

/** Runs fn with a one-time bearer value that the internal server maps to this principal. */
export async function asCaller<T>(principal: Principal, fn: (bearer: string) => Promise<T>): Promise<T> {
  const bearer = `Bearer internal-${randomUUID()}`;
  callers.set(bearer, principal);
  try {
    return await fn(bearer);
  } finally {
    callers.delete(bearer);
  }
}

/** The Inventory module's private address and the Projects module's key, for server/projects/inventory-receiver.ts. */
export async function projectsReceiver() {
  return { baseUrl: await internalBase(), apiKey: internalProjectsKey() };
}
