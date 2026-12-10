// Every app's copier, in the order the Data move page lists them. Add new copiers here.
import type { Copier } from './types';
import { inventoryCopier } from './copiers/inventory';
import { kgearCopier } from './copiers/kgear';
import { originCopier } from './copiers/origin';
import { projectsCopier } from './copiers/projects';
import { protrackCopier } from './copiers/protrack';
import { timeclockCopier } from './copiers/timeclock';

// Projects before Inventory: they are linked (Projects item ids in Inventory's reserved copies and
// deduction ledger), and both keep their ids, so either order works; this is the order to run them in.
export const COPIERS: Copier[] = [kgearCopier, originCopier, projectsCopier, inventoryCopier, protrackCopier, timeclockCopier];

export function getCopier(key: string): Copier | undefined {
  return COPIERS.find((c) => c.key === key);
}
