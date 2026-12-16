// Mission Control's display rules (docs/features/mission-control.md MC-036, MC-039, MC-040, MC-042), tested on the
// app's own pure functions, which ProTech OS runs unchanged (client/src/pages/missioncontrol/lib). These are the app's
// `plain-language.test.mjs` and `tv-layout.test.mjs`, plus the A-MC-12 edge cases.
import { describe, expect, it } from 'vitest';
import { joinPlain, plainLanguage, plainOrOriginal } from '@/pages/missioncontrol/lib/plain-language';
import { getColumnCount, packPages } from '@/pages/missioncontrol/lib/paginate-cards';
import { formatDateNY, formatDue, formatLastPushNY, formatTimeNY } from '@/pages/missioncontrol/lib/time-format';

describe('display-only plain language (MC-036)', () => {
  it.each(['P-12', 'P-87', 'PRO-123', 'Q-123', 'CO-1', 'INV-123', '550e8400-e29b-41d4-a716-446655440000', 'a'.repeat(32), '0123456789abcdef', '[09:30]'])(
    'strips ProTech internal code %s without losing the human words',
    (code) => {
      expect(plainLanguage(`Confirm ${code} the installation`)).toBe('Confirm the installation');
    },
  );

  it('keeps vendor references like RMA numbers and Snap One SO numbers intact', () => {
    expect(plainLanguage('RMA 48213 approved')).toBe('RMA 48213 approved');
    expect(plainLanguage('RMA #12345 pending')).toBe('RMA #12345 pending');
    expect(plainLanguage('Snap One SO-1335032 return')).toBe('Snap One SO-1335032 return');
  });

  it('cleans dangling separators, empty brackets, and doubled spaces around removed codes', () => {
    expect(plainLanguage('PRO-42 / approved')).toBe('approved');
    expect(plainLanguage('approved / PRO-42')).toBe('approved');
    expect(plainLanguage('Gateway for P-87 | Q-201 — Ryan')).toBe('Gateway for Ryan');
    expect(plainLanguage('Send CO-1 to Sasha, Q-211')).toBe('Send to Sasha');
    expect(plainLanguage('Q-201:')).toBe('');
    expect(plainLanguage('Call Gary (P-87) today')).toBe('Call Gary today');
    expect(plainLanguage('[09:30] Mike said ok')).toBe('Mike said ok');
    expect(plainLanguage('  PRO-42 — Confirm (Q-123)   speakers  | ')).toBe('Confirm speakers');
    expect(plainLanguage('P-42: Review , the plan.')).toBe('Review, the plan.');
    expect(plainLanguage('Example: Send CO-1 to the client (Q-211)')).toBe('Example: Send to the client');
  });

  it('keeps real hyphenated words, products, punctuation, and original values intact', () => {
    const original = 'PRO-42 — Review AV-900, Wi-Fi, E7-Campus & Gate-enclosure, Friday 12/11.';
    expect(plainLanguage(original)).toBe('Review AV-900, Wi-Fi, E7-Campus & Gate-enclosure, Friday 12/11.');
    expect(original).toBe('PRO-42 — Review AV-900, Wi-Fi, E7-Campus & Gate-enclosure, Friday 12/11.');
    expect(plainLanguage('Maybe — please explain')).toBe('Maybe — please explain');
  });

  it('handles null, missing, codes-only strings, joined display parts, and option fallbacks', () => {
    expect(plainLanguage(null)).toBe('');
    expect(plainLanguage(undefined)).toBe('');
    expect(plainLanguage('PRO-12 [09:30]')).toBe('');
    expect(plainOrOriginal('P-87')).toBe('P-87');
    expect(plainOrOriginal('Approve (Q-211)')).toBe('Approve');
    expect(joinPlain(['Example: Marlowe Loft', 'P-87'])).toBe('Example: Marlowe Loft');
    expect(joinPlain(['PRO-12', 'RMA 48213 approved'])).toBe('RMA 48213 approved');
    expect(joinPlain(['Example: Brightwater Kitchen', 'RMA 48213 approved'])).toBe('Example: Brightwater Kitchen / RMA 48213 approved');
  });

  // A-MC-12: kept as the app does it (case-insensitive), so ordinary text that looks like a code is hidden too.
  // These pin that behaviour so a later change is deliberate.
  it('also hides lower-case look-alikes such as "co-2" and a product called "P-5" (kept as in the app)', () => {
    expect(plainLanguage('Mount the co-2 sensor')).toBe('Mount the sensor');
    expect(plainLanguage('Order a P-5 speaker')).toBe('Order a speaker');
    expect(plainLanguage('inv-77 shipped')).toBe('shipped');
    expect(plainOrOriginal('P-5')).toBe('P-5');
    // Only whole codes: letters attached to the number are kept.
    expect(plainLanguage('Install the P-5X amp')).toBe('Install the P-5X amp');
  });
});

describe('whole-card TV pagination (MC-041, MC-042)', () => {
  it('picks 3 columns at 1920, 2 at 1280, and 1 on narrow phones', () => {
    expect(getColumnCount(1920)).toBe(3);
    expect(getColumnCount(1536)).toBe(3);
    expect(getColumnCount(1280)).toBe(2);
    expect(getColumnCount(1024)).toBe(2);
    expect(getColumnCount(1023)).toBe(1);
    expect(getColumnCount(402)).toBe(1);
  });

  it('packs only whole rows that fit in the available height', () => {
    expect(packPages([240, 260, 230, 250], 3, 380, 16)).toEqual([[0, 1, 2], [3]]);
    expect(packPages([220, 240, 210, 230], 2, 310, 12)).toEqual([[0, 1], [2, 3]]);
    expect(packPages([180, 180, 180, 180], 2, 400, 12)).toEqual([[0, 1, 2, 3]]);
    expect(packPages([], 3, 380, 16)).toEqual([]);
    // A card taller than the screen still gets its own page.
    expect(packPages([900, 100], 1, 300, 12)).toEqual([[0], [1]]);
  });

  const PREVIEW = [
    { h1080: 256, h720: 214 }, { h1080: 304, h720: 262 }, { h1080: 256, h720: 214 }, { h1080: 296, h720: 254 },
  ];
  it.each([
    { width: 1920, cols: 3, viewport: 370, gap: 16, key: 'h1080' as const },
    { width: 1280, cols: 2, viewport: 290, gap: 12, key: 'h720' as const },
  ])('fits every visible card inside the lower viewport at $width px', ({ width, cols, viewport, gap, key }) => {
    expect(getColumnCount(width)).toBe(cols);
    const heights = PREVIEW.map((q) => q[key]);
    const pages = packPages(heights, cols, viewport, gap);
    expect(pages.length).toBeGreaterThanOrEqual(2);
    expect(pages.flat()).toEqual([0, 1, 2, 3]);
    for (const page of pages) {
      let y = 0;
      for (let i = 0; i < page.length; i += cols) {
        const row = page.slice(i, i + cols);
        const rowHeight = Math.max(...row.map((idx) => heights[idx]!));
        for (const idx of row) expect(y + heights[idx]!).toBeLessThanOrEqual(viewport);
        y += rowHeight + gap;
      }
    }
  });
});

describe('America/New_York time and due-date formatting (MC-039, MC-040, MC-018)', () => {
  it('formats fixed UTC instant 2026-12-07T21:50:00Z as 4:50 PM in America/New_York', () => {
    expect(formatTimeNY('2026-12-07T21:50:00Z')).toBe('4:50 PM');
    expect(formatLastPushNY('2026-12-07T21:50:00Z')).toBe('Mon 4:50 PM');
    expect(formatDateNY('2026-12-07T21:50:00Z')).toBe('Monday, December 7');
  });

  it('uses America/New_York weekday even across UTC midnight', () => {
    expect(formatTimeNY('2026-12-08T01:30:00Z')).toBe('8:30 PM');
    expect(formatLastPushNY('2026-12-08T01:30:00Z')).toBe('Mon 8:30 PM');
  });

  it('computes due-date labels by the America/New_York calendar day', () => {
    const nyMondayEvening = new Date('2026-12-08T02:00:00Z');
    expect(formatDue('2026-12-07', nyMondayEvening)).toEqual({ text: 'Due Monday (12/7)', overdue: false });
    expect(formatDue('2026-12-06', nyMondayEvening)).toEqual({ text: 'Overdue', overdue: true });
    expect(formatDue('2026-12-11', nyMondayEvening)).toEqual({ text: 'Due Friday (12/11)', overdue: false });
    expect(formatDue('2026-12-08T02:30:00Z', nyMondayEvening)).toEqual({ text: 'Due Monday (12/7)', overdue: false });
    // What the server returns for a date-only push (UTC midnight) stays that calendar day.
    expect(formatDue('2026-12-11T00:00:00.000Z', nyMondayEvening)).toEqual({ text: 'Due Friday (12/11)', overdue: false });
    expect(formatDue(null, nyMondayEvening)).toBeNull();
    expect(formatDue('not a date', nyMondayEvening)).toBeNull();
  });
});
