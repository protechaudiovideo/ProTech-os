import { useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import type { Item } from '@shared/schema/projects';
import { canStageItem, needsLockerConfirmation } from '@shared/projects/equipment-status';
import { apiRequest, queryClient } from '../lib/queryClient';
import { materialError, stageSnapshot, type StageItem } from '../lib/material-inventory';
import { ToastAction } from '@/components/ui/toast';
import { toast } from '@/hooks/use-toast';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';

export type { StageItem } from '../lib/material-inventory';
type Previous = Pick<StageItem, 'inBinReady' | 'pickupLocation1'>;
type Change = { before: Previous; saved: Item };
type Operation = { stage: StageItem[] } | { undo: { before: Previous; saved: StageItem }[] };

async function saveStage(current: StageItem, restore?: Previous): Promise<Change> {
  const response = await apiRequest('PATCH', '/api/items/' + current.id, {
    inBinReady: restore ? restore.inBinReady : 'Yes',
    pickupLocation1: restore ? restore.pickupLocation1 : 'Locker',
    expectedStage: stageSnapshot(current),
  });
  const saved: Item = await response.json();
  if (saved.id !== current.id || saved.inBinReady !== (restore ? restore.inBinReady : 'Yes')) {
    throw new Error('Could not verify the saved item.');
  }
  return { before: current, saved };
}

// Work in small groups. Only offer Undo for confirmed writes and never retry
// an uncertain result automatically. The server checks each version again.
async function perform(operation: Operation) {
  const jobs = 'stage' in operation
    ? operation.stage.map(item => () => saveStage(item))
    : operation.undo.map(change => () => saveStage(change.saved, change.before));
  const saved: Change[] = [];
  const errors: string[] = [];
  for (let i = 0; i < jobs.length; i += 4) {
    const batch = await Promise.allSettled(jobs.slice(i, i + 4).map(run => run()));
    for (const entry of batch) {
      if (entry.status === 'fulfilled') saved.push(entry.value);
      else errors.push(materialError(entry.reason));
    }
  }
  return { saved, errors };
}

export function useProjectStaging(
  projectId: string,
  deselect: (ids: string[], selected: boolean) => void,
  refresh?: () => Promise<void>,
) {
  const [confirmation, setConfirmation] = useState<StageItem[]>([]);
  const locked = useRef(false);
  const mutation = useMutation({
    mutationFn: perform,
    retry: false,
    onSuccess: async ({ saved, errors }, operation) => {
      const undoing = 'undo' in operation;
      const byId = new Map(saved.map(change => [change.saved.id, change.saved]));
      if (!undoing) deselect(Array.from(byId.keys()), false);
      const key = ['/api/projects', projectId, 'items'];
      queryClient.setQueryData<Item[]>(key, data => data?.map(row => byId.get(row.id) ?? row));
      // A conflict or a lost response can also mean the row changed on the server.
      const attempted = 'stage' in operation ? operation.stage : operation.undo.map(change => change.saved);
      const refreshed = await Promise.allSettled([
        ...attempted.map(({ id }) => queryClient.invalidateQueries({ queryKey: ['/api/items', id] })),
        queryClient.invalidateQueries({ queryKey: key }),
        queryClient.invalidateQueries({ queryKey: ['/api/projects', projectId], exact: true }),
        queryClient.invalidateQueries({ queryKey: ['/api/projects'], exact: true }),
        refresh?.(),
      ]);
      const refreshError = refreshed.some(result => result.status === 'rejected');
      const amount = saved.length + (saved.length === 1 ? ' item' : ' items');
      toast({
        title: !saved.length ? (undoing ? 'Could not undo staging' : 'Could not stage equipment')
          : undoing ? amount + ' restored' : amount + ' staged · Locker',
        description: errors.length ? errors.length + ' unconfirmed. ' + errors[0]
          : refreshError ? 'Refresh the list to see the latest counts.' : undefined,
        variant: errors.length && !saved.length ? 'destructive' : 'default',
        duration: 8000,
        action: !undoing && saved.length ? (
          <ToastAction altText="Undo staging" data-testid="undo-staging" onClick={() => run({ undo: saved })}>Undo</ToastAction>
        ) : undefined,
      });
    },
    onSettled: () => { locked.current = false; },
  }, queryClient);
  function run(operation: Operation) {
    if (locked.current) return;
    locked.current = true;
    mutation.mutate(operation);
  }
  function stageItems(items: StageItem[]) {
    const stage = items.filter(item => canStageItem(item) && item.inBinReady !== 'Yes');
    if (!stage.length || locked.current) return;
    if (stage.some(needsLockerConfirmation)) setConfirmation(stage);
    else run({ stage });
  }
  const conflicts = confirmation.filter(needsLockerConfirmation);
  const first = conflicts[0];
  return {
    stageItems,
    undoItem: (current: StageItem, previous: Previous) => run({ undo: [{ saved: current, before: previous }] }),
    pending: mutation.isPending,
    dialog: (
      <AlertDialog open={!!first} onOpenChange={open => { if (!open) setConfirmation([]); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Change pickup to Locker?</AlertDialogTitle>
            <AlertDialogDescription>
              {first && (conflicts.length === 1
                ? `${first.itemName} has pickup set to ${first.pickupLocation1}.`
                : `${conflicts.length} items already have a different pickup location.`)}
              {' '}Staging will set pickup to Locker for {confirmation.length === 1 ? 'this item' : 'all ' + confirmation.length + ' items'}.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => run({ stage: confirmation })} data-testid="confirm-stage-locker">
              Stage in Locker
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    ),
  };
}
