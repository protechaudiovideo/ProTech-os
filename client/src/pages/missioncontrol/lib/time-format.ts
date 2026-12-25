// Mission Control keeps New York time on every display, including compact phone dates.
export const DISPLAY_TIME_ZONE = 'America/New_York';

function nyYmd(d: Date): [number, number, number] {
  const p = new Intl.DateTimeFormat('en-US', {
    timeZone: DISPLAY_TIME_ZONE,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
  }).formatToParts(d);
  const g = (t: string) => Number(p.find((x) => x.type === t)?.value);
  return [g('year'), g('month'), g('day')];
}

/** Date-only values are calendar dates: never shift through a timezone. */
function dueYmd(due: string): [number, number, number] | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T00:00(?::00(?:\.0+)?)?(?:Z|[+-]00:?00)?)?$/.exec(due.trim());
  if (m) return [Number(m[1]), Number(m[2]), Number(m[3])];
  const d = new Date(due);
  return Number.isNaN(d.getTime()) ? null : nyYmd(d);
}

/** Formats a due date/timestamp relative to the America/New_York calendar day. */
export function formatDue(due: string | null | undefined, now: Date): { text: string; overdue: boolean } | null {
  if (!due) return null;
  const ymd = dueYmd(due);
  if (!ymd) return null;
  const [y, m, d] = ymd;
  const [ty, tm, td] = nyYmd(now);
  const dueN = Date.UTC(y, m - 1, d);
  const todayN = Date.UTC(ty, tm - 1, td);
  if (dueN < todayN) return { text: 'Overdue', overdue: true };
  const weekday = new Date(dueN).toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
  return { text: `Due ${weekday} (${m}/${d})`, overdue: false };
}

export function formatTimeNY(at: string | Date): string {
  const d = typeof at === 'string' ? new Date(at) : at;
  return d.toLocaleTimeString('en-US', {
    timeZone: DISPLAY_TIME_ZONE,
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
}

export function formatDateNY(at: string | Date, length: 'long' | 'short' = 'long'): string {
  const d = typeof at === 'string' ? new Date(at) : at;
  return d.toLocaleDateString('en-US', {
    timeZone: DISPLAY_TIME_ZONE,
    weekday: length,
    month: length,
    day: 'numeric',
  });
}

export function formatLastPushNY(at: string | Date): string {
  const d = typeof at === 'string' ? new Date(at) : at;
  const weekday = d.toLocaleDateString('en-US', {
    timeZone: DISPLAY_TIME_ZONE,
    weekday: 'short',
  });
  return `${weekday} ${formatTimeNY(d)}`;
}
