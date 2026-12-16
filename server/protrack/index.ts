// ProTrack module (the Replit "ProTrack" package tracker, plan §3 step 9). Like Projects, Inventory and Timeclock,
// its Express 4 routes run almost unchanged in a sub-app: ProTech OS signs people in and checks the ProTrack level
// first, then the request goes on with the path the app expects (/api/...).
//  - view → reads only; edit → the app's normal user (receive, photograph, process, label, delete, sync);
//    manage → the app's admin (Gmail, scan schedule, notification/photo settings, audit log)
//  - the app's login, sign-up, user admin and own /mcp are ProTech OS's (D-07, plan §5); its tools are
//    protrack_* on the one MCP endpoint (tools.ts)
//  - Slack → ProTech OS notifications (D-16, notify.ts); the scan timer → a ProTech OS job (jobs.ts)
//  - photos are private files behind login (objects.ts, Q12)
//  - the Projects module reads packages over a private 127.0.0.1 server with a per-process key (projects-link.ts)
import http from "node:http";
import { type NextFunction, type Request, type Response, Router } from "express";
// The app was written for Express 4 (route syntax, query parsing), so its routes run on Express 4.
import express from "express4";
import { atLeast } from "@shared/modules";
import { forbidden, unauthorized } from "../lib/http";
import { hasScope } from "../access/middleware";
import { registerRoutes } from "./routes";
import { backfillVendorLabels } from "./vendor-labels";
import { internalProjectsKey, isInternalProjectsKey } from "./projects-key";
import "./jobs";
import "./tools";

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
    app.use(express.json({ limit: "1mb" }));
    app.use(express.urlencoded({ extended: false }));
    await registerRoutes(http.createServer(), app);
    // TRK-090: the vendor-label backfill the app ran on every start.
    await backfillVendorLabels().catch(() => console.error("[protrack] vendor label backfill failed"));
    // ProTech OS: log errors and answer; never re-throw after responding.
    app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      const status = err.status || err.statusCode || 500;
      if (status >= 500) console.error("[protrack]", err?.message ?? err);
      if (!res.headersSent) res.status(status).json({ message: status >= 500 ? "Internal Server Error" : err.message || "Request failed" });
    });
    return app;
  })().catch((e) => {
    ready = undefined;
    throw e;
  });
  return ready;
}

/** Test hook: rebuild the sub-app (and rerun its start-up backfill) after the database is reset. */
export function resetProtrackApp() {
  ready = undefined;
}

export function protrackRoutes(): Router {
  const r = Router();
  r.use(async (req: Request, res: Response, next: NextFunction) => {
    try {
      const p = req.principal;
      if (!p) return next(unauthorized());
      const level = req.method === "GET" || req.method === "HEAD" ? "view" : "edit";
      if (!atLeast(p.access.protrack ?? "none", level)) return next(forbidden());
      if (p.via === "token" && !hasScope(p, "protrack", level)) return next(forbidden("This token does not have that scope."));
      // The Projects lookup is only for the private server below.
      if (req.path.startsWith("/external/")) return next(forbidden());
      // /api/protrack/objects/... → /objects/... (photos); /api/protrack/x → /api/x
      req.url = req.url.startsWith("/objects/") ? req.url : `/api${req.url}`;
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
// The Projects module's way in (TRK-108): a private server on 127.0.0.1 that answers only
// GET /api/external/packages, and only with this process's key. Nothing leaves the server.
// ---------------------------------------------------------------------------------------------------------
let internal: Promise<string> | undefined;

export function internalBase(): Promise<string> {
  internal ??= new Promise<string>((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      const path = (req.url ?? "").split("?")[0];
      if (req.method !== "GET" || path !== "/api/external/packages" || !isInternalProjectsKey(req.headers["x-api-key"])) {
        res.statusCode = 401;
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ message: "Invalid or missing API key" }));
        return;
      }
      try {
        (await subApp())(req as never, res as never);
      } catch {
        res.statusCode = 500;
        res.end(JSON.stringify({ message: "Internal server error" }));
      }
    });
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.unref();
      resolve(`http://127.0.0.1:${(server.address() as { port: number }).port}`);
    });
  });
  return internal;
}

/** ProTrack's private address and the Projects module's key, for server/projects/package-sync.ts. */
export async function projectsTracker() {
  return { baseUrl: await internalBase(), apiKey: internalProjectsKey() };
}
