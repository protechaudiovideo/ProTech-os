import { SearchField } from '@/components/ui/search-field';
import { ChoiceField } from '@/components/ui/choice-field';
import { useState } from 'react';
import { EmptyState } from '@/components/ds/empty-state';
import { Link, useLocation } from 'wouter';
import { useQuery } from '@tanstack/react-query';
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  Ellipsis,
  Folder,
  RefreshCw,
  ScanLine,
  SlidersHorizontal,
} from 'lucide-react';
import { PilotHeader } from '@/shell/PilotHeader';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { LoadError } from '@/components/load-error';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import type { WarehouseBoard, WarehouseTask } from '@shared/fulfillment';
import { productCheckHold } from '@shared/product-checks';
import { useAuth } from '../lib/auth';
import { useInventoryExport } from '../hooks/use-inventory-export';
import { inventoryFetch } from '../lib/queryClient';
import { SerialField } from './serial-field';

const columns = 'md:grid md:grid-cols-[1fr_1fr_1fr_4rem_1rem] md:gap-3';

function taskType(task: WarehouseTask) {
  if (task.stockCheck) return 'Stock';
  return task.action === productCheckHold ? 'Checks' : 'Rooms';
}

export function StagingBoard({
  data,
  error,
  refresh,
}: {
  data?: WarehouseBoard;
  error: unknown;
  refresh: () => void;
}) {
  const { user } = useAuth();
  const exportCSV = useInventoryExport();
  const [, go] = useLocation();
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('All tasks');
  const [sort, setSort] = useState('Due date');
  const [dialog, setDialog] = useState<'scan' | 'project'>();
  const query = search.trim().toLowerCase();
  const tasks = (data?.tasks ?? []).filter(
    (task) =>
      (filter === 'All tasks' || taskType(task) === filter) &&
      [task.project, task.action, task.room, task.item].join(' ').toLowerCase().includes(query),
  );
  if (sort === 'Item') tasks.sort((a, b) => a.item.localeCompare(b.item));
  if (sort === 'Project') tasks.sort((a, b) => a.project.localeCompare(b.project));
  const inventorySearch = !!data && !data.connected;
  const openInventory = () => {
    go('?location=all&q=' + encodeURIComponent(search.trim()));
  };
  return (
    <>
      <PilotHeader
        kind="staging"
        search={
          <div className="relative min-w-0 flex-1">
            <SearchField inToolbar
             value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => {
                if (inventorySearch && e.key === 'Enter') openInventory();
              }}
             label={inventorySearch ? 'Search inventory' : 'Search staging'}
              placeholder={inventorySearch ? 'Search inventory' : 'Search staging'}
              trailingIconInset
            />
            {inventorySearch ? (
              <Button
                aria-label="Open inventory search"
                size="icon"
                variant="ghost"
                className="!absolute right-1 top-1/2 -translate-y-1/2"
                onClick={openInventory}
              >
                <ChevronRight />
              </Button>
            ) : (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label="Sort tasks"
                    className="!absolute right-1 top-1/2 -translate-y-1/2"
                  >
                    <SlidersHorizontal />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuRadioGroup value={sort} onValueChange={setSort}>
                    {['Due date', 'Project', 'Item'].map((value) => (
                      <DropdownMenuRadioItem key={value} value={value}>
                        {value}
                      </DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        }
        action={
          <Button onClick={() => setDialog('scan')}>
            <ScanLine /> Scan
          </Button>
        }
        filters={
          data?.connected && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="sm" className="gap-1 px-1">
                  {filter} <ChevronDown />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuRadioGroup value={filter} onValueChange={setFilter}>
                  {['All tasks', 'Stock', 'Checks', 'Rooms'].map((value) => (
                    <DropdownMenuRadioItem key={value} value={value}>
                      {value}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          )
        }
        more={
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" aria-label="Staging actions">
                <Ellipsis />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {data?.connected && (
                <DropdownMenuItem onSelect={() => setDialog('project')}>
                  <Folder /> Materials list
                </DropdownMenuItem>
              )}
              <DropdownMenuItem onSelect={refresh}>
                <RefreshCw /> Refresh
              </DropdownMenuItem>
              {user?.role === 'admin' && (
                <DropdownMenuItem onSelect={exportCSV} data-testid="action-export-inventory">
                  <Download /> Export inventory CSV
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        }
      />
      <div className="pb-2">
        <Button asChild variant="link" size="inline">
          <Link href="/reservations?view=staging"><ChevronLeft /> Project staging</Link>
        </Button>
      </div>
      {error ? (
        <LoadError label="warehouse tasks" error={error} retry={refresh} />
      ) : !data ? (
        <p role="status">Checking warehouse tasks…</p>
      ) : !data.connected ? (
        <p className="py-4 text-small text-ink-muted">
          The Projects inventory connection is off. An administrator can review it in Projects.
        </p>
      ) : !tasks.length ? (
        query || filter !== 'All tasks' ? (
          <EmptyState density="compact" title="No matching tasks." onClearFilter={() => {
            setSearch('');
            setFilter('All tasks');
          }} />
        ) : (
          <EmptyState density="compact" icon={Folder} title="No warehouse tasks"
            description="Choose an accepted project to assign its first room."
            action={<Button variant="ghost" size="sm" onClick={() => setDialog('project')}>Materials list</Button>} />
        )
      ) : (
        <div className="divide-y divide-line">
          <div className={columns + ' hidden pb-2 text-label text-ink-muted'}>
            <span>Item</span>
            <span>Project and room</span>
            <span>Task</span>
            <span className="text-right">Due</span>
          </div>
          {tasks.map((task, index) => (
            <Link
              key={task.href + index}
              href={'~' + task.href}
              className={
                columns + ' flex items-center gap-2 py-2.5 text-small hover:bg-surface-sunk [overflow-wrap:anywhere]'
              }
            >
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere] md:contents">
                <span className="block text-body-strong">{task.item}</span>
                <span className="block text-ink-muted">
                  {task.project} · {task.room}
                </span>
              </span>
              <span className="max-w-[36%] text-right md:contents">
                <span className="block text-ink-muted md:col-start-4 md:row-start-1">
                  {task.due
                    ? new Date(task.due + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
                    : 'No date'}
                </span>
                <span
                  className={
                    'block md:col-start-3 md:row-start-1 md:text-left ' +
                    (task.stockCheck && task.stockCheck.status !== 'available' ? 'text-warn' : 'text-brand')
                  }
                >
                  {task.action}
                </span>
              </span>
              <ChevronRight className="size-4 text-ink-muted" />
            </Link>
          ))}
        </div>
      )}
      <Dialog
        open={!!dialog}
        onOpenChange={(open) => {
          if (!open) setDialog(undefined);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{dialog === 'project' ? 'Materials list' : 'Scan inventory'}</DialogTitle>
          </DialogHeader>
          {dialog === 'project' ? (
            <ChoiceField
              aria-label="Materials list"
              className="w-full"
              value=""
              onChange={(e) => {
                if (e.target.value) go('/staging?projectId=' + encodeURIComponent(e.target.value));
              }}
            >
              <option value="">Choose a project</option>
              {data?.projects.map((p) => (
                <option value={p.projectId} key={p.projectId}>
                  {p.name}
                  {p.date && ' · ' + p.date}
                </option>
              ))}
            </ChoiceField>
          ) : (
            dialog === 'scan' && <StockLookup />
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

// A scan only looks up the stock location. Staging never adjusts quantities from a barcode.
function StockLookup() {
  const [code, setCode] = useState('');
  const lookup = useQuery({
    queryKey: ['/api/items/barcode', code],
    enabled: !!code,
    retry: false,
    gcTime: 0,
    queryFn: async ({ signal }) => {
      const res = await inventoryFetch('/api/items/barcode/' + encodeURIComponent(code), { signal });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error('Inventory lookup failed');
      return res.json() as Promise<{
        item: { name: string };
        location?: { name: string };
        folder?: { name: string };
      }>;
    },
  });
  return (
    <form
      className="grid gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        const input = String(new FormData(e.currentTarget).get('barcode')).trim();
        if (code === input && code) void lookup.refetch();
        else setCode(input);
      }}
    >
      <SerialField barcode onBarcode={setCode} />
      {code && (
        <p role="status" className="text-small [overflow-wrap:anywhere]">
          {lookup.isError
            ? 'Couldn’t search inventory. Try again.'
            : lookup.isPending
              ? 'Looking up barcode…'
              : lookup.data
                ? [lookup.data.item.name, lookup.data.location?.name, lookup.data.folder?.name]
                    .filter(Boolean)
                    .join(' · ')
                : 'No item with this barcode.'}
        </p>
      )}
      <Button type="submit">Look up barcode</Button>
    </form>
  );
}
