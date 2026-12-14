// What a person can open, as one model for the desktop sidebar, the phone tab bar and the phone "More" screen
// (D-45, docs/features/design-system.md UI-042, UI-044). Built from the same permissions as the routes in App.tsx:
// a module the person cannot open has no entry and no tab.
import type { ComponentType } from 'react';
import {
  Banknote, BookOpenCheck, CalendarCheck, CheckSquare, Clock, DatabaseZap, FolderKanban, KeyRound, LayoutGrid, ListChecks, Package, Palette,
  Plug, Receipt, Scale, Shield, Sunrise, Users, Workflow,
} from 'lucide-react';
import { MODULE_HOME } from '@/lib/module-home';
import { navModules } from '@/lib/module-nav';
import type { Me, ModuleWithLevel } from '@/lib/types';

export type NavIcon = ComponentType<{ className?: string }>;

export interface NavItem {
  key: string;
  label: string;
  href: string;
  /** A lucide component, or a module's icon name (shell/ModuleIcon). */
  icon: NavIcon | string;
  /** data-testid in the sidebar (kept from before the model). */
  testId: string;
  /** Path prefixes that make this item the current one; `exact` matches only the href. */
  paths: string[];
  exact?: boolean;
  /** Shows the open inbox count. */
  count?: 'inbox';
}

export interface NavGroup {
  key: string;
  /** null for the first, unlabelled group (Today, Inbox, My day). */
  label: string | null;
  items: NavItem[];
}

export const GROUP_ORDER = ['Customers', 'Sales', 'Delivery', 'Operations', 'Design tools', 'Finance'] as const;

const can = (user: Me, key: string) => (user.access[key] ?? 'none') !== 'none';

export function isNavActive(item: Pick<NavItem, 'href' | 'paths' | 'exact'>, location: string) {
  if (item.exact) return location === item.href;
  return item.paths.some((p) => location === p || location.startsWith(`${p}/`));
}

/** The sidebar's groups, in its order, for this person. */
export function buildNav(user: Me, allModules: ModuleWithLevel[]): NavGroup[] {
  const groups: NavGroup[] = [];
  // Technicians and project managers (Projects "edit" or more) get "My day"; admins can still open /my-day.
  const fieldUser = !user.isAdmin && ['edit', 'manage'].includes(user.access.projects ?? 'none');
  // The approvals inbox follows the Mission Control permission (TOD-014).
  const inboxUser = can(user, 'missioncontrol');
  const finances = user.isAdmin || can(user, 'balances');
  // Project managers read the Automations page (admins reach it under Admin).
  const managerUser = !user.isAdmin && user.access.projects === 'manage';

  const top: NavItem[] = [{ key: 'today', label: 'Today', href: '/', icon: Sunrise, testId: 'nav-home', paths: ['/'], exact: true }];
  if (inboxUser) top.push({ key: 'inbox', label: 'Inbox', href: '/inbox', icon: CheckSquare, testId: 'nav-inbox', paths: ['/inbox'], count: 'inbox' });
  // The phone "My day" view for technicians and project managers (plan 5.6, LIF-090).
  if (fieldUser) top.push({ key: 'my-day', label: 'My day', href: '/my-day', icon: CalendarCheck, testId: 'nav-my-day', paths: ['/my-day'], exact: true });
  if (managerUser) top.push({ key: 'automations', label: 'Automations', href: '/admin/automations', icon: Workflow, testId: 'nav-automations', paths: ['/admin/automations'], exact: true });
  groups.push({ key: 'top', label: null, items: top });

  // Origin and KGEAR show as one "Speaker & amp calculator" entry (plan 5.11).
  const modules = navModules(allModules);
  for (const group of GROUP_ORDER) {
    const items: NavItem[] = modules.filter((m) => m.group === group).map((m) => {
      const home = MODULE_HOME[m.key];
      return { key: m.key, label: m.name, href: home?.href ?? `/m/${m.key}`, icon: m.icon, testId: `nav-module-${m.key}`, paths: home?.paths ?? [`/m/${m.key}`] };
    });
    // Invoices (plan 5.7) sits under Finance for admins and Account Balances users only (business finances, D-39).
    if (group === 'Finance' && finances) {
      items.push(
        { key: 'invoices', label: 'Invoices', href: '/invoices', icon: Receipt, testId: 'nav-invoices', paths: ['/invoices'] },
        { key: 'payments', label: 'Payments', href: '/payments', icon: Banknote, testId: 'nav-payments', paths: ['/payments'], exact: true },
        { key: 'accounting', label: 'Accounting', href: '/accounting', icon: BookOpenCheck, testId: 'nav-accounting', paths: ['/accounting'], exact: true },
      );
    }
    if (items.length) groups.push({ key: group, label: group, items });
  }

  if (user.isAdmin) {
    const admin: Array<[string, string, NavIcon]> = [
      ['/admin/users', 'Users', Users],
      ['/admin/roles', 'Roles', Shield],
      ['/admin/tokens', 'Bot tokens', KeyRound],
      ['/admin/data-move', 'Data move', DatabaseZap],
      ['/admin/business-rules', 'Business rules', Scale],
      ['/admin/automations', 'Automations', Workflow],
      ['/admin/integrations', 'Integrations', Plug],
      ['/job-settings', 'Job settings', ListChecks],
      // The design-system showcase (D-45); everyone signed in can open it from More on a phone.
      ['/design', 'Design system', Palette],
    ];
    groups.push({
      key: 'admin',
      label: 'Admin',
      items: admin.map(([href, label, icon]) => ({
        key: `admin-${href}`, label, href, icon, testId: `nav-admin-${label.toLowerCase().replace(/ /g, '-')}`, paths: [href],
      })),
    });
  }
  return groups;
}

export type PhoneTabKey = 'today' | 'jobs' | 'packages' | 'inbox' | 'clock' | 'more';

export interface PhoneTab {
  key: PhoneTabKey;
  label: string;
  href: string;
  icon: NavIcon;
  paths: string[];
  exact?: boolean;
  /** A red count dot from the open inbox items (things that need action). */
  count?: 'inbox';
}

/**
 * The phone's bottom tabs for this person (component-BottomTabBar.md): Today, Jobs, Packages, Clock, More, each only
 * when the person can open it. Admins (Ben) get Inbox instead of Packages as the third tab when they can open the
 * inbox; Packages is then under More. A person who cannot open a module has one tab fewer.
 */
export function phoneTabs(user: Me): PhoneTab[] {
  const tabs: PhoneTab[] = [{ key: 'today', label: 'Today', href: '/', icon: Sunrise, paths: ['/'], exact: true }];
  // Jobs: the Projects module (/jobs); without it, the D-Tools job list under Customers (/projects).
  if (can(user, 'projects')) tabs.push({ key: 'jobs', label: 'Projects', href: '/jobs', icon: FolderKanban, paths: ['/jobs', '/projects', '/my-day'] });
  else if (can(user, 'crm')) tabs.push({ key: 'jobs', label: 'Projects', href: '/projects', icon: FolderKanban, paths: ['/projects'] });
  const inbox: PhoneTab = { key: 'inbox', label: 'Inbox', href: '/inbox', icon: CheckSquare, paths: ['/inbox'], count: 'inbox' };
  const packages: PhoneTab = { key: 'packages', label: 'Packages', href: '/protrack', icon: Package, paths: ['/protrack'] };
  if (user.isAdmin && can(user, 'missioncontrol')) tabs.push(inbox);
  else if (can(user, 'protrack')) tabs.push(packages);
  else if (can(user, 'missioncontrol')) tabs.push(inbox);
  if (can(user, 'timeclock')) tabs.push({ key: 'clock', label: 'Clock', href: '/timeclock', icon: Clock, paths: ['/timeclock'] });
  tabs.push({ key: 'more', label: 'More', href: '/more', icon: LayoutGrid, paths: ['/more', '/design'] });
  return tabs;
}

/** Extra rows at the end of More: the design-system showcase (everyone signed in). */
export const DESIGN_SYSTEM_ITEM: NavItem = { key: 'design', label: 'Design system', href: '/design', icon: Palette, testId: 'more-design', paths: ['/design'], exact: true };

/**
 * OS pages (D-50): the phone bar keeps the OS tabs here, and a page's own section tabs (Inbox's Waiting | Answered)
 * stay in the page. Everywhere else, an app's section tabs take over the bar.
 */
export const OS_PATHS = ['/', '/inbox', '/more', '/my-day', '/notifications', '/account', '/design'];

export function isOsPage(location: string) {
  return OS_PATHS.some((p) => (p === '/' ? location === '/' || location === '' : location === p || location.startsWith(`${p}/`)));
}

/** The app (sidebar entry) whose pages these are, for the phone header's title; Admin pages are one "Admin". */
export function currentModule(groups: NavGroup[], location: string): { label: string; icon: NavItem['icon'] } | null {
  for (const g of groups) {
    if (g.key === 'top') continue;
    const hit = g.items.find((item) => isNavActive(item, location));
    if (hit) return g.key === 'admin' ? { label: 'Admin', icon: Shield } : { label: hit.label, icon: hit.icon };
  }
  if (location.startsWith('/admin/') || location === '/job-settings') return { label: 'Admin', icon: Shield };
  return null;
}
