import { type PDFDocument, type PDFFont, type PDFPage, StandardFonts, rgb } from 'pdf-lib';
import { roomOf } from './geometry';
import { defaultPlate, gangLabel, gangDetails } from './plate';
import type { PlanDoc } from './types';

/** Keep the same references when exporting just a selection of floors. */
export function electricalNumbers(doc: PlanDoc, floorIds: readonly string[]) {
  const numbers = new Map<string, string>();
  let index = 0;
  for (const device of doc.devices) {
    if (device.type !== 'outlet') continue;
    index++;
    if (floorIds.includes(device.floorId)) numbers.set(device.id, 'E' + index);
  }
  return numbers;
}

function printable(font: PDFFont, value: string) {
  const supported = new Set(font.getCharacterSet());
  return Array.from(value.replace(/\s+/g, ' '), c => supported.has(c.codePointAt(0)!) ? c : '?').join('');
}

function wrap(font: PDFFont, value: string, width: number, size: number) {
  const lines: string[] = [];
  let line = '';
  for (const ch of printable(font, value)) {
    if (font.widthOfTextAtSize(line + ch, size) > width) {
      const split = line.lastIndexOf(' ') + 1 || line.length;
      lines.push(line.slice(0, split).trim());
      line = line.slice(split);
    }
    line += ch;
  }
  if (line.trim()) lines.push(line.trim());
  return lines;
}

/** For technician copies only. Numbered per marker, ordered left to right as seen from the room. */
export function appendElectricalSchedule(out: PDFDocument, doc: PlanDoc, numbers: ReadonlyMap<string, string>, planName: string) {
  if (!numbers.size) return;
  const regular = out.embedStandardFont(StandardFonts.Helvetica);
  const bold = out.embedStandardFont(StandardFonts.HelveticaBold);
  const ink = rgb(.11, .16, .21), slate = rgb(.28, .36, .43), blue = rgb(.04, .34, .57);
  let page: PDFPage, y = 0, sheet = 0;
  function text(value: string, x: number, size: number, font = regular, color = ink) {
    page.drawText(value, { x, y, size, font, color });
  }
  function startPage() {
    page = out.addPage([612, 792]);
    y = 747;
    text('Electrical schedule', 36, 20, bold);
    text('SHEET ' + ++sheet, 518, 10, bold, blue);
    y -= 19;
    for (const line of wrap(regular, planName, 540, 11)) {
      text(line, 36, 11, regular, slate);
      y -= 14;
    }
    y -= 7;
    text('Gang numbers run from left to right when facing the plate.', 36, 10, regular, slate);
    y -= 29;
  }
  for (const d of doc.devices) {
    const number = numbers.get(d.id);
    if (!number) continue;
    const floor = doc.floors.find(f => f.id === d.floorId);
    const location = [floor?.name, roomOf(d, doc.rooms)?.name, d.label, d.wireLabel].filter(Boolean).join('   /   ');
    const heading = wrap(bold, location, 476, 11);
    const gangs = (d.plate ?? defaultPlate()).gangs;
    for (const [i, gang] of gangs.entries()) {
      const label = printable(bold, gangLabel(gang));
      const detail = wrap(regular, gangDetails(gang), 478, 10);
      const notes = wrap(regular, gang.notes ?? '', 478, 10);
      const headerHeight = Math.max(1, heading.length) * 14 + 16;
      const rowHeight = 23 + (detail.length + notes.length) * 13;
      const newPage = y < 42 + rowHeight + (i === 0 ? headerHeight : 0);
      if (newPage) startPage();
      if (!i || newPage) {
        page!.drawRectangle({ x: 36, y: y - headerHeight + 16, width: 540, height: headerHeight - 5, color: rgb(.91, .95, .98) });
        text(number, 44, 11, bold, blue);
        for (const [line, value] of heading.entries()) {
          if (line) y -= 14;
          text(value, 94, 11, bold);
        }
        y -= 30;
      }
      text(String(i + 1), 44, 10, bold, slate);
      text(label, 94, 10, bold);
      for (const line of detail) { y -= 13; text(line, 94, 10); }
      for (const line of notes) { y -= 13; text(line, 94, 10, regular, slate); }
      y -= 23;
    }
    y -= 7;
  }
}
