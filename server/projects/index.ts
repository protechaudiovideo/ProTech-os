// Projects module (the Replit "ProTech Projects" materials checklist, plan §3). Its Express routes run
// unchanged inside a sub-app: ProTech OS signs people in and checks the Projects level, then the request
// goes on with the path the app expects (/api/... and /os-manuals/...).
//  - view → read only; edit → the app's "manager"; manage → the app's "admin" (see replit_integrations/auth.ts)
//  - the app's own user admin is replaced by ProTech OS Admin → Users
//  - background work runs as ProTech OS jobs: the D-Tools import (./jobs.ts) and stock deductions to the
//    Inventory module (server/inventory/projects-link.ts; never the live Replit apps)
import { type NextFunction, type Request, type Response, Router } from "express";
// The app was written for Express 4 (route syntax, query parsing), so its routes run on Express 4.
import express from "express4";
import { atLeast } from "@shared/modules";
import { forbidden, unauthorized } from "../lib/http";
import { hasScope } from "../access/middleware";
import { appBodyParsers } from "./body-parsers";
import { registerRoutes } from "./routes";
import { registerInventoryDeductionRoutes } from "./inventory-deduction-routes";
import { registerPackageSyncRoutes } from "./package-sync-routes";
import { registerManualDownloadRoute } from "./mcp-files";
import { registerProjectsTools } from "./mcp-tools";
import { isAuthenticated } from "./replit_integrations/auth";
// D-51: the hourly D-Tools import job ("projects-dtools-import") was removed; ProTech OS no longer reads from D-Tools.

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
    app.use(...appBodyParsers);
    // Users are ProTech OS users: the app's user list, role and status changes are not used.
    app.use("/api/admin/users", (_req, res) => res.status(404).json({ message: "Users are managed in ProTech OS (Admin → Users)." }));
    // The app's client asks who is signed in; ProTech OS answers (replit_integrations/auth.ts maps the role).
    app.get("/api/auth/user", isAuthenticated, (req, res) => res.json((req as any).user));
    await registerRoutes(null as never, app);
    registerInventoryDeductionRoutes(app);
    registerPackageSyncRoutes(app);
    // The manual download route was registered by the app's own MCP server (dropped here); the app's pages and
    // the projects_download_manual tool both use it.
    registerManualDownloadRoute(app);
    app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      const status = err.status || err.statusCode || 500;
      if (status >= 500) console.error("[projects]", err?.message ?? err);
      res.status(status).json({ message: status >= 500 ? "Internal Server Error" : err.message || "Request failed" });
    });
    return app;
  })().catch((e) => {
    ready = undefined;
    throw e;
  });
  return ready;
}

// GrokBot / Gavin tools on the one ProTech OS MCP endpoint, as projects_<tool>.
registerProjectsTools(() => subApp());

/** Test hook: rebuild the sub-app (and rerun its start-up seeding) after the database is reset. */
export function resetProjectsApp() {
  ready = undefined;
}

export function projectsRoutes(): Router {
  const r = Router();
  r.use(async (req: Request, res: Response, next: NextFunction) => {
    try {
      const p = req.principal;
      if (!p) return next(unauthorized());
      const level = req.method === "GET" || req.method === "HEAD" ? "view" : "edit";
      if (!atLeast(p.access.projects ?? "none", level)) return next(forbidden());
      if (p.via === "token" && !hasScope(p, "projects", level)) return next(forbidden("This token does not have that scope."));
      // /api/projects/x → /api/x; /api/projects/_root/os-manuals/x → /os-manuals/x (manual files).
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
