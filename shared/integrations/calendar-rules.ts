// ProTech's calendar rules (Skyler's scheduling SOP, Ben 2026-10/11; plan 5.12; INTG-030..INTG-036), checked without
// Google so the app, the bots (MCP calendar_check_slot) and a booking all use the same rules:
//  - title "Purpose (Topic In Title Case) - Name", never a generic "Project - Name"
//  - description exactly 3 lines: type / contact name / phone; no email or company in it
//  - on-site events use the full address: street, city, state and ZIP
//  - projects (installs) Monday–Thursday as 10-hour days; Friday is for service calls
//  - consultations are 1 hour, preferably 10 AM or later; no Google Meet on on-site events
//  - no overlap with anything on the listed calendars
// Errors block a booking; warnings are shown but allowed (Ben can always book by hand).
export const CALENDAR_TIMEZONE = 'America/New_York';

export type CalendarEventKind = 'project' | 'service_call' | 'consultation' | 'meeting';

export interface CalendarEventInput {
  title: string;
  description: string;
  location?: string | null;
  start: Date | string;
  end: Date | string;
  /** When missing, read from the description's first line. */
  eventType?: CalendarEventKind | null;
  /** The event has a Google Meet / conference link. */
  hasConference?: boolean;
}

export interface BusyEvent {
  title: string;
  start: Date | string;
  end: Date | string;
  calendarId?: string | null;
  /** Same event being edited: never a conflict with itself. */
  id?: string | null;
}

export interface RuleIssue {
  code: string;
  message: string;
}

export interface CalendarCheck {
  ok: boolean;
  eventType: CalendarEventKind | null;
  errors: RuleIssue[];
  warnings: RuleIssue[];
  conflicts: Array<{ title: string; start: string; end: string; calendarId: string | null }>;
  /** Google Calendar colour for this type (Project 5, Service Call/Setup 10, Meeting/Review 1, Consultation default). */
  colorId: string | null;
}

const TYPE_WORDS: Array<[RegExp, CalendarEventKind]> = [
  [/\bservice\s*call\b|\bsetup\b|\bservice\b/i, 'service_call'],
  [/\bproject\b|\binstall(ation)?\b|\bprewire\b/i, 'project'],
  [/\bconsult(ation)?\b|\bassessment\b|\bsite\s*visit\b/i, 'consultation'],
  [/\bmeeting\b|\breview\b|\binterview\b|\bcoffee\b|\bcall\b/i, 'meeting'],
];

export const TYPE_LABELS: Record<CalendarEventKind, string> = {
  project: 'Project', service_call: 'Service Call', consultation: 'Consultation', meeting: 'Meeting',
};

const COLORS: Record<CalendarEventKind, string | null> = { project: '5', service_call: '10', meeting: '1', consultation: null };

export function eventTypeFrom(text: string | null | undefined): CalendarEventKind | null {
  const t = (text ?? '').trim();
  if (!t) return null;
  for (const [re, kind] of TYPE_WORDS) if (re.test(t)) return kind;
  return null;
}

const SMALL_WORDS = new Set(['a', 'an', 'and', 'at', 'for', 'in', 'of', 'on', 'or', 'the', 'to', 'with', '&']);
/** "Home Theater", "UniFi", "TV and Speakers" pass; "home theater" does not. */
export function isTitleCase(s: string): boolean {
  const words = s.split(/\s+/).filter(Boolean);
  return words.every((w, i) => !/^[a-z]/.test(w) || (i > 0 && SMALL_WORDS.has(w.toLowerCase())));
}

const TITLE_RE = /^(.+?)(?:\s+\(([^()]+)\))?\s+[-–—]\s+(.+)$/;
export function parseTitle(title: string): { purpose: string; topic: string | null; name: string } | null {
  const m = TITLE_RE.exec(title.trim());
  if (!m) return null;
  return { purpose: m[1]!.trim(), topic: m[2]?.trim() ?? null, name: m[3]!.trim() };
}

/** "43 Blue Stone Dr, Chadds Ford, PA 19317" — street with number, city, two-letter state and ZIP. */
export const FULL_ADDRESS_RE = /^\s*\d+[A-Za-z]?\s+[^,]+,\s*(?:[^,]+,\s*)?[^,\d][^,]*,\s*[A-Z]{2}\s+\d{5}(?:-\d{4})?(?:\s*,\s*(?:USA|US|United States))?\s*$/;
const VIRTUAL_RE = /\b(zoom|google meet|meet\.google|teams|phone|virtual|online|remote|flight)\b/i;
const EMAIL_RE = /[^\s@]+@[^\s@]+\.[a-z]{2,}/i;

/** Weekday (0 Sunday … 6 Saturday), hour and minute in Eastern time. */
export function easternParts(d: Date): { weekday: number; hour: number; minute: number; ymd: string } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: CALENDAR_TIMEZONE, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(get('weekday'));
  return { weekday, hour: Number(get('hour')), minute: Number(get('minute')), ymd: `${get('year')}-${get('month')}-${get('day')}` };
}

/** Eastern calendar days an event touches (an event ending exactly at midnight does not touch the next day). */
function daysTouched(start: Date, end: Date): Array<{ ymd: string; weekday: number }> {
  const out: Array<{ ymd: string; weekday: number }> = [];
  const last = new Date(end.getTime() - 1);
  for (let t = start.getTime(); ; t += 3600_000) {
    const p = easternParts(new Date(Math.min(t, last.getTime())));
    if (!out.some((d) => d.ymd === p.ymd)) out.push({ ymd: p.ymd, weekday: p.weekday });
    if (t >= last.getTime()) break;
  }
  return out;
}

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const toDate = (v: Date | string) => (v instanceof Date ? v : new Date(v));

export function overlaps(a: { start: Date; end: Date }, b: { start: Date; end: Date }): boolean {
  return a.start.getTime() < b.end.getTime() && b.start.getTime() < a.end.getTime();
}

/** Checks one event against the rules, and against `existing` events (from every listed calendar) for overlaps. */
export function validateCalendarEvent(input: CalendarEventInput, existing: BusyEvent[] = [], opts: { ignoreId?: string | null } = {}): CalendarCheck {
  const errors: RuleIssue[] = [];
  const warnings: RuleIssue[] = [];
  const start = toDate(input.start);
  const end = toDate(input.end);

  // Description: exactly 3 lines, type / name / phone.
  const lines = (input.description ?? '').trim().split(/\r?\n/).map((l) => l.trim());
  const filled = lines.filter(Boolean);
  if (filled.length !== 3 || lines.length !== 3) {
    errors.push({ code: 'description_lines', message: 'The description must be exactly 3 lines: type, contact name, phone.' });
  }
  const typeFromDescription = eventTypeFrom(filled[0]);
  const eventType = input.eventType ?? typeFromDescription;
  if (filled.length >= 1 && !typeFromDescription) {
    errors.push({ code: 'description_type', message: 'Line 1 of the description must be the type: Project, Service Call, Consultation or Meeting.' });
  }
  if (filled.length >= 3 && (filled[2]!.replace(/\D/g, '').length < 10 || /[a-z]{3,}/i.test(filled[2]!))) {
    errors.push({ code: 'description_phone', message: 'Line 3 of the description must be the contact’s phone number.' });
  }
  if (EMAIL_RE.test(input.description ?? '')) {
    errors.push({ code: 'description_email', message: 'No email address in the description (type, name and phone only).' });
  }

  // Title.
  const t = parseTitle(input.title ?? '');
  if (!t) {
    errors.push({ code: 'title_format', message: 'The title must read "Purpose (Topic) - Name", e.g. "Security Install (UniFi) - Ari Shahdadi".' });
  } else {
    if (/^project$/i.test(t.purpose) && !t.topic) errors.push({ code: 'title_generic', message: 'Never a generic "Project - Name" title: say what the visit is for.' });
    if (!t.topic) warnings.push({ code: 'title_topic', message: 'Add the topic in brackets, e.g. "Security Install (UniFi) - Ari Shahdadi", unless the client’s past events are named without one.' });
    else if (!isTitleCase(t.topic)) errors.push({ code: 'title_topic_case', message: 'Write the topic in Title Case, e.g. "(Home Theater)".' });
    if (filled[1] && t.name && filled[1].toLowerCase() !== t.name.toLowerCase() && !t.name.toLowerCase().includes(filled[1].toLowerCase())) {
      warnings.push({ code: 'title_name', message: 'The name in the title and line 2 of the description differ.' });
    }
  }

  // Location.
  const location = (input.location ?? '').trim();
  const virtual = VIRTUAL_RE.test(location);
  const onSite = eventType === 'project' || eventType === 'service_call' || (eventType === 'consultation' && !virtual) || (eventType === 'meeting' && Boolean(location) && !virtual);
  if (onSite && !FULL_ADDRESS_RE.test(location)) {
    errors.push({ code: 'location_full_address', message: 'Use the full address with street, city, state and ZIP, e.g. "43 Blue Stone Dr, Chadds Ford, PA 19317".' });
  }
  if (onSite && input.hasConference) errors.push({ code: 'no_meet_on_site', message: 'No Google Meet link on on-site events.' });

  // Times.
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end.getTime() <= start.getTime()) {
    errors.push({ code: 'time_order', message: 'The event must end after it starts.' });
  } else {
    const hours = (end.getTime() - start.getTime()) / 3600_000;
    const days = daysTouched(start, end);
    const s = easternParts(start);
    if (eventType === 'project') {
      const bad = days.filter((d) => d.weekday === 0 || d.weekday === 5 || d.weekday === 6);
      if (bad.length) {
        errors.push({ code: 'project_days', message: `Projects are booked Monday to Thursday; this one runs into ${[...new Set(bad.map((d) => DAY_NAMES[d.weekday]))].join(' and ')}. Fridays are for service calls.` });
      }
      if (days.length === 1 && Math.abs(hours - 10) > 0.01) {
        warnings.push({ code: 'project_hours', message: `Project days are 10 hours; this one is ${Math.round(hours * 10) / 10}.` });
      }
    }
    if (eventType === 'service_call') {
      if (days.some((d) => d.weekday === 0 || d.weekday === 6)) errors.push({ code: 'service_weekend', message: 'Service calls are not booked on weekends.' });
      else if (days.some((d) => d.weekday !== 5)) warnings.push({ code: 'service_friday', message: 'Service calls are normally booked on Fridays (Monday–Thursday are project days).' });
    }
    if (eventType === 'consultation') {
      if (Math.abs(hours - 1) > 0.01) warnings.push({ code: 'consultation_length', message: 'Consultations and assessments are 1 hour unless Ben says otherwise.' });
      if (s.hour < 10) warnings.push({ code: 'consultation_time', message: 'Consultations are preferably at 10 AM or later.' });
    }
  }

  // Overlaps across every listed calendar.
  const conflicts: CalendarCheck['conflicts'] = [];
  if (!Number.isNaN(start.getTime()) && !Number.isNaN(end.getTime()) && end > start) {
    for (const e of existing) {
      if (opts.ignoreId && e.id && e.id === opts.ignoreId) continue;
      const es = toDate(e.start);
      const ee = toDate(e.end);
      if (overlaps({ start, end }, { start: es, end: ee })) conflicts.push({ title: e.title, start: es.toISOString(), end: ee.toISOString(), calendarId: e.calendarId ?? null });
    }
  }
  if (conflicts.length) errors.push({ code: 'overlap', message: `Overlaps ${conflicts.length === 1 ? `“${conflicts[0]!.title}”` : `${conflicts.length} events`} on the calendar.` });

  return { ok: errors.length === 0, eventType: eventType ?? null, errors, warnings, conflicts, colorId: eventType ? COLORS[eventType] : null };
}
