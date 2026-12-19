import { expect, it } from 'vitest';
import { emptyDoc, type Floor, type Room } from '@shared/layout/types';
import { planDocSchema } from '@shared/layout/doc';
import { detectLevel, explicitFloorName, floorNames, sheetFloorName, simplifyImportedFloors } from '@/pages/layout/editor/floorInfo';
import { planDraft, suggest, type Zone } from '@/pages/layout/editor/placement';

const floor: Floor = {
  id: 'f', name: 'Main', fileId: '00000000-0000-4000-a000-000000000001', pageIndex: 2, widthPt: 1200, heightPt: 900, rotation: 0,
  legend: { visible: false, x: 0, y: 0, scale: 1 },
};
const outline: Room = { id: 'e', floorId: 'f', name: 'Exterior', points: [[50, 50], [1150, 50], [1150, 850], [50, 850]] };
const noWalls = () => ({});

it('uses the selected level or unambiguous sheet title, never the PDF page number', () => {
  expect(detectLevel('Residence – page 2')).toBe('unknown');
  expect(detectLevel('Residence – page 2', ['FIRST FLOOR PLAN', 'Stairs to basement'])).toBe('first');
  expect(detectLevel('Sheet 1', ['PROPOSED SECOND FLOOR PLAN'])).toBe('second');
  expect(detectLevel('Level 02', ['FIRST FLOOR PLAN'])).toBe('second');
  expect(detectLevel('Sheet 3', ['BASEMENT PLAN'])).toBe('basement');
  expect(detectLevel('House', ['FIRST FLOOR PLAN', 'SECOND FLOOR PLAN'])).toBe('unknown');
  expect(detectLevel('House', ['SEE FIRST FLOOR PLAN', 'SECTION', 'TO BASEMENT'])).toBe('unknown');
  expect(detectLevel('3rd floor')).toBe('other');
});

it('keeps project names out of floor labels and ignores references on the drawing', () => {
  expect(sheetFloorName(['PROPOSED MAIN LEVEL PLAN', 'BASEMENT', 'STAIRS TO SECOND FLOOR PLAN'])).toBe('First Floor');
  expect(sheetFloorName(['Lower Level Plan'])).toBe('Basement');
  expect(sheetFloorName(['LEVEL 02'])).toBe('Second Floor');
  expect(sheetFloorName(['FLOOR TWO PLAN'])).toBe('Second Floor');
  expect(sheetFloorName(['3RD FLOOR PLAN'])).toBe('Third Floor');
  expect(sheetFloorName(['FIRST FLOOR PLAN', 'SECOND FLOOR PLAN'])).toBeUndefined();
  expect(explicitFloorName('Campo_Residence_Labeled_Floor')).toBeUndefined();
  expect(explicitFloorName('Campo_Residence_Labeled_Floor_2')).toBe('Second Floor');
});

it('numbers unlabelled scans around known levels without guessing a physical level for placement', () => {
  expect(floorNames([undefined, 'First Floor', 'Basement', undefined])).toEqual(['Floor 2', 'First Floor', 'Basement', 'Floor 3']);
  expect(floorNames([undefined], [{ ...floor, name: 'Floor 1' }])).toEqual(['Floor 2']);
  expect(floorNames(Array(12).fill(undefined)).at(-1)).toBe('Floor 12');
  expect(floorNames(['First Floor', 'First Floor'])).toEqual(['First Floor', 'First Floor (2)']);
  expect(detectLevel('First Floor (2)')).toBe('first');
  expect(detectLevel('Floor 2')).toBe('unknown');
  expect(detectLevel('Floor 2', ['BASEMENT PLAN'])).toBe('basement');
});

it('simplifies only exact original upload defaults on old plans, preserving custom edits and page links', () => {
  const file = { id: floor.fileId, name: 'Campo_Residence_Labeled_Floor.pdf', pageCount: 2, size: 300, status: 'ready' as const };
  const custom = { ...floor, name: 'Guest Suite', pageIndex: 0 };
  const original = { ...floor, name: 'Campo Residence Labeled Floor – page 2', pageIndex: 1 };
  const updated = simplifyImportedFloors([custom, original], [file]);
  expect(updated[0]).toBe(custom);
  expect(updated[1]).toEqual({ ...original, name: 'Floor 1' });
  expect(simplifyImportedFloors(updated, [file])).toBe(updated);
  expect(simplifyImportedFloors([custom, original], [])).toEqual([custom, original]);
  const single = { ...custom, name: 'Campo Residence Labeled Floor' };
  expect(simplifyImportedFloors([single], [{ ...file, pageCount: 1 }])[0].name).toBe('Floor 1');
});

it('uses a single home size across floors and never substitutes the traced floor area', () => {
  const calibrated = { ...floor, ptsPerFt: 10 };
  const doc = emptyDoc();
  doc.rooms.push(outline);
  const labels = [
    { name: 'Kitchen', x: 200, y: 610 }, { name: 'Hall', x: 580, y: 410 }, { name: 'Office', x: 1000, y: 200 },
  ];
  expect(planDraft(doc, calibrated, labels, noWalls, []).target).toBe(2);
  doc.homeSqft = 8001;
  expect(planDraft(doc, { ...floor, name: 'Second Floor' }, labels, noWalls, []).target).toBe(3);
  expect(planDraft(doc, { ...floor, name: 'Basement' }, labels, noWalls, []).target).toBe(1);
  const draft = planDraft(doc, calibrated, labels, noWalls, []);
  expect(draft.target).toBe(3);
  expect(draft.groups.filter(g => g.marks[0].type === 'ap')).toHaveLength(3);
  expect(draft.groups.some(g => g.name === 'Kitchen' && g.marks[0].type === 'ceiling_speaker')).toBe(true);
  expect(planDraft(doc, calibrated, labels, noWalls, [], {}, { level: 'first', homeSqft: 8000 }).target).toBe(2);
});

it('adds the rack in a basement service room only once per project and counts installed APs', () => {
  const doc = emptyDoc();
  const basement = { ...floor, name: 'Basement' };
  doc.floors.push(basement, { ...floor, id: 'up' });
  const labels = [{ name: 'Utility Room', x: 260, y: 180 }, { name: 'Basement', x: 900, y: 420 }];
  const groups = () => suggest(doc, basement, labels, noWalls, []);
  expect(groups().map(g => g.marks[0].type)).toEqual(['rack', 'ap']);
  const [rack, ap] = groups().flatMap(g => g.marks);
  doc.devices.push({ ...rack, id: 'existing', floorId: 'up' }, { ...ap, id: 'installed', floorId: floor.id });
  expect(groups()).toEqual([]);
  expect(suggest(emptyDoc(), floor, labels, noWalls, []).some(g => g.marks[0].type === 'rack')).toBe(false);
});

it('lets the designer mark an angled shade, patio pair and entrance on a scan, without duplicating devices', () => {
  const doc = emptyDoc();
  doc.floors.push(floor);
  const zones: Zone[] = [
    { name: 'Shade', pattern: 'shade', points: [[100, 200], [100, 230], [160, 230], [160, 200]] },
    { name: 'Outdoor', pattern: 'patio', points: [[200, 300], [200, 300], [400, 300], [400, 300]] },
    { name: 'Front', pattern: 'doorbell', points: [[600, 700], [600, 700], [600, 700], [600, 700]] },
  ];
  const draft = () => suggest(doc, floor, [], noWalls, zones).flatMap(g => g.marks);
  const marks = draft();
  expect(marks.map(m => m.type)).toEqual(['shade', 'outdoor_speaker', 'outdoor_speaker', 'doorbell']);
  expect(marks[0].rot).toBeCloseTo(26.565);
  doc.devices.push(...marks.map((m, i) => ({ ...m, floorId: floor.id, id: String(i) })));
  expect(planDocSchema.safeParse(doc).success).toBe(true);
  expect(planDocSchema.parse({ ...doc, homeSqft: 8200 }).homeSqft).toBe(8200);
  expect(planDocSchema.safeParse({ ...doc, homeSqft: -1 }).success).toBe(false);
  expect(draft()).toEqual([]);
});
