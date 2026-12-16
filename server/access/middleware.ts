import type { Request, Response, NextFunction, RequestHandler } from 'express';
import { atLeast, type AccessLevel } from '@shared/modules';
import { forbidden, unauthorized } from '../lib/http';
import type { Principal } from './permissions';

declare module 'express-serve-static-core' {
  interface Request {
    principal?: Principal;
    sessionId?: string;
  }
}

export function currentPrincipal(req: Request): Principal {
  if (!req.principal) throw unauthorized();
  return req.principal;
}

export const requireUser: RequestHandler = (req, _res, next) => {
  if (!req.principal) return next(unauthorized());
  next();
};

export const requireAdmin: RequestHandler = (req, _res, next) => {
  if (!req.principal) return next(unauthorized());
  if (!req.principal.isAdmin || req.principal.via !== 'session') return next(forbidden('Admins only.'));
  next();
};

/** Checks the module level, and for bot tokens also the matching scope (`<module>:read|write`). */
export function requireModule(module: string, level: Exclude<AccessLevel, 'none'> = 'view'): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction) => {
    const p = req.principal;
    if (!p) return next(unauthorized());
    if (!atLeast(p.access[module] ?? 'none', level)) return next(forbidden());
    if (p.via === 'token' && !hasScope(p, module, level)) return next(forbidden('This token does not have that scope.'));
    next();
  };
}

export function hasScope(p: Principal, module: string, level: Exclude<AccessLevel, 'none'>): boolean {
  if (p.via !== 'token') return true;
  const scopes = p.scopes ?? [];
  const want = level === 'view' ? ['read', 'write'] : ['write'];
  return scopes.includes('*') || want.some((w) => scopes.includes(`${module}:${w}`) || scopes.includes(`*:${w}`));
}
