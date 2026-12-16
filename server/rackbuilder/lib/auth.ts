// Replaces the app's Clerk sign-in (RCK-001..RCK-003, RCK-007) with ProTech OS login (decision D-07).
// Rack Builder roles map to ProTech OS module access (Ben, Q7): the app's `admin` = Rack Builder "manage",
// `team` = "edit", and "view" can look only. The app's handlers read `localUser` (id, email, role); it is
// now built from the signed-in ProTech OS user.
import type { Request, Response, NextFunction, RequestHandler } from 'express';
import { atLeast, type AccessLevel } from '@shared/modules';
import { hasScope } from '../../access/middleware';

export type Role = 'view' | 'team' | 'admin';
export type LocalUser = { id: string; email: string; role: Role };
export type AuthedRequest = Request & { localUser: LocalUser };

export function roleFor(level: AccessLevel): Role | null {
  return level === 'manage' ? 'admin' : level === 'edit' ? 'team' : level === 'view' ? 'view' : null;
}

/** `view` = look only, `edit` = the app's "team" routes that change data, `manage` = the app's "admin" routes. */
export function requireRole(required: 'view' | 'edit' | 'manage'): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    const p = req.principal;
    if (!p) return void res.status(401).json({ error: 'Unauthorized' });
    const level = p.access.rackbuilder ?? 'none';
    const role = roleFor(level);
    if (!role || !atLeast(level, required) || !hasScope(p, 'rackbuilder', required)) {
      return void res.status(403).json({ error: required === 'manage' ? 'Admin access required' : 'Rack Builder access required' });
    }
    (req as AuthedRequest).localUser = { id: p.userId, email: p.email, role };
    next();
  };
}
