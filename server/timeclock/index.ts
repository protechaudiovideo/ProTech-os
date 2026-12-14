// Timeclock module (the Replit "Timeclock Pro" / TimeTrack Pro app, plan §3). Like Projects and Inventory, its
// Express 4 routes run almost unchanged in a sub-app: ProTech OS signs people in and checks the Timeclock
// level first, then the request goes on with the path the app expects (/api/...).
//  - view → reads only; edit → the person's own time (technician, or the worker's Timeclock role);
//    manage → the app's admin (protech-auth.ts explains the mapping, Q12)
//  - the app's login, sign-up and own /mcp are ProTech OS's (D-07, plan §5); its tools are timeclock_* (tools.ts)
//  - Slack posts are ProTech OS notifications (D-16, notifications.ts); timers are ProTech OS jobs (jobs.ts)
//  - Wise never sends money (Q4); Google Calendar is the one connected in Admin → Integrations (D-44)
import http from "node:http";
import { type NextFunction, type Request, type Response, Router } from "express";
// The app was written for Express 4 (route syntax, query parsing), so its routes run on Express 4.
import express from "express4";
import { atLeast } from "@shared/modules";
import { forbidden, unauthorized } from "../lib/http";
import { hasScope } from "../access/middleware";
import { registerRoutes } from "./routes";
import { resetSigningSecretCache } from "./signing";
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
    app.use(express.json({ verify: (req, _res, buf) => { (req as any).rawBody = buf; } }));
    app.use(express.urlencoded({ extended: false }));
    // TCK-193: every response allows the location prompt for this site only.
    app.use((_req, res, next) => {
      res.setHeader("Permissions-Policy", "geolocation=(self)");
      next();
    });
    await registerRoutes(http.createServer(), app);
    // ProTech OS: log errors and answer; never re-throw after responding (audit A-TCK-30).
    app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      const status = err.status || err.statusCode || 500;
      if (status >= 500) console.error("[timeclock]", err?.message ?? err);
      if (!res.headersSent) res.status(status).json({ message: status >= 500 ? "Internal Server Error" : err.message || "Request failed" });
    });
    return app;
  })().catch((e) => {
    ready = undefined;
    throw e;
  });
  return ready;
}

/** Test hook: rebuild the sub-app after the database is reset. */
export function resetTimeclockApp() {
  ready = undefined;
  resetSigningSecretCache();
}

export function timeclockRoutes(): Router {
  const r = Router();
  r.use(async (req: Request, res: Response, next: NextFunction) => {
    try {
      const p = req.principal;
      if (!p) return next(unauthorized());
      const level = req.method === "GET" || req.method === "HEAD" ? "view" : "edit";
      if (!atLeast(p.access.timeclock ?? "none", level)) return next(forbidden());
      if (p.via === "token" && !hasScope(p, "timeclock", level)) return next(forbidden("This token does not have that scope."));
      // /api/timeclock/x → /api/x
      req.url = `/api${req.url}`;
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
