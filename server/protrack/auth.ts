// The app's server/auth.ts in ProTech OS (D-07): no login, sign-up, logout, sessions or seeded admin (audit
// A-TRK-01/02). ProTech OS has already signed the person in and checked their ProTrack level (index.ts);
// setupAuth puts their ProTrack user row on req.user, where the app's routes expect it.
import type { Express, RequestHandler } from "express4";
import type { Principal } from "../access/permissions";
import { protrackUserFor } from "./protech-auth";

export async function setupAuth(app: Express) {
  app.use(async (req, _res, next) => {
    try {
      const principal = (req as unknown as { principal?: Principal }).principal;
      if (principal) (req as any).user = await protrackUserFor(principal);
      next();
    } catch (e) {
      next(e);
    }
  });
}

export const isAuthenticated: RequestHandler = (req, res, next) => {
  if (!(req as any).user?.id) return res.status(401).json({ message: "Unauthorized" });
  next();
};
