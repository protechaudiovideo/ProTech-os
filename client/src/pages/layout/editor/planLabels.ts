import type { Floor } from '@shared/layout/types';
import { detectLevel } from './floorInfo';
import { printedScale } from './planScale';
import { openPdf } from './pdf';

/** Text centers in the same rotated, top-left coordinates used by PlanCanvas. */
export type PlanLabel = { name: string; x: number; y: number; width?: number; height?: number };

// Match complete labels only. Avoid placing equipment from notes like "SEE KITCHEN ELEVATION".
const names = [
  'Kitchen', 'Kitchen Dining', 'Breakfast Room', 'Breakfast Nook', 'Dining Room', 'Living Room',
  'Great Room', 'Family Room', 'Den', 'Lounge', 'Sunroom', 'Keeping Room', 'Sitting Room',
  'Office', 'Home Office', 'Study', 'Library', 'Gym', 'Home Gym', 'Exercise Room', 'Fitness Room',
  'Media Room', 'Home Theater', 'Theater', 'Game Room', 'Rec Room', 'Playroom', 'Bonus Room',
  'Primary Bedroom', 'Primary Suite', 'Primary Bath', 'Bedroom', 'Guest Bedroom', 'Guest Room',
  // These labels give placement context even when the space gets no equipment.
  'Open to Below', 'Bath', 'Powder Room', 'Laundry', 'Pantry', 'WC', 'Fireplace',
  'Foyer', 'Entry', 'Entry Hall', 'Vestibule', 'Hall', 'Hallway', 'Stair Hall', 'Landing', 'Stairs',
  'Mudroom', 'Garage', 'Basement', 'Mechanical Room', 'Utility Room', 'Storage Room', 'Equipment Room',
  'Deck', 'Patio', 'Rear Patio', 'Portico', 'Front Stoop', 'Stoop', 'Entrance', 'Terrace', 'Porch', 'Front Porch', 'Rear Porch', 'Covered Porch', 'Covered Patio',
  'Screened Porch', 'Outdoor Kitchen', 'Outdoor Living', 'Pool House', 'Loft',
];
const lookup = new Map(names.map(name => [name.toUpperCase().replaceAll(' ', ''), name]));
for (const [short, name] of Object.entries({
  OPENTOBEL: 'Open to Below', OPENBELOW: 'Open to Below', OTB: 'Open to Below',
  KIT: 'Kitchen', DINING: 'Dining Room', DININGRM: 'Dining Room', LIVING: 'Living Room',
  LIVINGRM: 'Living Room', FAMILY: 'Family Room', FAMILYRM: 'Family Room', FAMRM: 'Family Room',
  GREATRM: 'Great Room', BREAKFAST: 'Breakfast Room', BREAKFASTAREA: 'Breakfast Room',
  THEATRE: 'Theater', HOMETHEATRE: 'Home Theater',
  BEDRM: 'Bedroom', BR: 'Bedroom', MBR: 'Primary Bedroom', PRIMARYBR: 'Primary Bedroom',
  PRIMARYBEDRM: 'Primary Bedroom', GUESTBEDRM: 'Guest Bedroom',
  PRIMARYBATHROOM: 'Primary Bath', MECH: 'Mechanical Room', MECHANICAL: 'Mechanical Room',
  UTILITY: 'Utility Room', STORAGE: 'Storage Room', GAR: 'Garage',
  BATHROOM: 'Bath', GUESTBATH: 'Bath', GUESTBATHROOM: 'Bath', HALFBATH: 'Bath',
  POWDER: 'Powder Room', POWDERRM: 'Powder Room', WATERCLOSET: 'WC', TOILET: 'WC',
  LAUNDRYROOM: 'Laundry', LAUNDRYRM: 'Laundry', BUTLERSPANTRY: 'Pantry',
  FP: 'Fireplace', BACKPATIO: 'Rear Patio', BACKPORCH: 'Rear Porch', FRONTENTRY: 'Entry',
  BSMT: 'Basement', FINISHEDBASEMENT: 'Basement', UNFINISHEDBASEMENT: 'Basement',
  PRIMARYBED: 'Primary Bedroom', PRIMARYBATHRM: 'Primary Bath', MBATH: 'Primary Bath',
  OWNERSBATH: 'Primary Bath', OWNERSBEDROOM: 'Primary Bedroom', OWNERSSUITE: 'Primary Suite',
  EQUIPMENT: 'Equipment Room', EQUIPRM: 'Equipment Room', MECHRM: 'Mechanical Room',
})) lookup.set(short, name);

function roomName(text: string) {
  // Keep the full stamp's position, but never include a person's name in suggestions.
  const stamp = text.trim().toUpperCase().replaceAll('’', "'");
  if (/^\p{L}+(?:[-']\p{L}+)*'S\s*OFFICE$/u.test(stamp)) return 'Office';
  const key = stamp.replace(/[\s.-]/g, '').replace(/^(?:MASTER|MSTR)/, 'PRIMARY').replace(/^OWNER'S/, 'OWNERS')
    .replace(/^BUTLER'SPANTRY$/, 'BUTLERSPANTRY')
    .replace(/^F\/P$/, 'FP')
    .replace(/^KITCHEN[&+/]DINING$/, 'KITCHENDINING')
    .replace(/^[1-4]CAR(?=GARAGE$)/, '');
  const parts = /^([A-Z]+)(?:#?(\d{1,3}))?$/.exec(key);
  if (!parts) return;
  const name = lookup.get(parts[1]!);
  return name && parts[2] ? name + ' ' + parts[2] : name;
}

// x runs along the type baseline, y runs up. Group spatially rather than assuming
// PDF content order, as CAD exports can paint individual letters out of order.
type Run = { left: number; right: number; y: number; height: number; text: string; lineGap?: number };
const mid = (r: Run) => (r.left + r.right) / 2;

function collectLines(parts: Run[]) {
  const lines: Run[] = [];
  parts.sort((a, b) => b.y - a.y);
  for (let i = 0; i < parts.length;) {
    const first = parts[i]!;
    let end = i + 1;
    while (end < parts.length && first.y - parts[end]!.y < first.height * 0.2) end++;
    let line: Run | undefined;
    for (const part of parts.slice(i, end).sort((a, b) => a.left - b.left)) {
      const gap = line ? part.left - line.right : Infinity;
      if (line && gap >= -0.15 * line.height && gap <= line.height &&
          Math.abs(part.height - line.height) < line.height * 0.3) {
        line.right = part.right;
        line.text += (gap > line.height * 0.2 ? ' ' : '') + part.text;
      } else {
        line = part;
        lines.push(line);
      }
    }
    i = end;
  }
  return lines;
}

/** Only the current sheet's text layer. A scan or outlined lettering yields no guesses. */
export async function readPlanLabels(planId: string, floor: Floor): Promise<PlanLabel[]> {
  return (await readPlanSheet(planId, floor)).labels;
}

export async function readPlanSheet(planId: string, floor: Floor) {
  const pdf = await openPdf(planId, floor.fileId);
  const page = await pdf.getPage(floor.pageIndex + 1);
  const viewport = page.getViewport({ scale: 1 });
  const { items } = await page.getTextContent();
  const groups = new Map<number, Run[]>();
  const titles: string[] = [];
  for (const item of items) {
    if (!('str' in item) || !item.str.trim() || !(item.width > 0 && item.height > 0)) continue;
    const [a, b, , , x, y] = item.transform;
    const angle = Math.round(Math.atan2(b, a) * 180 / Math.PI);
    const u = Math.cos(angle * Math.PI / 180), v = Math.sin(angle * Math.PI / 180);
    const left = x * u + y * v;
    if (!groups.has(angle)) groups.set(angle, []);
    groups.get(angle)!.push({ left, right: left + item.width, y: y * u - x * v, height: item.height, text: item.str });
  }

  const labels: (PlanLabel & { fontSize: number })[] = [];
  for (const [angle, parts] of groups) {
    const u = Math.cos(angle * Math.PI / 180), v = Math.sin(angle * Math.PI / 180);
    const lines = collectLines(parts);
    for (const line of lines) {
      titles.push(line.text);
      // CAD title blocks can stack the numerator and denominator as separate
      // text runs, with a vector fraction bar and the units to their right.
      if (!/^\s*["″”]\s*=/.test(line.text)) continue;
      const digits = lines.filter(l => /^\d{1,2}$/.test(l.text.trim()) &&
        Math.abs(l.y - line.y) <= line.height && Math.abs(l.right - line.left) <= line.height);
      if (digits.length !== 2) continue;
      const [top, bottom] = digits;
      if (Math.abs(mid(top) - mid(bottom)) <= line.height * 0.4 &&
          top.y - bottom.y >= line.height * 0.4 && top.y > line.y && bottom.y <= line.y) {
        titles.push(top.text + '/' + bottom.text + line.text);
      }
    }
    const candidates: Run[] = [];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      if (!/[a-z]/i.test(line.text)) continue;
      let name = roomName(line.text);
      // Two-line room stamps, e.g. PRIMARY above BEDROOM.
      for (let j = i + 1; j < lines.length; j++) {
        const below = lines[j]!;
        const gap = line.y - below.y;
        if (gap > line.height * 1.8) break;
        if (gap < line.height * 0.8 || Math.abs(mid(line) - mid(below)) > line.height ||
            Math.abs(line.height - below.height) > line.height * 0.3 || !/[a-z]/i.test(below.text)) continue;
        const joined = roomName(line.text + ' ' + below.text);
        if (joined) {
          name = joined;
          line.y -= gap / 2;
          line.lineGap = gap;
          line.left = Math.min(line.left, below.left);
          line.right = Math.max(line.right, below.right);
          below.text = '';
          break;
        }
      }
      if (name) candidates.push({ ...line, text: name });
    }
    for (const line of candidates) {
      // Tight columns of names are room schedules, not room locations.
      if (candidates.some(other => {
        const dy = Math.abs(other.y - line.y);
        return dy > 0.6 * line.height && dy < 3 * line.height &&
          Math.min(Math.abs(line.left - other.left), Math.abs(mid(line) - mid(other))) < line.height;
      })) continue;
      const yUp = line.y + 0.35 * line.height;
      const [x, y] = viewport.convertToViewportPoint(mid(line) * u - yUp * v, mid(line) * v + yUp * u);
      if (!(x > 0 && x < floor.widthPt && y > 0 && y < floor.heightPt)) continue;
      if (!labels.some(l => l.name === line.text && Math.hypot(l.x - x, l.y - y) < line.height * viewport.userUnit)) {
        // Retain the printed footprint even if a stamp was shortened to "Office".
        const baseline = (angle + viewport.rotation) * Math.PI / 180;
        const cos = Math.abs(Math.cos(baseline)), sin = Math.abs(Math.sin(baseline));
        const w = (line.right - line.left) * viewport.userUnit;
        const h = (line.height + (line.lineGap ?? 0)) * viewport.userUnit;
        labels.push({ name: line.text, x, y, fontSize: line.height, width: w * cos + h * sin, height: w * sin + h * cos });
      }
    }
  }
  // Dimension chains often repeat a room's name outside the walls in smaller type.
  const tallest = new Map<string, number>();
  for (const l of labels) tallest.set(l.name, Math.max(l.fontSize, tallest.get(l.name) ?? 0));
  const rooms = labels.filter(l => l.fontSize >= 0.84 * tallest.get(l.name)!).map(({ fontSize, ...label }) => label);
  const auxiliary = [floor.name, ...titles].some(t =>
    /^(?:proposed |exterior |interior |front |rear |side )?(?:roof plan|elevations?|sections?|site plan|cover sheet|details?|window schedule|reflected ceiling plan)$/i.test(t.trim()));
  return { labels: rooms, level: detectLevel(floor.name, titles), scale: printedScale(titles), auxiliary };
}
