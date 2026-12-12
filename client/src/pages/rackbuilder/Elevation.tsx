// The rack's front elevation (D-42). Tap a device in the list, then tap a U (phones and iPads); drag on desktop.
// U1 is at the bottom. Half-width devices take the left or right half of their U.
import type { DragEvent } from 'react';
import { placeableRu, type DeviceSpec, type RackDoc, type Side } from '@shared/rackbuilder-rules';
import { cn } from '@/lib/utils';
import { categoryTone } from './api';

export type DragPayload = { kind: 'new'; deviceId: string } | { kind: 'move'; id: string };
export const DRAG_TYPE = 'application/x-protech-rack';
type Spec = DeviceSpec & { artworkUrl?: string | null };

export function Elevation({ doc, specs, selectedId, problemIds, armed, halfArmed, readOnly, onSlot, onDevice, onDrop }: {
  doc: RackDoc;
  specs: Map<string, Spec>;
  selectedId: string | null;
  problemIds: Set<string>;
  /** A device or a move is waiting for a U to be tapped. */
  armed: boolean;
  halfArmed: boolean;
  readOnly: boolean;
  onSlot: (u: number, side?: Side) => void;
  onDevice: (id: string) => void;
  onDrop: (u: number, payload: DragPayload, side?: Side) => void;
}) {
  const { heightU } = doc.rack;
  const unit = heightU > 30 ? 22 : 28;
  const us = Array.from({ length: heightU }, (_, i) => heightU - i);
  const drop = (u: number) => (e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    const raw = e.dataTransfer.getData(DRAG_TYPE);
    if (!raw) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const side: Side = e.clientX - rect.left < rect.width / 2 ? 'left' : 'right';
    try { onDrop(u, JSON.parse(raw) as DragPayload, side); } catch { /* not ours */ }
  };
  return (
    <div className="mx-auto w-full max-w-[460px] select-none" data-testid="rack-elevation">
      <div className="rounded-md bg-zinc-800 p-2 pl-0 shadow-inner dark:bg-zinc-900">
        <div className="flex">
          <div className="w-8 shrink-0" aria-hidden>
            {us.map((u) => <div key={u} style={{ height: unit }} className="flex items-center justify-end pr-1.5 text-[10px] tabular-nums text-zinc-400">{u}</div>)}
          </div>
          <div className="relative flex-1 rounded-sm bg-zinc-100 dark:bg-zinc-950" style={{ height: unit * heightU }} data-testid="rack-mount">
            {us.map((u) => (
              <div key={u} className="absolute inset-x-0 flex border-b border-dashed border-zinc-300 dark:border-zinc-800" style={{ top: (heightU - u) * unit, height: unit }}
                onDragOver={(e) => { if (!readOnly) e.preventDefault(); }} onDrop={readOnly ? undefined : drop(u)}>
                {halfArmed && !readOnly ? (
                  (['left', 'right'] as const).map((side) => (
                    <button key={side} type="button" aria-label={`U${u} ${side}`} data-testid={`slot-u${u}-${side}`} onClick={() => onSlot(u, side)}
                      className="h-full flex-1 border-r border-dashed border-zinc-300 last:border-r-0 hover:bg-primary/15 dark:border-zinc-800" />
                  ))
                ) : (
                  <button type="button" aria-label={`U${u}`} data-testid={`slot-u${u}`} disabled={readOnly} onClick={() => onSlot(u)}
                    className={cn('h-full w-full', armed && !readOnly && 'hover:bg-primary/15', armed && !readOnly && 'bg-primary/[0.04]')} />
                )}
              </div>
            ))}
            {doc.devices.map((p) => {
              const d = specs.get(p.modelId);
              const ru = (d ? placeableRu(d) : null) ?? 1;
              const half = d?.width === 'half';
              const name = d ? `${d.manufacturer ?? ''} ${d.model}`.trim() : p.name;
              const pos = ru > 1 ? `U${p.uBottom}–${p.uBottom + ru - 1}` : `U${p.uBottom}`;
              return (
                <button key={p.id} type="button" data-testid={`device-${p.id}`} data-u={p.uBottom} aria-label={`${name}, ${pos}`}
                  draggable={!readOnly}
                  onDragStart={(e) => { e.dataTransfer.setData(DRAG_TYPE, JSON.stringify({ kind: 'move', id: p.id } satisfies DragPayload)); e.dataTransfer.effectAllowed = 'move'; }}
                  onClick={() => onDevice(p.id)}
                  className={cn('absolute flex items-center gap-2 overflow-hidden rounded-[3px] border px-2 text-left text-xs shadow-sm',
                    d ? categoryTone(d.category) : 'border-dashed border-destructive bg-destructive/10 text-destructive',
                    selectedId === p.id && 'ring-2 ring-primary ring-offset-1 ring-offset-zinc-100 dark:ring-offset-zinc-950',
                    problemIds.has(p.id) && 'outline outline-2 outline-offset-[-2px] outline-amber-500')}
                  style={{
                    top: (heightU - (p.uBottom + ru - 1)) * unit + 1, height: ru * unit - 2,
                    left: half && p.side === 'right' ? '50%' : 2, width: half ? 'calc(50% - 2px)' : 'calc(100% - 4px)',
                  }}>
                  {d?.artworkUrl && ru * unit >= 24 && <img src={d.artworkUrl} alt="" className="h-[80%] max-w-[35%] shrink-0 object-contain" draggable={false} />}
                  <span className="min-w-0 flex-1 truncate font-medium">{name}</span>
                  <span className="shrink-0 tabular-nums opacity-70">{pos}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
