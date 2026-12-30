// The Today page's contract (plan 5.2, TOD-001..). Cards come from providers on the server
// (registerTodayProvider in server/today/registry.ts); the page only renders what it is given.

/** Who the page is for. Admins are "admin"; built-in Project Manager and Technician roles keep their keys;
 * every other role (Virtual Assistant, custom roles) is "office". */
export type TodayRole = 'admin' | 'project_manager' | 'technician' | 'office';
export const TODAY_ROLES: readonly TodayRole[] = ['admin', 'project_manager', 'technician', 'office'];

export type TodayTone = 'default' | 'attention' | 'good';

export interface TodayCardItem {
  equipment?: import('./equipment-progress').EquipmentProgress;
  call?: import('./calls').CallDetails;
  id: string;
  title: string;
  subtitle?: string | null;
  href?: string | null;
  /** A short tag on the right ("Today", "2 left", "Exception"). */
  badge?: string | null;
  tone?: TodayTone;
}

export interface TodayCard {
  callCounts?: import('./calls').CallCounts;
  /** The provider id (stable; used for test ids). */
  id: string;
  title: string;
  /** A headline number (open decisions, packages today…); null when the card has none. */
  count?: number | null;
  /** One plain sentence under the title. */
  summary?: string | null;
  tone?: TodayTone;
  items: TodayCardItem[];
  /** The screen this card is about ("Open inbox"). */
  href?: string | null;
  linkLabel?: string | null;
  /** A shortcut button (e.g. clock in/out). */
  action?: { label: string; href: string } | null;
  /** Shown when items is empty: friendly, plain language. */
  empty: string;
  /** Wider card (two columns on desktop). */
  wide?: boolean;
  /** Set when the provider failed; the card says it could not load. */
  error?: boolean;
}

export interface TodayView {
  canReviewOperations?: true;
  role: TodayRole;
  /** yyyy-mm-dd in America/New_York */
  date: string;
  greeting: string;
  cards: TodayCard[];
}

/** yyyy-mm-dd of an instant in America/New_York (ProTech's day). */
export function easternDate(at: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
}

/** Monday and Sunday (yyyy-mm-dd) of the week holding this yyyy-mm-dd day. */
export function weekOf(day: string): { start: string; end: string } {
  const d = new Date(`${day}T12:00:00Z`);
  const offset = (d.getUTCDay() + 6) % 7; // Monday = 0
  const start = new Date(d.getTime() - offset * 864e5);
  const end = new Date(start.getTime() + 6 * 864e5);
  return { start: start.toISOString().slice(0, 10), end: end.toISOString().slice(0, 10) };
}
