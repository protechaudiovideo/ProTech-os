import { useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import type { Item } from '@shared/schema/projects';
import { canStageItem, needsLockerConfirmation } from '@shared/projects/equipment-status';
import { apiRequest, queryClient } from '../lib/queryClient';
import { ToastAction } from '@/components/ui/toast';
import { toast } from '@/hooks/use-toast';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';

type Change = { before: Item; saved: Item };
type Operation = { stage: Item[] } | { undo: Change[] };

async function saveStage(current: Item, restore?: Item): Promise<Change> {
  const response = await apiRequest('PATCH', '/api/items/' + current.id, {
    inBinReady: restore ? restore.inBinReady : 'Yes',
    pickupLocation1: restore ? restore.pickupLocation1 : 'Locker',
    expectedStage: {
      updatedAt: current.updatedAt,
      inBinReady: current.inBinReady ?? null,
      pickupLocation1: current.pickupLocation1 ?? null,
    },
  });
  const saved: Item = await response.json();
  if (saved.id !== current.id) throw new Error('Could not verify the saved item.');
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
      else {
        let message = 'Refresh the list and check the item before retrying.';
        try { message = JSON.parse(entry.reason.message.replace(/^\d+: /, '')).message || message; }
        catch { /* Network errors may not have a response body. */ }
        errors.push(message);
      }
    }
  }
  return { saved, errors };
}

export function useProjectStaging(projectId: string, deselect: (ids: string[], selected: boolean) => void) {
  const [confirmation, setConfirmation] = useState<Item[]>([]);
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
      for (const id of byId.keys()) void queryClient.invalidateQueries({ queryKey: ['/api/items', id] });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: key }),
        queryClient.invalidateQueries({ queryKey: ['/api/projects', projectId], exact: true }),
        queryClient.invalidateQueries({ queryKey: ['/api/projects'], exact: true }),
      ]);
      const amount = saved.length + (saved.length === 1 ? ' item' : ' items');
      toast({
        title: !saved.length ? (undoing ? 'Could not undo staging' : 'Could not stage equipment')
          : undoing ? amount + ' restored' : amount + ' staged · Locker',
        description: errors.length ? errors.length + ' unconfirmed. ' + errors[0] : undefined,
        variant: errors.length && !saved.length ? 'destructive' : 'default',
        duration: 8000,
        action: !undoing && saved.length ? (
          <ToastAction altText="Undo staging" data-testid="undo-staging" onClick={() => run({ undo: saved })}>Undo</ToastAction>
        ) : undefined,
      });
    },
    onSettled: () => { locked.current = false; },
  });
  function run(operation: Operation) {
    if (locked.current) return;
    locked.current = true;
    mutation.mutate(operation);
  }
  function stageItems(items: Item[]) {
    const stage = items.filter(item => canStageItem(item) && item.inBinReady !== 'Yes');
    if (!stage.length || locked.current) return;
    if (stage.some(needsLockerConfirmation)) setConfirmation(stage);
    else run({ stage });
  }
  const conflicts = confirmation.filter(needsLockerConfirmation);
  const first = conflicts[0];
  return {
    stageItems,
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
