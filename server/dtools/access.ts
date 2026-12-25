import { hasScope } from '../access/middleware';
import type { Principal } from '../access/permissions';

// One transition spans the client, job, stock, service and financial workspaces.
export const canSync = (p: Principal) =>
  p.isAdmin &&
  p.via !== 'device' &&
  ['crm', 'proposals', 'projects', 'inventory', 'purchasing', 'balances', 'service', 'timeclock'].every((m) =>
    hasScope(p, m, 'manage'),
  );
