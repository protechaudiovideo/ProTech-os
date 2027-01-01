import { Fragment, type ReactNode } from 'react';
import { Link } from 'wouter';
import { Boxes, Cable, ChevronDown, CircleHelp, Drill, EthernetPort, Grid2X2, HardDrive,
  Inbox, Layers, Lightbulb, ListFilter, FolderKanban, Monitor, Package, Plug, Projector, Radio,
  RotateCcw, ShieldCheck, Speaker, Tag, BriefcaseBusiness, Truck, Warehouse, Zap, type LucideIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { MenuSelectionMark } from '@/components/ui/menu-selection-mark';
import { TabStripNav } from '@/components/page-chrome';
import type { Location } from '@shared/schema/inventory';
import { locationLabel, type stockView } from '../../lib/stock-view';

const icons: Record<string, LucideIcon> = {
  'All items': Boxes, Audio: Speaker, Video: Monitor, Networking: HardDrive, Lighting: Lightbulb,
  Control: Radio, 'Security & access': ShieldCheck, 'Mounts & racks': Projector, Cables: Cable,
  'Bulk wire': Layers, Connectors: Plug, 'Plates & boxes': EthernetPort,
  Power: Zap, 'Install supplies': Drill, 'Needs review': CircleHelp,
  Incoming: Inbox, Selling: Tag, Returns: RotateCcw, Projects: Package,
};
const places = [
  { key: 'warehouse', name: 'Warehouse', icon: Warehouse },
  { key: 'van', name: 'Van', icon: Truck },
  { key: 'packout', name: 'Packout', icon: BriefcaseBusiness },
] as const;

// The tab names are stable. Stock queries and edits still refer to the actual
// location ID, including when a company has multiple locations of one type.
export function stockLocation(locations: Location[], key: string) {
  const tab = places.find(place => place.key === key);
  if (!tab) return locations.find(place => place.id === key);
  const matches = locations.filter(place => place.type === key);
  return matches.find(place => locationLabel(place.name) === tab.name) ?? matches[0];
}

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

type TabProps = { active: 'projects'; locations?: never; onLocation?: never } |
  { active: string; locations: Location[]; onLocation: (id: string) => void };

export function StockLocationTabs({ active, locations, onLocation }: TabProps) {
  return (
    <TabStripNav aria-label="Stock location" activeKey={active}
      className="flex w-full min-w-0 items-center justify-between gap-1 overflow-x-auto @lg/stock:justify-start @lg/stock:gap-3 @5xl/stock:flex-1">
      {places.map(({ key, name, icon: Icon }) => {
        const place = locations && stockLocation(locations, key);
        const label = <><Icon aria-hidden className="hidden size-icon @xs/stock:block" />{name}</>;
        return onLocation ? (
          <Button key={key} surface="filter-tab" data-testid={'stock-location-' + (place?.id ?? key)}
            aria-current={active === (place?.id ?? key) ? 'page' : undefined}
            disabled={!place} onClick={() => place && onLocation(place.id)} className="shrink-0">
            {label}
          </Button>
        ) : (
          <Button key={key} surface="filter-tab" asChild className="shrink-0">
            <Link href={'?location=' + key} data-testid={'stock-location-' + key}>{label}</Link>
          </Button>
        );
      })}
      <Button surface="filter-tab" asChild className="shrink-0">
        <Link href="/reservations" data-testid="stock-location-projects" aria-current={active === 'projects' ? 'page' : undefined}>
          <FolderKanban aria-hidden className="hidden size-icon @xs/stock:block" />Projects
        </Link>
      </Button>
    </TabStripNav>
  );
}

export function StockToolbar(props: ToolbarProps) {
  const { locations, location, onLocation, van, shelves, onShelves, current, children } = props;
  return (
    <div data-testid="stock-toolbar" className="sticky top-[var(--shell-header-height)] z-20 flex flex-wrap items-center gap-x-2 border-b border-border bg-background @5xl/stock:flex-nowrap">
      <StockLocationTabs active={location} locations={locations} onLocation={onLocation} />
      <div className="flex min-w-0 flex-1 items-center gap-1 @5xl/stock:hidden">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button surface="tool" data-testid="stock-mobile-groups" className="min-w-0" aria-label={'Groups, ' + current.name}>
              {current.key === 'all' ? <ListFilter aria-hidden /> : <GroupIcon name={current.name} />}
              <span className={van ? 'hidden truncate @xs/stock:inline' : 'truncate'}>
                {current.key === 'all' ? 'Groups' : current.name}
              </span>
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
      <Button surface="tool" data-testid="stock-location-all" aria-label="All locations" title="All locations" aria-pressed={location === 'all'}
        className="shrink-0" onClick={() => onLocation('all')}>
        <Boxes aria-hidden />
        <span className={van ? 'hidden @lg/stock:inline' : ''}>All locations</span>
      </Button>
      {children}
    </div>
  );
}
