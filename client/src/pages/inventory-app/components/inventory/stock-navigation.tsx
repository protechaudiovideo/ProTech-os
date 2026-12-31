import { Fragment, type ReactNode } from 'react';
import { Boxes, Cable, ChevronDown, CircleHelp, Drill, EthernetPort, Grid2X2, HardDrive,
  Inbox, Layers, Lightbulb, ListFilter, MapPin, Monitor, Package, Plug, Projector, Radio,
  RotateCcw, ShieldCheck, Speaker, Tag, BriefcaseBusiness, Truck, Warehouse, Zap, type LucideIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { MenuSelectionMark } from '@/components/ui/menu-selection-mark';
import { TabStripNav } from '@/components/page-chrome';
import type { Location } from '@shared/schema/inventory';
import { isProjectsLocation } from '@shared/inventory/reserved-items';
import { locationLabel, type stockView } from '../../lib/stock-view';

const icons: Record<string, LucideIcon> = {
  'All items': Boxes, Audio: Speaker, Video: Monitor, Networking: HardDrive, Lighting: Lightbulb,
  Control: Radio, 'Security & access': ShieldCheck, 'Mounts & racks': Projector, Cables: Cable,
  'Bulk wire': Layers, Connectors: Plug, 'Plates & boxes': EthernetPort,
  Power: Zap, 'Install supplies': Drill, 'Needs review': CircleHelp,
  Incoming: Inbox, Selling: Tag, Returns: RotateCcw, Projects: Package,
};
const places: Record<string, LucideIcon> = { warehouse: Warehouse, van: Truck, packout: BriefcaseBusiness };
const locationOrder = ['warehouse', 'van', 'packout'];
const rank = (type: string) => locationOrder.includes(type) ? locationOrder.indexOf(type) : locationOrder.length;

export const groupSlug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

export function GroupIcon({ name, shelf }: { name: string; shelf?: boolean }) {
  const Icon = shelf ? Layers : icons[name] ?? Grid2X2;
  return <Icon className="size-icon shrink-0 text-brand-ink" aria-hidden />;
}

type GroupProps = Pick<ReturnType<typeof stockView>, 'current' | 'entries'> & { choose: (key: string) => void };

function groupOptions({ current, entries, choose }: GroupProps, menu: boolean) {
  return entries.map(({ key, name, count, extra }, index) => {
    const selected = key === current.key;
    const testId = 'stock-group-' + (key === 'all' ? 'all' : groupSlug(name));
    const content = <>
      <GroupIcon name={name} />
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{name}</span>
      <span className="text-label tabular-nums text-ink-muted">{count}</span>
    </>;
    const divider = extra && !entries[index - 1]?.extra;
    return menu ? (
      <Fragment key={key}>
        {divider && <DropdownMenuSeparator />}
        <DropdownMenuItem data-testid={testId} aria-current={selected ? 'page' : undefined} onSelect={() => choose(key)} className="gap-2">
          {content}{selected && <MenuSelectionMark />}
        </DropdownMenuItem>
      </Fragment>
    ) : (
      <Fragment key={key}>
        {divider && <hr className="my-2 border-border" />}
        <Button surface="index-row" data-testid={testId} aria-pressed={selected} onClick={() => choose(key)}>
          {content}
        </Button>
      </Fragment>
    );
  });
}

export function StockIndex(props: GroupProps) {
  return (
    <nav aria-label="Product groups" className="inventory-index hidden border-r border-border pr-3 @5xl/stock:block">
      <h2 className="flex min-h-control-compact items-center px-2 text-sm font-semibold">Groups</h2>
      {groupOptions(props, false)}
    </nav>
  );
}

type ToolbarProps = GroupProps & {
  locations: Location[];
  location: string;
  onLocation: (id: string) => void;
  van: boolean;
  shelves: boolean;
  onShelves: (shelves: boolean) => void;
  children: ReactNode;
};

export function StockToolbar(props: ToolbarProps) {
  const { locations, location, onLocation, van, shelves, onShelves, current, children } = props;
  const tabs = [{ id: 'all', name: 'All stock', icon: Boxes }, ...locations
    .filter(place => !isProjectsLocation(place.name))
    .sort((a, b) => rank(a.type) - rank(b.type))
    .map(place => ({ id: place.id, name: locationLabel(place.name), icon: places[place.type] ?? MapPin }))];
  return (
    <div data-testid="stock-toolbar" className="sticky top-[var(--shell-header-height)] z-20 flex flex-wrap items-center gap-x-2 border-b border-border bg-background @5xl/stock:flex-nowrap">
      <TabStripNav aria-label="Stock location" activeKey={location}
        className="flex w-full min-w-0 items-center justify-between gap-1 overflow-x-auto @lg/stock:justify-start @lg/stock:gap-3 @5xl/stock:flex-1">
        {tabs.map(({ id, name, icon: Icon }) => (
          <Button key={id} surface="filter-tab" data-testid={'stock-location-' + id}
            aria-current={id === location ? 'page' : undefined} onClick={() => onLocation(id)}
            className="shrink-0">
            <Icon aria-hidden className="hidden size-icon @xs/stock:block" />{name}
          </Button>
        ))}
      </TabStripNav>
      <div className="flex min-w-0 flex-1 items-center gap-1 @5xl/stock:hidden">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button surface="tool" data-testid="stock-mobile-groups" className="min-w-0" aria-label={'Groups, ' + current.name}>
              {current.key === 'all' ? <ListFilter aria-hidden /> : <GroupIcon name={current.name} />}
              <span className="truncate">{current.key === 'all' ? 'Groups' : current.name}</span>
              <ChevronDown aria-hidden className="shrink-0" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-60">
            {groupOptions(props, true)}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {van && (
        <div role="group" aria-label="Group van stock by" className="flex shrink-0 items-center">
          <Button surface="tool" data-testid="stock-view-product" aria-pressed={!shelves} onClick={() => onShelves(false)}>Product</Button>
          <Button surface="tool" data-testid="stock-view-shelf" aria-pressed={shelves} onClick={() => onShelves(true)}>Shelf</Button>
        </div>
      )}
      {children}
    </div>
  );
}
