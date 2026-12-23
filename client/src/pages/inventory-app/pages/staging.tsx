import { useState, useEffect, useId, type FormEvent } from 'react';
import { Link, useLocation, useSearch } from 'wouter';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ScanLine, ArrowLeft, Boxes, ChevronRight, PackageCheck, Plus, Truck } from 'lucide-react';
import { PageHeader } from '@/components/page-chrome';
import { LoadError } from '@/components/load-error';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { get, post } from '@/lib/api';
import { useToast } from '@/hooks/use-toast';
import { productCheckHold } from '@shared/product-checks';
import { canCheck, hasOpenCheck, ProductCheckDialog, ProductCheckNotice, type CheckEdit } from './product-check';
import {
  isUsable,
  phaseLabel,
  phases,
  warehouseAction,
  type CustodyLot,
  type WarehouseBoard,
  type StockCheck,
  type RoomRequirement,
  type WarehouseAction,
  type WarehouseItem,
} from '@shared/fulfillment';

const path = '/api/inventory/staging';
const heldActions = new Set<WarehouseAction>(['reserve', 'pull', 'inspect', 'bench', 'stage', 'load', 'install']);
const select = 'h-9 w-full min-w-0 rounded-lg border border-input bg-background px-3 text-base sm:text-sm';
const section = 'divide-y divide-border overflow-hidden rounded-xl bg-card ring-1 ring-line/70';
const shortDate = (date: string | null) =>
  date ? new Date(date + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : 'No date';
const titles: Record<WarehouseAction, string> = {
  plan: 'Assign room',
  archive: 'Remove allocation',
  reserve: 'Reserve stock',
  pickup: 'Pick up',
  checkin: 'Check in',
  receive: 'Receive',
  pull: 'Pull stock',
  inspect: 'Inspect',
  bench: 'Bench test',
  stage: 'Stage bin',
  load: 'Load van',
  install: 'Record installation',
  split: 'Split quantity',
  release: 'Release reservation',
  restock: 'Restock',
  damage: 'Report damage',
  return: 'Return to vendor',
  credit: 'Confirm vendor credit',
  cleanup: 'Confirm cleanup',
  transfer: 'Transfer custody',
};
interface Edit {
  action: WarehouseAction;
  item: WarehouseItem;
  room?: RoomRequirement;
  lot?: CustodyLot;
}
type Open = (edit: Edit) => void;
function actions(lot: CustodyLot, room: RoomRequirement, canCredit: boolean, canInstall: boolean): WarehouseAction[] {
  const options: WarehouseAction[] = [];
  const state = lot.state;
  if (state === 'reserved') {
    if (!lot.pullHold) options.push('pull');
    options.push('release');
  }
  if (state === 'picked_up') options.push('checkin');
  if (state === 'received') options.push('inspect');
  if (state === 'usable') {
    if (lot.benchPassed === false || (room.benchRequired && !lot.benchPassed)) options.push('bench');
    else options.push('stage', 'bench');
  }
  if (state === 'staged') options.push('load');
  if (state === 'loaded' && canInstall) options.push('install');
  if (state === 'installed' && canInstall) options.push('damage');
  if (['reserved', 'picked_up', 'received', 'usable', 'staged', 'loaded'].includes(state) && lot.quantity > 1)
    options.push('split');
  if (['picked_up', 'received', 'usable', 'staged', 'loaded', 'damaged'].includes(state)) {
    options.push('transfer');
    if (state !== 'damaged') options.push('damage');
    if (isUsable(state) && lot.benchPassed !== false) options.push('restock');
    options.push('return');
  }
  if (canCredit && lot.creditPending) options.push('credit');
  if (['installed', 'returned', 'restocked'].includes(state) && !lot.cleanupDone) options.push('cleanup');
  return state === 'installed' ? options.reverse() : options;
}

function stockGuidance(check: StockCheck) {
  switch (check.status) {
    case 'no_match':
      return 'No matching stock. Check the exact part and quantity in Inventory. Correct the label or barcode only if the parts are identical.';
    case 'conflict':
      return 'Stock details conflict. Check the exact part and model in Inventory before reserving.';
    case 'unavailable':
      return 'No matching units are free. Check the count and other reservations in Inventory.';
    case 'partial':
      return `Only ${check.available} of ${check.needed} available. Verify the part and check the remaining quantity in Inventory.`;
    case 'available':
      return `${check.available} available now. Verify the part, then reserve ${check.needed}. Stock is shared until reserved.`;
  }
}

export default function StagingPage() {
  const params = new URLSearchParams(useSearch());
  const projectId = params.get('projectId') ?? '';
  const itemId = params.get('itemId');
  const [, go] = useLocation();
  const [filter, setFilter] = useState('');
  const [editing, setEditing] = useState<Edit>();
  const [checking, setChecking] = useState<CheckEdit>();
  const cache = useQueryClient();
  const url = path + (projectId ? '?projectId=' + encodeURIComponent(projectId) : '');
  const { data, error, refetch } = useQuery({
    queryKey: [path, projectId],
    queryFn: () => get<WarehouseBoard>(url),
    staleTime: 0,
    gcTime: 0,
  });
  const close = () => setEditing(undefined);
  const back = projectId ? '/staging' : '/reservations';
  if (error && (!checking || !data))
    return (
      <div className="p-4">
        <Link className="text-sm text-primary" href={back}>
          Back to inventory
        </Link>
        <LoadError label="room allocations" error={error} retry={() => void refetch()} />
      </div>
    );
  if (!data)
    return (
      <p role="status" className="p-4 text-sm text-muted-foreground">
        Checking warehouse tasks…
      </p>
    );
  const rows = data.items
    .filter((item) => !itemId || item.itemId === itemId)
    .filter((item) =>
      [item.item, item.model, item.room, ...item.rooms.map((r) => r.room)]
        .join(' ')
        .toLowerCase()
        .includes(filter.trim().toLowerCase()),
    );
  const lots = data.items.flatMap((i) => i.rooms).flatMap((r) => r.lots);
  const count = (state: string) => lots.filter((l) => l.state === state).reduce((n, l) => n + l.quantity, 0);
  return (
    <div className="mx-auto w-full min-w-0 max-w-3xl space-y-3 px-4 pb-28 pt-2 text-sm [overflow-wrap:anywhere] lg:px-6">
      <Link href={back} className="inline-flex min-h-9 items-center gap-1 text-primary">
        <ArrowLeft className="size-4" />
        {projectId ? 'Warehouse tasks' : 'Project reservations'}
      </Link>
      <PageHeader
        title={data.project ?? 'Receiving and staging'}
        description={
          data.project
            ? 'Track each room from delivery to checkout.'
            : 'NextFab · Stock checks, pickups, inspections and bins for the crew.'
        }
        className="mb-4"
        stats={
          data.project
            ? [
                { value: count('received'), label: 'To inspect' },
                { value: count('staged'), label: 'Staged' },
                { value: count('loaded'), label: 'Loaded' },
              ]
            : undefined
        }
      />
      {!data.connected ? (
        <p className="rounded-xl bg-card p-4">
          The Projects inventory connection is off. An administrator can review it in Projects.
        </p>
      ) : (
        <>
          <div className="grid min-w-0 gap-1.5">
            <Label htmlFor="staging-project">Materials list</Label>
            <select
              className={select}
              id="staging-project"
              value={projectId}
              onChange={(e) => {
                setFilter('');
                go(e.target.value ? '/staging?projectId=' + encodeURIComponent(e.target.value) : '/staging');
              }}
            >
              <option value="">All warehouse tasks</option>
              {data.projects.map((p) => (
                <option value={p.projectId} key={p.projectId}>
                  {p.name} · {shortDate(p.date)}
                </option>
              ))}
            </select>
          </div>
          {!projectId ? (
            <div className={section}>
              {data.tasks.length === 0 && (
                <p className="p-4 text-muted-foreground">
                  Choose an accepted project to assign its first room. Stock checks and receiving tasks appear
                  here.
                </p>
              )}
              {data.tasks.map((task, i) => (
                <Link
                  key={i}
                  href={'~' + task.href}
                  className="flex min-h-14 items-center gap-3 px-4 py-3 hover:bg-muted/50"
                >
                  {task.stockCheck ? (
                    <Boxes
                      className={
                        task.stockCheck.status === 'available'
                          ? 'size-5 shrink-0 text-primary'
                          : 'size-5 shrink-0 text-warn'
                      }
                    />
                  ) : (
                    <PackageCheck className="size-5 shrink-0 text-primary" />
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium">{task.action}</span>
                    <span className="text-muted-foreground">
                      {task.project} · {task.room} · {task.item}
                    </span>
                  </span>
                  <span className="shrink-0 text-xs text-muted-foreground">{shortDate(task.due)}</span>
                  <ChevronRight className="size-4 shrink-0" />
                </Link>
              ))}
            </div>
          ) : (
            <>
              {!data.canEdit && (
                <p className="text-muted-foreground">
                  {!data.canVerifyCheck && !data.canDismissCheck && 'View only. '}An inventory editor can record custody.
                </p>
              )}
              {itemId ? (
                <Link
                  className="inline-flex min-h-9 items-center text-primary"
                  href={'/staging?projectId=' + encodeURIComponent(projectId)}
                >
                  Show all equipment
                </Link>
              ) : (
                data.items.length > 4 && (
                  <div className="grid gap-1.5">
                    <Label htmlFor="staging-filter">Find a room or item</Label>
                    <Input
                      type="search"
                      value={filter}
                      id="staging-filter"
                      onChange={(e) => setFilter(e.target.value)}
                    />
                  </div>
                )
              )}
              {rows.length === 0 && (
                <p className="p-4 text-muted-foreground">
                  {filter ? 'No matching room or item.' : 'No current equipment on this list.'}
                </p>
              )}
              {rows.map((item) => (
                <article key={item.itemId} className={section}>
                  <div className="space-y-2 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0">
                        <h2 className="text-base font-semibold">
                          {item.quantity} × {item.item}
                        </h2>
                        <p className="text-muted-foreground">
                          {[item.model, item.room, item.unassigned > 0 ? item.unassigned + ' to assign' : 'Allocated']
                            .filter(Boolean)
                            .join(' · ')}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-1">
                        {canCheck('flag', data, item) && (
                          <Button size="sm" variant="ghost" onClick={() => setChecking({ item, action: 'flag' })}>
                            Flag discrepancy
                          </Button>
                        )}
                        {data.canEdit && item.unassigned > 0 && (
                          <Button size="sm" variant="outline" onClick={() => setEditing({ action: 'plan', item })}>
                            <Plus />
                            Assign room
                          </Button>
                        )}
                      </div>
                    </div>
                    <ProductCheckNotice item={item} board={data} open={setChecking} />
                    {item.hold && !(hasOpenCheck(item) && item.hold === productCheckHold) && (
                      <p className="text-sm text-warn">{item.hold}</p>
                    )}
                    {item.stockCheck && !hasOpenCheck(item) ? (
                      <p
                        className={item.stockCheck.status === 'available' ? 'text-muted-foreground' : 'text-warn'}
                      >
                        <span className="font-medium">{item.inventoryOnly ? 'Stock only. ' : 'Warehouse stock. '}</span>
                        {stockGuidance(item.stockCheck)}
                      </p>
                    ) : (
                      !!item.stock.length && (
                        <p className="flex items-center gap-1.5 text-muted-foreground">
                          <Boxes className="size-4 shrink-0" />
                          {item.stock.reduce((n, s) => n + s.available, 0)} available in stock
                        </p>
                      )
                    )}
                    {!!item.countedElsewhere && (
                      <p className="text-muted-foreground">
                        {item.countedElsewhere} already counted for other lines on this list. This estimate does not reserve stock.
                      </p>
                    )}
                    {item.orders.map((o) => (
                      <p key={o.id} className="text-muted-foreground">
                        Order {o.number} · {o.received} received{!hasOpenCheck(item) && ' to inspect'} ·{' '}
                        {Math.max(0, o.pending - o.received)} outstanding
                      </p>
                    ))}
                  </div>
                  {item.rooms.map((room) => (
                    <Room key={room.id} board={data} room={room} item={item} open={setEditing} />
                  ))}
                  {item.history.length > 0 && (
                    <details className="px-4">
                      <summary className="cursor-pointer py-3 font-medium">
                        Custody history ({item.history.length})
                      </summary>
                      <ul className="space-y-3 pb-4">
                        {item.history.map((e) => (
                          <li key={e.id}>
                            <span className="font-medium">{titles[e.action as WarehouseAction] ?? e.action}</span> ·{' '}
                            {e.actor}
                            <span className="block text-xs text-muted-foreground">
                              {[e.quantity + ' × ' + e.room, e.holder].filter(Boolean).join(' · ')}
                            </span>
                            <span className="block text-xs text-muted-foreground">
                              {new Date(e.at).toLocaleString('en-US')}
                              {e.proof ? ' · ' + e.proof : ''}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                </article>
              ))}
            </>
          )}
        </>
      )}
      {checking && (
        <ProductCheckDialog edit={checking} board={data} path={path} close={() => setChecking(undefined)} />
      )}
      {editing && (
        <EditDialog
          edit={editing}
          board={data}
          close={close}
          saved={async () => {
            close();
            await cache.invalidateQueries({ queryKey: [path] });
            void cache.invalidateQueries({ queryKey: ['/api/reservation-overview'] });
            void cache.invalidateQueries({ queryKey: ['/api/items/search'] });
          }}
        />
      )}
    </div>
  );
}

function Room({
  board,
  item,
  room,
  open,
}: {
  board: WarehouseBoard;
  item: WarehouseItem;
  room: RoomRequirement;
  open: Open;
}) {
  const choose = (action: WarehouseAction, lot?: CustodyLot) => open({ action, item, room, lot });
  const held = hasOpenCheck(item);
  return (
    <section className="space-y-3 p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="font-semibold">
            {room.room} · {phaseLabel(room.phase)}
          </h3>
          <p>
            {room.quantity} assigned · {room.remaining} still needed
          </p>
          <p className="text-xs text-muted-foreground">
            Visit {shortDate(room.installDate)} · Order by {shortDate(room.orderBy)}
            {room.benchRequired ? ' · Bench test required' : ''}
          </p>
        </div>
        {board.canEdit && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="sm">
                Room options
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => choose('plan')}>Edit allocation</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => choose('archive')}>Remove allocation</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
      {room.hold && !(held && room.hold === productCheckHold) && <p className="text-warn">{room.hold}</p>}
      {room.returnRisk && !!room.remaining && <p className="text-warn">The return window may end before the visit.</p>}
      {room.courier ? (
        <p className="flex items-start gap-2">
          <Truck className="size-4 shrink-0" />
          Due on site {shortDate(room.courier.eta)} · {room.courier.receiver} will receive it. Fallback ·{' '}
          {room.courier.fallback}
        </p>
      ) : (
        room.eta && <p>Expected {shortDate(room.eta)}</p>
      )}
      {room.remaining > 0 && board.canEdit && (
        <div className="flex flex-wrap gap-2">
          {!held && item.stock.some((s) => s.available > 0) && (
            <Button size="sm" variant="outline" onClick={() => choose('reserve')}>
              Reserve stock
            </Button>
          )}
          <Button size="sm" variant="outline" onClick={() => choose('pickup')}>
            Pick up
          </Button>
          <Button size="sm" onClick={() => choose('receive')}>
            Receive
          </Button>
        </div>
      )}
      {room.lots.map((l) => {
        const [first, ...more] = actions(l, room, board.canCredit, board.canInstall)
          .filter((action) => !held || !heldActions.has(action));
        return (
          <div key={l.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-surface-sunk p-3">
            <div className="min-w-0 flex-1 basis-48">
              <p className="font-medium">
                {l.quantity} {l.state.replaceAll('_', ' ')}
                {l.serial ? ' · ' + l.serial : ''}
              </p>
              <p className="text-xs text-muted-foreground">
                {[
                  l.bin ? 'Bin ' + l.bin : null,
                  l.van,
                  l.holder,
                  l.keepBox ? 'Keep packaging' : null,
                  l.replacesId ? 'Replacement' : null,
                  l.cleanupDone ? 'Cleaned up' : null,
                  l.benchPassed ? 'Bench passed' : l.benchPassed === false ? 'Test failed' : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
              {l.pullHold && !(held && l.pullHold === productCheckHold) && (
                <p className="mt-1 text-warn">{l.pullHold}</p>
              )}
              {l.creditPending && <p className="text-xs text-warn">Vendor credit pending</p>}
            </div>
            {board.canEdit && first && (
              <div className="flex flex-wrap items-center gap-1">
                <Button size="sm" variant="outline" onClick={() => choose(first, l)}>
                  {titles[first]}
                </Button>
                {!!more.length && (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button variant="ghost" size="sm" aria-label={'More actions for ' + (l.serial ?? l.state)}>
                        More
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      {more.map((a) => (
                        <DropdownMenuItem key={a} onSelect={() => choose(a, l)}>
                          {titles[a]}
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
              </div>
            )}
          </div>
        );
      })}
    </section>
  );
}

function EditDialog({
  edit,
  board,
  close,
  saved,
}: {
  edit: Edit;
  board: WarehouseBoard;
  close: () => void;
  saved: () => Promise<void>;
}) {
  const { action, item, room, lot } = edit;
  const [eventId] = useState(() => crypto.randomUUID());
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [courier, setCourier] = useState(!!room?.courier);
  const [qty, setQty] = useState(String(action === 'plan' ? (room?.quantity ?? item.unassigned) : 1));
  const [visit, setVisit] = useState(room?.visitId ?? '');
  const { toast } = useToast();
  const title = action === 'plan' && room ? 'Edit allocation' : titles[action];
  const visits = board.visits.filter((v) => v.itemIds.includes(item.itemId));
  const selectedVisit = visits.find((v) => v.visitId === visit);
  const stocks = item.stock.filter((s) => action === 'restock' || s.available > 0);
  const proofs = !['plan', 'reserve', 'stage', 'load', 'split'].includes(action);
  const permitted =
    room?.lots.filter(
      (l) =>
        ['damaged', 'returned'].includes(l.state) &&
        room.lots.filter((n) => n.replacesId === l.id).reduce((n, c) => n + c.quantity, 0) < l.quantity,
    ) ?? [];
  const save = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (pending) return;
    const form = new FormData(e.currentTarget);
    const str = (name: string) => String(form.get(name) ?? '').trim();
    const values: Record<string, unknown> = { action };
    if (lot) Object.assign(values, { custodyId: lot.id, revision: lot.revision });
    if (room) {
      const target = { requirementId: room.id, revision: room.revision };
      if (action === 'plan') values.existing = target;
      else if (!lot) Object.assign(values, target);
    }
    if (action === 'plan')
      Object.assign(values, {
        itemId: item.itemId,
        room: selectedVisit?.room ?? str('room'),
        phase: selectedVisit?.phase ?? str('phase'),
        visitId: visit || null,
        benchRequired: form.has('benchRequired'),
        leadDays: Number(str('leadDays')),
        shippingDays: Number(str('shippingDays')),
        testDays: Number(str('testDays')),
        stagingDays: Number(str('stagingDays')),
        returnDays: Number(str('returnDays')) || null,
        eta: str('eta') || null,
        courier: courier ? { eta: str('eta'), receiver: str('receiver'), fallback: str('fallback') } : null,
      });
    if (['reserve', 'pickup', 'receive', 'plan', 'split'].includes(action)) values.quantity = Number(qty);
    if (['pickup', 'receive', 'inspect'].includes(action)) values.keepBox = form.has('keepBox');
    if (action === 'bench') values.passed = str('result') === 'passed';
    if (str('source')) values[str('source').startsWith('r-') ? 'replacesId' : 'orderLineId'] = str('source').slice(2);
    for (const field of ['proof', 'holder', 'inventoryId', 'serial', 'van', 'bin'])
      if (str(field)) values[field] = str(field);
    const parsed = warehouseAction.safeParse(values);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'Check the details.');
      return;
    }
    setPending(true);
    setError('');
    try {
      await post(path, { eventId, change: parsed.data });
      toast({ title: 'Saved', description: item.item + ' · ' + title });
      await saved();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the action. Try again.');
      setPending(false);
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) close();
      }}
    >
      <DialogContent className="max-h-[90dvh] max-w-lg overflow-y-auto [overflow-wrap:anywhere]">
        <DialogHeader className="pr-8">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {item.item}
            {room ? ' · ' + room.room + ' · ' + phaseLabel(room.phase) : ''}
            {lot ? ' · ' + lot.quantity + ' ' + lot.state : ''}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={save} className="grid min-w-0 gap-2 text-sm">
          {action === 'plan' && (
            <>
              {!!visits.length && (
                <label className="grid min-w-0 gap-1.5">
                  Visit
                  <select name="visit" value={visit} className={select} onChange={(e) => setVisit(e.target.value)}>
                    <option value="">Use the project date</option>
                    {visits.map((v) => (
                      <option key={v.visitId} value={v.visitId}>
                        {shortDate(v.visitDate)} · {v.room} · {phaseLabel(v.phase)}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {!selectedVisit && (
                <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
                  <label className="grid min-w-0 gap-1.5">
                    Room
                    <Input required name="room" defaultValue={room?.room ?? item.room ?? ''} maxLength={180} />
                  </label>
                  <label className="grid min-w-0 gap-1.5">
                    Phase
                    <select name="phase" className={select} defaultValue={room?.phase ?? 'install'}>
                      {phases.map((p) => (
                        <option key={p} value={p}>
                          {phaseLabel(p)}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              )}
            </>
          )}
          {['reserve', 'restock'].includes(action) && (
            <label className="grid min-w-0 gap-1.5">
              Stock location
              <select name="inventoryId" className={select} required>
                {stocks.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.location} · {s.folder} · {s.available} free
                  </option>
                ))}
              </select>
              {!stocks.length && <span>No matching stock row. Create the matching item in Inventory first.</span>}
            </label>
          )}
          {['pickup', 'receive'].includes(action) && (!!item.orders.length || !!permitted.length) && (
            <label className="grid gap-1.5">
              Source
              <select className={select} name="source" required={!!item.orders.length}>
                <option value="">{item.orders.length ? 'Choose a delivery' : 'External delivery'}</option>
                {item.orders
                  .filter((o) => o.pending > 0)
                  .map((o) => (
                    <option key={o.id} value={'o-' + o.id}>
                      Order {o.number} · {o.pending} remaining
                    </option>
                  ))}
                {permitted.map((l) => (
                  <option key={l.id} value={'r-' + l.id}>
                    Replacement for {l.serial ?? l.reference ?? l.state}
                  </option>
                ))}
              </select>
            </label>
          )}
          {['reserve', 'pickup', 'receive', 'plan', 'split'].includes(action) && (
            <label className="grid gap-1.5">
              Quantity
              <Input
                type="number"
                min="1"
                required
                value={qty}
                onChange={(e) => setQty(e.target.value)}
                max={
                  action === 'plan'
                    ? item.unassigned + (room?.quantity ?? 0)
                    : action === 'split'
                      ? lot!.quantity - 1
                      : room?.remaining
                }
              />
            </label>
          )}
          {action === 'plan' && (
            <>
              <label className="flex min-h-10 items-center gap-2">
                <input name="benchRequired" type="checkbox" defaultChecked={room?.benchRequired} />
                Bench test required before staging
              </label>
              <details open={!!room?.courier}>
                <summary className="cursor-pointer py-2 font-medium">Delivery and preparation</summary>
                <div className="grid min-w-0 gap-3 pt-1">
                  <label className="grid min-w-0 gap-1.5">
                    Expected arrival
                    <Input
                      name="eta"
                      type="date"
                      required={courier}
                      defaultValue={room?.courier?.eta ?? room?.eta ?? ''}
                    />
                  </label>
                  <label className="flex items-center gap-2">
                    <input type="checkbox" checked={courier} onChange={(e) => setCourier(e.target.checked)} />
                    Confirmed courier to site
                  </label>
                  {courier && (
                    <>
                      <label>
                        Receiver
                        <Input name="receiver" required defaultValue={room?.courier?.receiver} />
                      </label>
                      <label>
                        Fallback plan
                        <Input name="fallback" required defaultValue={room?.courier?.fallback} />
                      </label>
                    </>
                  )}
                  <div className="grid grid-cols-2 gap-3">
                    {(
                      [
                        ['leadDays', 'Supplier lead time'],
                        ['shippingDays', 'Shipping'],
                        ['testDays', 'Testing'],
                        ['stagingDays', 'Staging'],
                        ['returnDays', 'Return window'],
                      ] as const
                    ).map(([key, label]) => (
                      <label key={key} className="grid min-w-0 gap-1">
                        {label} (days)
                        <Input
                          name={key}
                          type="number"
                          min={key === 'returnDays' ? 1 : 0}
                          max={730}
                          defaultValue={room?.[key] ?? (key === 'returnDays' ? '' : 0)}
                        />
                      </label>
                    ))}
                  </div>
                </div>
              </details>
            </>
          )}
          {action === 'stage' && (
            <label>
              Bin label
              <Input required name="bin" maxLength={100} />
            </label>
          )}
          {action === 'load' && (
            <label>
              Van
              <Input required name="van" maxLength={100} />
            </label>
          )}
          {['pickup', 'checkin', 'receive', 'pull', 'transfer', 'load', 'stage', 'damage'].includes(action) && (
            <label>
              Person or location holding the equipment
              <Input required name="holder" maxLength={100} />
            </label>
          )}
          {['pickup', 'receive', 'pull', 'inspect'].includes(action) &&
            (lot?.quantity ?? Number(qty)) === 1 &&
            !lot?.serial && <SerialField />}
          {['pickup', 'receive', 'inspect'].includes(action) && (
            <label className="flex min-h-10 items-center gap-2">
              <input name="keepBox" type="checkbox" defaultChecked={lot?.keepBox ?? true} />
              Keep packaging for returns
            </label>
          )}
          {action === 'bench' && (
            <label>
              Test result
              <select className={select} name="result" required defaultValue="">
                <option value="">Choose a result</option>
                <option value="passed">Passed</option>
                <option value="failed">Failed</option>
              </select>
            </label>
          )}
          {proofs && (
            <label className="grid gap-1.5">
              {action === 'bench' ? 'Configuration and observed result' : 'Evidence or reference'}
              <Textarea name="proof" rows={2} maxLength={500} required />
            </label>
          )}
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={close} disabled={pending}>
              Cancel
            </Button>
            <Button type="submit" disabled={pending}>
              {pending ? 'Saving…' : title}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function SerialField() {
  const id = useId().replace(/[^a-zA-Z0-9]/g, '');
  const [active, setActive] = useState(false);
  const [serial, setSerial] = useState('');
  const [warning, setWarning] = useState('');
  useEffect(() => {
    if (!active) return;
    let closed = false;
    let reader: import('html5-qrcode').Html5Qrcode | undefined;
    async function stop() {
      if (reader?.isScanning) await reader.stop().catch(() => undefined);
    }
    async function start() {
      try {
        const { Html5Qrcode } = await import('html5-qrcode');
        if (closed) return;
        reader = new Html5Qrcode('camera-' + id, { verbose: false });
        await reader.start(
          { facingMode: 'environment' },
          { fps: 8 },
          (value) => {
            if (closed) return;
            const code = value.trim();
            if (!code || code.length > 120 || !/^[a-zA-Z0-9][a-zA-Z0-9_.:/ -]*$/.test(code)) {
              setWarning('Use the printed serial number on the unit.');
            } else {
              setSerial(code);
              setWarning('Check the scanned number against the label before saving.');
            }
            setActive(false);
          },
          () => undefined,
        );
        if (closed) await stop();
      } catch {
        if (!closed) {
          setWarning('Camera unavailable. Type the serial number or use a handheld scanner.');
          setActive(false);
        }
      }
    }
    void start();
    return () => {
      closed = true;
      void stop();
    };
  }, [active, id]);
  return (
    <div className="grid min-w-0 gap-1.5">
      <Label htmlFor={'serial-' + id}>Serial number, if present</Label>
      <div className="flex items-center gap-2">
        <Input
          id={'serial-' + id}
          name="serial"
          value={serial}
          onChange={(e) => setSerial(e.target.value)}
          autoComplete="off"
          maxLength={120}
        />
        <Button
          variant="outline"
          type="button"
          onClick={() => {
            setWarning('');
            setActive(!active);
          }}
        >
          <ScanLine />
          {active ? 'Stop' : 'Scan'}
        </Button>
      </div>
      <div id={'camera-' + id} hidden={!active} className="min-w-0 overflow-hidden rounded-lg" />
      {warning && (
        <p role="status" className="text-xs text-muted-foreground">
          {warning}
        </p>
      )}
    </div>
  );
}
