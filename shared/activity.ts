import { MODULES } from './modules';

export const ACTIVITY_APPS = [
  ...MODULES.map(({ key, name }) => ({ key, name, permission: key })),
  { key: 'conduit', name: 'Conduit Calculator', permission: 'projects' },
  { key: 'invoices', name: 'Invoices', permission: 'balances' },
  { key: 'payments', name: 'Payments', permission: 'balances' },
  { key: 'accounting', name: 'Accounting', permission: 'balances' },
  { key: 'core', name: 'ProTech OS', permission: 'core' },
];
export const activityName = (key: string) => ACTIVITY_APPS.find(a => a.key === key)?.name ?? 'All activity';
export const activityAction = { create: 'Created', update: 'Updated', delete: 'Deleted' } as const;
export interface AppChange {
  id: string;
  at: string;
  module: string;
  action: keyof typeof activityAction;
  entity: string;
  entityId: string;
  label: string;
  actor: string;
  actorKind: 'user' | 'bot' | 'device' | 'system';
  changes: { field: string; before?: string | null; after?: string | null }[];
}
export interface ActivityPageData {
  items: AppChange[];
  next: string | null;
  visibility: 'all' | 'app' | 'own';
}
