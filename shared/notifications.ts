// Categories of the one notification feed (plan 5.2, TOD-030..). Each person can turn a category off in the app or
// on/off for phone push (Notifications page). `push` is the default for phone push; urgent things push by default.
export interface NotificationCategory {
  key: string;
  label: string;
  description: string;
  /** Phone push when the person has not chosen. */
  push: boolean;
  /** Module whose access the person needs to get these (null = anyone). */
  module: string | null;
}

export const NOTIFICATION_CATEGORIES: readonly NotificationCategory[] = [
  { key: 'inbox', label: 'Decisions and approvals', description: 'New items in your inbox and the reminder about waiting ones.', push: true, module: 'missioncontrol' },
  { key: 'package_exception', label: 'Package problems', description: 'A package the carrier reports as a problem (exception).', push: true, module: 'protrack' },
  { key: 'low_stock', label: 'Low stock', description: 'Stock at or below its reorder point.', push: false, module: 'inventory' },
  { key: 'balances', label: 'Vendor balance problems', description: 'A distributor balance could not be read.', push: false, module: 'balances' },
  { key: 'rack_lock', label: 'Rack locked or unlocked', description: 'A rack is locked for install or unlocked again.', push: false, module: 'rackbuilder' },
  { key: 'other', label: 'Everything else', description: 'Other module notices (timeclock, sign, follow-ups…).', push: true, module: null },
] as const;

export function notificationCategory(key: string | null | undefined): NotificationCategory {
  return NOTIFICATION_CATEGORIES.find((c) => c.key === key) ?? NOTIFICATION_CATEGORIES[NOTIFICATION_CATEGORIES.length - 1]!;
}

export interface NotificationPreferenceView {
  category: string;
  label: string;
  description: string;
  inApp: boolean;
  push: boolean;
}

// Event switches are stored separately from the app mute. Unmuting restores
// the same choices, including channels disabled on individual events.
export interface NotificationEventView extends NotificationPreferenceView {
  pushSupported: boolean;
}

export interface NotificationAppView {
  module: string;
  name: string;
  enabled: boolean;
  events: NotificationEventView[];
}

export interface NotificationPreferencesView {
  categories: NotificationPreferenceView[];
  apps: NotificationAppView[];
}
