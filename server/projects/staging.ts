import { z } from 'zod';
import type { Item } from '@shared/schema/projects';
import { canStageItem, needsLockerConfirmation } from '@shared/projects/equipment-status';
import { LOCKER_PICKUP, officialPickupSpelling } from '@shared/projects/pickup-locations';
import { conflict } from '../lib/http';

// One snapshot per item. Check it again under the item lock, including for Undo.
export const stageSnapshot = z.strictObject({
  inBinReady: z.string().max(50).nullable(),
  pickupLocation1: z.string().max(255).nullable(),
  updatedAt: z.iso.datetime({ offset: true }).nullable().optional(),
});
export type StageSnapshot = z.infer<typeof stageSnapshot>;

export function checkStageSnapshot(current: Item, expected: StageSnapshot) {
  if (current.inBinReady !== expected.inBinReady ||
      current.pickupLocation1 !== expected.pickupLocation1 ||
      (expected.updatedAt !== undefined &&
        (current.updatedAt?.getTime() ?? null) !== (expected.updatedAt ? Date.parse(expected.updatedAt) : null))) {
    throw conflict('Equipment changed. Refresh the list before changing staging.', 'stage_changed');
  }
}

type Change = Partial<Pick<Item, 'inBinReady' | 'pickupLocation1' | 'lastUpdatedStatus1'>>;
const staged = (value?: string | null) => value?.trim().toLowerCase() === 'yes';

// Only an explicit transition to Staged moves Pickup 1. A status resave, a partial
// count, and a later handoff/correction must not silently move an item back.
export async function stageAtLocker(
  change: Change, previous: Item | undefined, getOptions: () => Promise<string[]>,
) {
  if (!staged(change.inBinReady) || staged(previous?.inBinReady)) return;
  if (!canStageItem({
    lastUpdatedStatus1: change.lastUpdatedStatus1 ?? previous?.lastUpdatedStatus1,
    whoSuppliesItem: previous?.whoSuppliesItem,
  })) throw conflict('This delivery status does not allow staging.', 'stage_unavailable');

  if (needsLockerConfirmation(change) || (previous && needsLockerConfirmation(previous) &&
      change.pickupLocation1?.trim().toLowerCase() !== 'locker')) {
    throw conflict('Confirm the change to Locker before staging this item.', 'stage_pickup_conflict');
  }
  change.inBinReady = 'Yes';
  change.pickupLocation1 = officialPickupSpelling(LOCKER_PICKUP, await getOptions());
  return change.pickupLocation1;
}
