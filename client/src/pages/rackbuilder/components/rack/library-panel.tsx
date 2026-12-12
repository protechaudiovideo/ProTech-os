import { useMemo, useState } from 'react';
import { useDraggable } from '@dnd-kit/core';
import { useQueryClient } from '@tanstack/react-query';
import { BadgeCheck, GripVertical, Plus, RotateCcw, Search, ShieldAlert, Star, X } from 'lucide-react';
import { getListDevicesQueryKey, useAddFavorite, useRemoveFavorite, type Device } from '@/pages/rackbuilder/api';
import { useToast } from '@/hooks/use-toast';
import { categoryBucket } from '@/pages/rackbuilder/lib/rack/library';
import { cn } from '@/lib/utils';

interface Props {
  devices: Device[] | undefined;
  isLoading: boolean;
  isError: boolean;
  onRetry: () => void;
  armedId: string | null;
  onArm: (id: string | null) => void;
  onCreate?: () => void;
  onEdit?: (device: Device) => void;
}

export function LibraryPanel({ devices, isLoading, isError, onRetry, armedId, onArm, onCreate, onEdit }: Props) {
  const [q, setQ] = useState('');
  const [cat, setCat] = useState<string>('all');
  const [favOnly, setFavOnly] = useState(false);
  const all = useMemo(() => devices ?? [], [devices]);
  const cats = useMemo(() => Array.from(new Set(all.map((d) => d.category))).sort((a, b) => a.localeCompare(b)), [all]);
  const groups = useMemo(() => {
    const t = q.trim().toLowerCase();
    const list = all.filter((d) => {
      if (favOnly && !d.favorite) return false;
      if (cat !== 'all' && d.category !== cat) return false;
      if (!t) return true;
      return `${d.manufacturer} ${d.model} ${d.category} ${d.ru ?? ''}u ${(d.aliases ?? []).join(' ')}`.toLowerCase().includes(t);
    });
    const byCat = new Map<string, Device[]>();
    for (const d of list) byCat.set(d.category, [...(byCat.get(d.category) ?? []), d]);
    return Array.from(byCat.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([c, items]) => ({ c, items: items.sort((a, b) => Number(b.favorite) - Number(a.favorite) || a.model.localeCompare(b.model)) }));
  }, [all, q, cat, favOnly]);

  return (
    <aside className="w-[272px] shrink-0 flex flex-col border-r bg-sidebar panel-in-left min-h-0" data-testid="panel-library">
      <div className="px-3 pt-3 pb-2 border-b space-y-2">
        <div className="flex items-center justify-between">
          <h2 className="text-[11px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">ProTech library</h2>
          <span className="font-mono text-[10.5px] text-muted-foreground tnum" data-testid="text-library-count">{all.length}</span>
        </div>
        <div className="relative">
          <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Model, maker, alias, 2u"
            className="w-full h-8 max-md:h-11 pl-7 pr-7 rounded-md border border-input bg-card text-[12.5px] outline-none focus:ring-2 focus:ring-ring/40"
            data-testid="input-library-search"
          />
          {q && (
            <button onClick={() => setQ('')} className="absolute right-1.5 top-1/2 -translate-y-1/2 p-0.5 text-muted-foreground hover:text-foreground" aria-label="Clear filter" data-testid="button-clear-search">
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
        <div className="flex gap-1">
          <select
            value={cat}
            onChange={(e) => setCat(e.target.value)}
            className="flex-1 min-w-0 h-7 max-md:h-10 rounded border border-input bg-card px-1.5 text-[11.5px]"
            aria-label="Category"
            data-testid="select-library-category"
          >
            <option value="all">All categories</option>
            {cats.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
          <button
            onClick={() => setFavOnly((x) => !x)}
            aria-pressed={favOnly}
            className={cn('h-7 px-2 rounded border text-[11px] inline-flex items-center gap-1', favOnly ? 'bg-foreground text-background border-foreground' : 'bg-card border-border text-muted-foreground hover:bg-muted')}
            data-testid="filter-favorites"
          >
            <Star className="h-3 w-3" /> Favorites
          </button>
        </div>
      </div>
      <div className="flex-1 overflow-y-auto overscroll-contain px-2 py-2">
        {isLoading && (
          <ul className="space-y-[3px]" aria-label="Loading library">
            {Array.from({ length: 9 }).map((_, i) => <li key={i} className="h-[42px] rounded-md bg-muted/70 skeleton-shimmer" />)}
          </ul>
        )}
        {isError && (
          <div className="px-3 py-8 text-center" role="alert">
            <p className="text-[12.5px] font-medium">Library did not load</p>
            <p className="text-[11.5px] text-muted-foreground mt-1">Placed items stay on the rack. New placements need the library.</p>
            <button onClick={onRetry} className="mt-3 h-7 px-2.5 rounded-md border bg-card text-[12px] inline-flex items-center gap-1.5 hover:bg-muted" data-testid="button-retry-library"><RotateCcw className="h-3 w-3" /> Retry</button>
          </div>
        )}
        {!isLoading && !isError && all.length === 0 && (
          <div className="px-3 py-10 text-center">
            <p className="text-[12.5px] font-medium">Library is empty</p>
            <p className="text-[11.5px] text-muted-foreground mt-1">{onCreate ? 'Add your equipment using the button below.' : 'An admin can add equipment to the library.'}</p>
          </div>
        )}
        {!isLoading && !isError && all.length > 0 && groups.length === 0 && (
          <div className="px-3 py-10 text-center">
            <p className="text-[12.5px] font-medium">No matches</p>
            <p className="text-[11.5px] text-muted-foreground mt-1">{onCreate ? 'Not listed? Add the device directly below.' : 'Try another search or clear the filters.'}</p>
          </div>
        )}
        {groups.map((g) => (
          <section key={g.c} className="mb-3">
            <h3 className="px-1.5 mb-1 flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-[0.1em] text-muted-foreground">
              <span className="h-2 w-2 rounded-[2px]" style={{ background: `hsl(var(--cat-${categoryBucket(g.c)}))` }} />
              <span className="truncate">{g.c}</span>
            </h3>
            <ul className="space-y-[3px]">
              {g.items.map((d) => (
                <LibraryItem key={d.id} device={d} armed={armedId === d.id} onEdit={onEdit ? () => onEdit(d) : undefined} onArm={() => onArm(armedId === d.id ? null : d.id)} />
              ))}
            </ul>
          </section>
        ))}
      </div>
      <div className="border-t px-3 py-2 space-y-1.5">
        {onCreate && <button onClick={onCreate} className="w-full h-7 max-md:h-11 rounded-md border border-dashed border-primary/50 text-primary text-[11.5px] font-medium inline-flex items-center justify-center gap-1.5 hover:bg-accent" data-testid="button-add-unlisted-device">
          <Plus className="h-3.5 w-3.5" /> Add unlisted device
        </button>}
        <p className="text-[10.5px] leading-snug text-muted-foreground">Drag onto the rack, or tap an item then tap a U position.</p>
      </div>
    </aside>
  );
}

function LibraryItem({ device, armed, onArm, onEdit }: { device: Device; armed: boolean; onArm: () => void; onEdit?: () => void }) {
  const placeable = device.ru != null && device.ru >= 1;
  const { setNodeRef, listeners, attributes, isDragging } = useDraggable({ id: `lib:${device.id}`, data: { kind: 'library', modelId: device.id }, disabled: !placeable });
  const qc = useQueryClient();
  const { toast } = useToast();
  const onDone = { onSettled: () => qc.invalidateQueries({ queryKey: getListDevicesQueryKey() }), onError: () => toast({ title: 'Favorite not updated', variant: 'destructive' as const }) };
  const add = useAddFavorite({ mutation: onDone });
  const rem = useRemoveFavorite({ mutation: onDone });
  const busy = add.isPending || rem.isPending;
  const bucket = categoryBucket(device.category);
  return (
    <li>
      <div
        ref={setNodeRef}
        {...attributes}
        {...listeners}
        onClick={placeable ? onArm : onEdit}
        role="button"
        aria-pressed={armed}
        aria-disabled={!placeable && !onEdit}
        title={placeable ? 'Drag onto the rack, or click then select a rack position.' : onEdit ? 'Set the rack-unit height to enable placement.' : 'An admin must set the rack-unit height before placement.'}
        className={cn(
          'group relative flex items-center gap-2 rounded-md border pl-1 pr-1 py-1.5 max-md:py-2.5 bg-card transition-[border-color,background-color] touch-manipulation',
          placeable ? 'cursor-grab' : onEdit ? 'cursor-pointer' : 'cursor-not-allowed opacity-60',
          armed ? 'border-primary bg-accent armed-pulse' : 'border-transparent hover:border-border',
          isDragging && 'opacity-50',
        )}
        data-testid={`library-item-${device.id}`}
      >
        <span className="text-muted-foreground/60 group-hover:text-muted-foreground" style={{ touchAction: 'none' }}>
          <GripVertical className="h-4 w-4" />
        </span>
        <span className="w-[3px] self-stretch rounded-full" style={{ background: `hsl(var(--cat-${bucket}))` }} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1 min-w-0">
            <span className="truncate text-[12.5px] font-medium leading-tight">{device.model}</span>
            {device.verified ? <BadgeCheck className="h-3 w-3 shrink-0 text-[hsl(var(--ok))]" aria-label="Verified" /> : <ShieldAlert className="h-3 w-3 shrink-0 text-muted-foreground" aria-label="Unverified" />}
          </div>
          <div className="text-[10.5px] text-muted-foreground font-mono tnum truncate">
            {device.manufacturer} · {device.depthIn != null ? `${device.depthIn}"` : 'depth ?'} · {device.watts != null ? `${device.watts}W` : 'W ?'}
          </div>
          {!placeable && <div className="text-[10.5px] text-primary">{device.ru === 0 ? '0U device — not a rack-slot item' : onEdit ? "Set this device's rack units to place it" : "Rack units unknown; an admin must set them before it can be placed"}</div>}
        </div>
        <span className={cn('font-mono text-[10.5px] tnum px-1.5 py-[1px] rounded', placeable ? 'bg-muted text-foreground/80' : 'bg-[hsl(var(--warn)/.2)] text-foreground')}>{placeable ? `${device.ru}U` : 'RU ?'}</span>
        <button
          type="button"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => { e.stopPropagation(); if (device.favorite) rem.mutate({ id: device.id }); else add.mutate({ id: device.id }); }}
          disabled={busy}
          aria-label={device.favorite ? 'Remove favorite' : 'Add favorite'}
          className="h-6 w-6 max-md:h-10 max-md:w-10 shrink-0 inline-flex items-center justify-center rounded hover:bg-muted disabled:opacity-50"
          data-testid={`button-favorite-${device.id}`}
        >
          <Star className={cn('h-3.5 w-3.5', device.favorite ? 'fill-[hsl(var(--warn))] text-[hsl(var(--warn))]' : 'text-muted-foreground')} />
        </button>
      </div>
    </li>
  );
}
