import type { Floor, PlanDoc } from '@shared/layout/types';
import { measureFloor } from './floorArea';
import { detectLevel } from './floorInfo';
import type { FloorContext } from './roomLayout';
import type { PlanLabel } from './planLabels';
import type { PlanMask } from './wallHints';

type Reading = {
  labels: PlanLabel[];
  level: FloorContext['level'];
  auxiliary: boolean;
  scale?: number;
};
export type SheetMeasure = {
  floor: Floor;
  level: Reading['level'];
  auxiliary: boolean;
  areaPt2?: number;
  scale?: number;
  source?: 'outline' | 'estimate';
};

export function sheetMeasure(doc: PlanDoc, floor: Floor, reading?: Reading, mask?: PlanMask): SheetMeasure {
  const level = reading?.level ?? detectLevel(floor.name);
  const auxiliary = !!reading?.auxiliary;
  const scale = floor.ptsPerFt ?? reading?.scale;
  const measurement = measureFloor(floor, doc.rooms, reading?.labels ?? [], mask);
  return { floor, level, scale, auxiliary, ...measurement };
}

export type Adjustment = { include?: boolean; scale?: number };
export function combineSheets(sheets: SheetMeasure[], changes: Record<string, Adjustment>) {
  const pages = new Set<string>();
  const levels = new Set<string>();
  let sum = 0;
  let incomplete = false;
  const rows = sheets.map(sheet => {
    const { floor, level } = sheet;
    const page = floor.fileId + '/' + floor.pageIndex;
    const adjustment = changes[floor.id];
    const duplicate = pages.has(page);
    const include = adjustment?.include ?? (!sheet.auxiliary && !duplicate);
    const repeated = include && level !== 'unknown' && level !== 'other' && levels.has(level);
    const scale = adjustment?.scale ?? sheet.scale;
    const sqft = scale && sheet.areaPt2 ? sheet.areaPt2 / (scale * scale) : undefined;
    if (include) {
      if (!sqft || !Number.isFinite(sqft) || repeated || duplicate) incomplete = true;
      else sum += sqft;
      levels.add(level);
      pages.add(page);
    }
    return { ...sheet, include, scale, sqft, conflict: repeated || (include && duplicate) };
  });
  return { rows, total: !incomplete && sum > 0 ? Math.round(sum) : undefined };
}
