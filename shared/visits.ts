export const VISIT_CHANGES = ['site', 'date', 'calendar', 'recording', 'completed', 'missed', 'cancelled', 'replied'] as const;
export const VISIT_DECISIONS = ['reviewed', 'continue', 'stop'] as const;
export type VisitChange = typeof VISIT_CHANGES[number] | typeof VISIT_DECISIONS[number];
export const VISIT_LABELS: Record<VisitChange, string> = {
  site: 'Site confirmed', date: 'Visit date recorded', calendar: 'Calendar booking linked', recording: 'Consultation linked',
  completed: 'Visit completed', missed: 'Missed appointment', cancelled: 'Canceled appointment', replied: 'Client replied',
  reviewed: 'Draft reviewed', continue: 'Follow-up continued', stop: 'Follow-up stopped',
};
export type VisitResult = 'booked' | 'completed' | 'missed' | 'cancelled' | 'replied' | 'stop';
export type VisitCalendar = {
  id: string;
  startsAt: string;
  day: string;
  status: 'held' | 'synced';
};
export type VisitRecovery = {
  status: 'waiting' | 'draft' | 'decide' | 'check';
  dueOn: string;
  draft?: string;
};
export type Visit = {
  opportunityId: string;
  version: string;
  customerId: string;
  propertyId: string | null;
  sites: { id: string; address: string }[];
  visitOn: string | null;
  result: VisitResult;
  calendarStatus: VisitCalendar['status'] | 'cancelled' | 'unavailable' | null;
  calendarId: string | null;
  appointments: VisitCalendar[];
  recordings: { id: string; title: string; recordedAt: string | null; linked: boolean }[];
  recovery: VisitRecovery | null;
  actions: VisitChange[];
};
