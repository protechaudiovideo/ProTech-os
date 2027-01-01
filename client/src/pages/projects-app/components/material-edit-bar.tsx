import { useState } from 'react';
import { createPortal } from 'react-dom';
import { CheckCircle2, ChevronLeft, ChevronRight, MapPin, PackageCheck, Trash2, Truck, MoreHorizontal, Package, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { BottomSheet } from '@/components/ds/bottom-sheet';
import { isStageTarget, equipmentStatusLabel } from '@shared/projects/equipment-status';
import type { DropdownOption, Item } from '@shared/schema/projects';
import { inventoryChoice, inventoryStatus, mustUnstage } from '../lib/material-inventory';
import { useFeatureSettings } from '../hooks/use-feature-settings';

type Panel = 'actions' | 'status' | 'pickup' | 'ready' | 'installed';
const labels = { actions: 'More actions', status: 'Order status', pickup: 'Pickup location', ready: 'Staging', installed: 'Installation' };

interface Props {
  items: Item[];
  selected: Item[];
  statusOptions: DropdownOption[];
  locations: DropdownOption[];
  busy: boolean;
  staging: boolean;
  onStage: (items: Item[]) => void;
  onApply: (updates: Partial<Item>) => void;
  onSelect: (ids: string[], value: boolean) => void;
  onDelete: () => void;
  onDone: () => void;
}

export function MaterialEditBar({ items, selected, statusOptions, locations, busy, staging, onStage, onApply, onSelect, onDelete, onDone }: Props) {
  const [panel, setPanel] = useState<Panel | null>(null);
  const { features } = useFeatureSettings();
  const count = selected.length;
  const targets = selected.filter(isStageTarget);
  const action = (key: Exclude<Panel, 'actions'>, Icon: typeof Package) => (
    <Button variant="ghost" size="row" className="w-full justify-start gap-3" onClick={() => setPanel(key)}
      data-testid={`button-bulk-${key}-mobile`}>
      <Icon />{labels[key]}<ChevronRight className="ml-auto text-ink-muted" />
    </Button>
  );
  const option = (key: string, label: string, updates: Partial<Item>, disabled = false) => (
    <Button key={key} variant="ghost" size="row" className="w-full justify-start" disabled={busy || disabled}
      onClick={() => { setPanel(null); onApply(updates); }} data-testid={`menu-bulk-${panel}-${key}-mobile`}>
      {label}
    </Button>
  );
  const options = panel === 'status' ? statusOptions : locations;
  const blocked = selected.some(mustUnstage);
  return createPortal(
    <>
      <div data-floating-bar="" className="project-toolbar @container/toolbar fixed right-0 z-40 border-t border-line bg-surface">
        <div data-testid="floating-action-bar" className="mx-auto flex max-w-screen-2xl items-center gap-2 px-3 py-2 max-[360px]:gap-1 max-[360px]:px-2 md:gap-3 md:px-6">
          <label className="@container/selection flex min-h-control-row min-w-0 flex-1 cursor-pointer items-center gap-2 px-1 text-small font-medium">
            <Checkbox checked={count > 0 && count < items.length ? 'indeterminate' : count > 0} disabled={!items.length || busy}
              onCheckedChange={value => onSelect(items.map(i => i.id), value === true)}
              density="compact" aria-label="Select all filtered items" data-testid="checkbox-select-all-items" />
            <span aria-live="polite" className="min-w-0 tabular-nums">
              <span className={count ? undefined : 'sr-only'} data-testid="text-selected-count">{count}</span>
              {count ? <span className="@max-[5rem]/selection:sr-only"> selected</span> : (
                <><span className="@max-[5rem]/selection:hidden">Select all</span><span className="hidden @max-[5rem]/selection:inline">All</span></>
              )}
            </span>
          </label>
          <Button variant="secondary" size="row" disabled={!targets.length || busy}
            onClick={() => onStage(targets)} data-testid="button-stage-selected"
            aria-label={`Stage ${targets.length} selected items in Locker`}>
            {staging ? <Loader2 className="animate-spin motion-reduce:animate-none" /> : <PackageCheck className="@max-[18rem]/toolbar:hidden" />}
            Stage{targets.length > 0 && targets.length < count ? ' ' + targets.length : ''}
          </Button>
          <Button variant="outline" size="row" iconOnly="always" aria-label="More actions" aria-haspopup="dialog"
            disabled={!count || busy} onClick={() => setPanel('actions')} data-testid="button-bulk-actions">
            <MoreHorizontal />
          </Button>
          <div className="w-20 max-[360px]:w-16">
            <Button size="row" className="w-full" onClick={onDone}
              data-testid="button-cancel-edit-mode">Done</Button>
          </div>
        </div>
      </div>
      <BottomSheet open={!!panel && !!count} onOpenChange={open => { if (!open) setPanel(null); }}
        title={panel === 'actions' ? count + ' selected' : labels[panel ?? 'actions']}
        testId="project-bulk-actions"
        footer={<Button variant="outline" onClick={() => setPanel(null)}>Cancel</Button>}>
        {panel === 'actions' ? <>
          {action('status', Truck)}
          {action('pickup', MapPin)}
          {action('ready', Package)}
          {action('installed', CheckCircle2)}
          <Button variant="ghost" tone="destructive" size="row" className="w-full justify-start gap-3"
            onClick={() => { setPanel(null); onDelete(); }} data-testid="button-delete-selected">
            <Trash2 />Delete…
          </Button>
        </> : <>
          <Button variant="ghost" size="sm" onClick={() => setPanel('actions')}><ChevronLeft />Back</Button>
          {panel === 'ready' ? <>
            {option('taken', 'Taken', { inBinReady: 'Taken' })}
            {option('no', 'Unstaged', { inBinReady: 'No' })}
          </> : panel === 'installed' ? <>
            {option('yes', 'Installed', { installed: 'Yes' })}
            {option('no', 'Not installed', { installed: 'No' })}
          </> : <>
            {options.map(opt => {
              if (panel !== 'status') return option(opt.value, opt.value, { pickupLocation1: opt.value });
              const inventory = inventoryStatus(opt.value);
              return option(opt.value, inventory ? inventoryChoice(!!features?.inventory_app, blocked) : equipmentStatusLabel(opt.value),
                { lastUpdatedStatus1: opt.value }, inventory && blocked);
            })}
            {option('clear', 'Clear', panel === 'status' ? { lastUpdatedStatus1: '' } : { pickupLocation1: '' })}
          </>}
        </>}
      </BottomSheet>
    </>,
    document.body,
  );
}
