// The Today page's card registry (TOD-001..TOD-003). Every card comes from a provider; modules add theirs at load:
//
//   import { registerTodayProvider } from '../today/registry';
//   registerTodayProvider({
//     id: 'purchasing-due',            // stable; also the card's test id (card-today-purchasing-due)
//     roles: ['admin', 'project_manager'],
//     module: 'purchasing', level: 'view',   // optional: skip people without this access (checked on the server)
//     order: 25,                       // lower first; inbox is 10
//     async load({ db, principal, today, week }) {
//       const rows = await dueOrders(db, week);
//       return { title: 'Orders due this week', count: rows.length, items: rows.map(...), href: '/purchasing', empty: 'Nothing to order this week.' };
//     },
//   });
//
// A provider returns a card, or null to hide it. A provider that throws shows a "could not load" card instead of
// breaking the page. Providers must return field-safe data for field roles (no costs, prices or pay).
import { atLeast, type AccessLevel } from '@shared/modules';
import { easternDate, weekOf, type TodayCard, type TodayRole, type TodayView } from '@shared/today';
import type { Db } from '../db';
import type { Principal } from '../access/permissions';

export interface TodayContext {
  db: Db;
  principal: Principal;
  role: TodayRole;
  /** yyyy-mm-dd, America/New_York */
  today: string;
  /** Monday..Sunday of this week (yyyy-mm-dd). */
  week: { start: string; end: string };
}

export interface TodayProvider {
  id: string;
  roles: readonly TodayRole[];
  module?: string;
  level?: Exclude<AccessLevel, 'none'>;
  order?: number;
  load: (ctx: TodayContext) => Promise<Omit<TodayCard, 'id'> | null>;
}

const providers = new Map<string, TodayProvider>();

export function registerTodayProvider(p: TodayProvider) {
  if (!/^[a-z0-9-]+$/.test(p.id)) throw new Error(`Today provider id ${p.id} must be lowercase letters, digits and dashes`);
  providers.set(p.id, p);
}

export function todayProviders(): TodayProvider[] {
  return [...providers.values()].sort((a, b) => (a.order ?? 50) - (b.order ?? 50));
}

export function todayRole(p: Principal): TodayRole {
  if (p.isAdmin) return 'admin';
  if (p.roleKey === 'project_manager') return 'project_manager';
  if (p.roleKey === 'technician') return 'technician';
  return 'office';
}

function greeting(name: string, at: Date) {
  const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', hourCycle: 'h23' }).format(at));
  const part = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
  return `${part}, ${name.split(/\s+/)[0] ?? name}`;
}

export async function loadToday(db: Db, principal: Principal, now = new Date()): Promise<TodayView> {
  const role = todayRole(principal);
  const today = easternDate(now);
  const ctx: TodayContext = { db, principal, role, today, week: weekOf(today) };
  const mine = todayProviders().filter((p) => p.roles.includes(role) && (!p.module || atLeast(principal.access[p.module] ?? 'none', p.level ?? 'view')));
  const cards = await Promise.all(mine.map(async (p): Promise<TodayCard | null> => {
    try {
      const card = await p.load(ctx);
      return card ? { ...card, id: p.id } : null;
    } catch (err) {
      console.error(`Today: provider ${p.id} failed`, err instanceof Error ? err.message.slice(0, 200) : err);
      return { id: p.id, title: 'This card could not load', items: [], empty: 'Try again in a minute.', error: true };
    }
  }));
  return { role, date: today, greeting: greeting(principal.name, now), cards: cards.filter((c): c is TodayCard => c !== null) };
}
