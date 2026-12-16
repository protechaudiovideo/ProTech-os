// The modules of ProTech OS. Each old app becomes one module (plan §4); `crm` is the new CRM core.
// `phase` is the build phase that brings the module in (plan §6). Keys are stable: they are stored
// in role permissions, so never rename one.

export const ACCESS_LEVELS = ['none', 'view', 'edit', 'manage'] as const;
export type AccessLevel = (typeof ACCESS_LEVELS)[number];

export function levelRank(level: AccessLevel): number {
  return ACCESS_LEVELS.indexOf(level);
}

export function atLeast(have: AccessLevel, need: AccessLevel): boolean {
  return levelRank(have) >= levelRank(need);
}

export function isAccessLevel(value: unknown): value is AccessLevel {
  return typeof value === 'string' && (ACCESS_LEVELS as readonly string[]).includes(value);
}

export interface ModuleDef {
  key: string;
  name: string;
  description: string;
  /** lucide-react icon name used by the shell */
  icon: string;
  phase: number;
  /** Replit app or repo this module comes from; null for new modules */
  source: string | null;
  group: 'Customers' | 'Sales' | 'Delivery' | 'Operations' | 'Design tools' | 'Finance';
}

export const MODULES: readonly ModuleDef[] = [
  { key: 'crm', name: 'Clients', description: 'Clients, properties, contacts, pipeline and timeline', icon: 'Users', phase: 2, source: null, group: 'Customers' },
  { key: 'proposals', name: 'Proposals', description: 'Proposals, catalog, approvals and payments', icon: 'FileText', phase: 3, source: 'fieldline', group: 'Sales' },
  { key: 'sign', name: 'Sign', description: 'E-signatures by link', icon: 'PenLine', phase: 3, source: 'protech-sign', group: 'Sales' },
  { key: 'intake', name: 'Intake', description: 'Client and site intake form', icon: 'ClipboardList', phase: 3, source: 'protech-intake-form', group: 'Sales' },
  { key: 'projects', name: 'Projects', description: 'Project materials checklist', icon: 'FolderKanban', phase: 3, source: 'protech-projects', group: 'Delivery' },
  // CompanyCam-lite (docs/features/photos.md): job and customer photos, markup, captions and tags.
  { key: 'photos', name: 'Photos', description: 'Job photos: take, mark up, caption and tag', icon: 'Camera', phase: 10, source: null, group: 'Delivery' },
  { key: 'inventory', name: 'Inventory', description: 'ProTech stock, locations and audit log', icon: 'Boxes', phase: 3, source: 'protech-inventory', group: 'Delivery' },
  // Plan 5.4 (D-37): ProTech OS prepares orders, GrokBot places them. Technicians have none (D-39).
  { key: 'purchasing', name: 'Purchasing', description: 'What to order, prepared orders, GrokBot placing them, tracking and returns', icon: 'ShoppingCart', phase: 8, source: null, group: 'Delivery' },
  { key: 'protrack', name: 'Package Track', description: 'Incoming packages from vendor and carrier emails', icon: 'Package', phase: 4, source: 'protech-protrack', group: 'Operations' },
  { key: 'autosms', name: 'Auto SMS', description: 'Appointment confirmation texts', icon: 'MessageSquare', phase: 4, source: 'protech-auto-sms', group: 'Operations' },
  { key: 'timeclock', name: 'Timeclock', description: 'Clock in and out, timesheets and payroll', icon: 'Clock', phase: 4, source: 'protech-timeclock', group: 'Operations' },
  { key: 'service', name: 'Service Tickets', description: 'Service tickets, client sites and equipment, service plans', icon: 'LifeBuoy', phase: 9, source: null, group: 'Operations' },
  { key: 'missioncontrol', name: 'Inbox', description: 'Approvals, bot questions and shared displays', icon: 'Inbox', phase: 4, source: 'protech-mission-control', group: 'Operations' },
  { key: 'rackbuilder', name: 'Rack Builder', description: 'Rack elevations', icon: 'Server', phase: 4, source: 'protech-rack-builder', group: 'Design tools' },
  { key: 'origin', name: 'Origin Calculator', description: 'Origin speakers and ProA amplifier matching', icon: 'Speaker', phase: 4, source: 'protech-origin-calculator', group: 'Design tools' },
  { key: 'kgear', name: 'KGEAR Calculator', description: 'KGEAR speaker and amplifier matching', icon: 'AudioLines', phase: 4, source: 'protech-kgear-calculator', group: 'Design tools' },
  // Layout (D-49, plan 4a; docs/features/layout.md): floor-plan design plans tied to a job. Project managers edit,
  // technicians open plans read-only, virtual assistants have none.
  { key: 'layout', name: 'Floor Plan Design', description: 'Floor-plan design plans: device icons, rooms, cable runs and PDF export', icon: 'DraftingCompass', phase: 4, source: 'protech-layout', group: 'Design tools' },
  // Files (Ben, Dec 13: "a file system, kind of like Google Drive, just simple"): company folders plus a folder for
  // every customer and job. Technicians view and add files to customer and job folders (docs/features/files.md).
  { key: 'drive', name: 'Files', description: 'Company folders and a folder for every customer and job', icon: 'FolderOpen', phase: 10, source: null, group: 'Operations' },
  // Parking tickets (Ben, Dec 13; docs/features/parking-tickets.md): technicians photograph a ticket, Claude reads it,
  // Ben approves, Penny (GrokBot) pays on the PPA site. Edit = capture and see your own; manage = every ticket.
  { key: 'parkingtickets', name: 'Parking Tickets', description: 'Photograph a parking ticket; Ben approves and Penny pays it', icon: 'Ticket', phase: 10, source: null, group: 'Operations' },
  // Onboarding (Launchpad, D-49; docs/features/onboarding.md): technician training paths, lessons, quizzes, the practice
  // day, practical sign-offs and readiness. View = your own training, edit = mentor sign-offs, manage = everyone.
  { key: 'onboarding', name: 'Onboarding', description: 'Training paths, lessons, practical sign-offs and readiness', icon: 'GraduationCap', phase: 10, source: 'onboarding', group: 'Operations' },
  { key: 'balances', name: 'Account Balances', description: 'Distributor and bank balances', icon: 'Landmark', phase: 5, source: 'protech-account-balances', group: 'Finance' },
] as const;

export type ModuleKey = (typeof MODULES)[number]['key'];

export const MODULE_KEYS: readonly string[] = MODULES.map((m) => m.key);

export function isModuleKey(value: unknown): value is ModuleKey {
  return typeof value === 'string' && MODULE_KEYS.includes(value);
}

export function getModule(key: string): ModuleDef | undefined {
  return MODULES.find((m) => m.key === key);
}

/** Built-in roles seeded on first run (plan §2). Admins can edit them and add more. */
export const DEFAULT_ROLES: ReadonlyArray<{
  key: string;
  name: string;
  isAdmin: boolean;
  permissions: Partial<Record<ModuleKey, AccessLevel>>;
}> = [
  { key: 'admin', name: 'Admin', isAdmin: true, permissions: {} },
  {
    key: 'project_manager',
    name: 'Project Manager',
    isAdmin: false,
    permissions: {
      crm: 'edit', proposals: 'edit', sign: 'edit', intake: 'edit', projects: 'manage', inventory: 'edit',
      protrack: 'edit', autosms: 'edit', timeclock: 'edit', missioncontrol: 'none', rackbuilder: 'edit',
      origin: 'edit', kgear: 'edit', balances: 'none', purchasing: 'edit', service: 'manage', photos: 'manage', drive: 'edit', parkingtickets: 'edit', layout: 'edit', onboarding: 'manage',
    },
  },
  {
    key: 'technician',
    name: 'Technician',
    isAdmin: false,
    permissions: {
      crm: 'view', proposals: 'none', sign: 'none', intake: 'edit', projects: 'edit', inventory: 'edit',
      protrack: 'edit', autosms: 'none', timeclock: 'edit', missioncontrol: 'none', rackbuilder: 'view',
      origin: 'view', kgear: 'edit', balances: 'none', purchasing: 'none', service: 'edit', photos: 'edit', drive: 'view', parkingtickets: 'edit', layout: 'view', onboarding: 'view',
    },
  },
  {
    key: 'virtual_assistant',
    name: 'Virtual Assistant',
    isAdmin: false,
    permissions: {
      crm: 'edit', proposals: 'view', sign: 'edit', intake: 'edit', projects: 'view', inventory: 'view',
      protrack: 'view', autosms: 'edit', timeclock: 'edit', missioncontrol: 'none', rackbuilder: 'none',
      origin: 'none', kgear: 'none', balances: 'none', purchasing: 'none', service: 'edit', photos: 'view', drive: 'edit', parkingtickets: 'none', layout: 'none', onboarding: 'none',
    },
  },
];
