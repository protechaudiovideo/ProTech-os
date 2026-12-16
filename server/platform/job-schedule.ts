// Vercel's schedules in this app use five UTC fields, with lists, ranges and */n.
// Fail closed on unfamiliar expressions instead of promising an incorrect time.
function values(field: string, min: number, max: number): number[] {
  const result = new Set<number>();
  for (const token of field.split(',')) {
    const match = /^(?:\*(?:\/(\d+))?|(\d+)(?:-(\d+))?)$/.exec(token);
    if (!match) return [];
    const step = Number(match[1] ?? 1);
    const from = Number(match[2] ?? min);
    const to = Number(match[3] ?? match[2] ?? max);
    if (!step || from < min || to > max || from > to) return [];
    for (let i = from; i <= to; i += step) result.add(i);
  }
  return [...result].sort((a, b) => a - b);
}

export function nextScheduledAt(schedule: string, now: Date): string | null {
  const fields = schedule.trim().split(/\s+/);
  if (fields.length !== 5) return null;
  const [minutes, hours, days, months, weekdays] = [
    values(fields[0]!, 0, 59), values(fields[1]!, 0, 23),
    values(fields[2]!, 1, 31), values(fields[3]!, 1, 12), values(fields[4]!, 0, 6),
  ];
  if (![minutes, hours, days, months, weekdays].every(arr => arr.length)) return null;
  const day = new Date(now);
  day.setUTCHours(0, 0, 0, 0);
  for (let n = 0; n <= 366; n++, day.setUTCDate(day.getUTCDate() + 1)) {
    if (!months.includes(day.getUTCMonth() + 1)) continue;
    const dom = days.includes(day.getUTCDate());
    const dow = weekdays.includes(day.getUTCDay());
    if (fields[2] === '*' || fields[4] === '*' ? !(dom && dow) : !(dom || dow)) continue;
    for (const hour of hours) {
      for (const minute of minutes) {
        const slot = day.getTime() + (hour * 60 + minute) * 60000;
        if (slot > now.getTime()) return new Date(slot).toISOString();
      }
    }
  }
  return null;
}
