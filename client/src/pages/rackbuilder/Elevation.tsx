import type { DragEvent } from 'react';
import { isSonosAmp, isSonosAmpMulti, sonosAmpMountCapacity } from '@shared/rack-placement';
import { isHalf, isFiller, isShelf, placeableRu, type DeviceSpec, type RackDoc, type Side } from '@shared/rackbuilder-rules';
import { cn } from '@/lib/utils';
import { EquipmentArt } from './EquipmentArt';

export type DragPayload = { kind: 'new'; deviceId: string } | { kind: 'move'; id: string };
export const DRAG_TYPE = 'application/x-protech-rack';
type Spec = DeviceSpec & { artworkUrl?: string | null };

export function Elevation({ doc, specs, selectedId, problemIds, armed, halfArmed, readOnly, onSlot, onDevice, onDrop, face, labels }: {
  doc: RackDoc;
  specs: Map<string, Spec>;
  selectedId: string | null;
  problemIds: Set<string>;
  armed: boolean;
  halfArmed: boolean;
  readOnly: boolean;
  face: 'front' | 'rear';
  labels: boolean;
  onSlot: (u: number, side?: Side) => void;
  onDevice: (id: string) => void;
  onDrop: (u: number, payload: DragPayload, side?: Side) => void;
}) {
  const { heightU } = doc.rack;
  const us = Array.from({ length: heightU }, (_, i) => heightU - i);
  const rear = face === 'rear';
  const slot = (right: boolean): Side => right !== rear ? 'right' : 'left';
  const drop = (u: number) => (e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    const raw = e.dataTransfer.getData(DRAG_TYPE);
    if (!raw) return;
    const rect = e.currentTarget.getBoundingClientRect();
    try { onDrop(u, JSON.parse(raw) as DragPayload, slot(e.clientX - rect.left >= rect.width / 2)); } catch { /* foreign drop */ }
  };
  const mounted = doc.devices.filter(p => {
    if (!rear) return p.face !== 'rear';
    const d = specs.get(p.modelId);
    return p.face === 'rear' || !d || !(isFiller(d) || /branded panel/i.test(d.model));
  });
  return (
    <div className="mx-auto w-full max-w-[476px] select-none [container-type:inline-size]" data-testid="rack-elevation" data-face={face}>
      <div className="flex rounded-xl border border-zinc-950 bg-[#333840] py-2 pl-0 pr-2">
        <div className="w-7 shrink-0 text-center text-[10px] font-semibold tabular-nums text-zinc-300" aria-hidden>
          {us.map(u => <div key={u} className="grid h-[clamp(26px,8.15cqw,39px)] place-items-center">{u}</div>)}
        </div>
        <div className="relative flex-1 overflow-hidden rounded-[3px] bg-[#0e1115]" data-testid="rack-mount">
          {/* Slot and device hit areas must stay within their U, even with global touch target styles. */}
          {us.map(u => (
            <div key={u} className="flex h-[clamp(26px,8.15cqw,39px)] border-b border-white/10"
              onDragOver={e => { if (!readOnly) e.preventDefault(); }} onDrop={drop(u)}>
              {halfArmed && !readOnly ? (
                [slot(false), slot(true)].map(side => (
                  <button data-tap="inline" key={side} type="button" aria-label={'U' + u + ' ' + side} data-testid={'slot-u' + u + '-' + side}
                    className="h-full flex-1 border-r border-dashed border-white/30 bg-sky-500/20 hover:bg-sky-500/40" onClick={() => onSlot(u, side)} />
                ))
              ) : (
                <button data-tap="inline" type="button" aria-label={'U' + u} data-testid={'slot-u' + u} disabled={readOnly} onClick={() => onSlot(u)}
                  className={cn('h-full w-full', armed && 'bg-sky-500/20 hover:bg-sky-500/40')} />
              )}
            </div>
          ))}
          {mounted.map(p => {
            const d = specs.get(p.modelId);
            const ru = (d && placeableRu(d)) || 1;
            const support = p.shelfId ? mounted.find(other => other.id === p.shelfId) : undefined;
            const base = support && specs.get(support.modelId);
            const single = d && isSonosAmp(d) && base && sonosAmpMountCapacity(base) === 1;
            const framed = single || (d && isSonosAmpMulti(d));
            const half = d && isHalf(d) && !single;
            const name = d ? [d.manufacturer, d.model].filter(Boolean).join(' ') : p.name;
            const pos = ru > 1 ? 'U' + p.uBottom + '–' + (p.uBottom + ru - 1) : 'U' + p.uBottom;
            const shelf = d && isShelf(d);
            const supporting = shelf && mounted.some(x => x.shelfId === p.id);
            const upperRow = supporting && mounted.some(x => x.shelfId === p.id && x.uBottom > p.uBottom);
            const hidden = rear && p.face !== 'rear' && mounted.some(x => x.face === 'rear' &&
              x.uBottom < p.uBottom + ru && x.uBottom + (specs.get(x.modelId)?.ru || 1) > p.uBottom);
            if (hidden) return null;
            return (
              <button data-tap="inline" key={p.id} type="button" data-testid={'device-' + p.id} data-u={p.uBottom} aria-label={name + ', ' + pos}
                title={name + ', ' + pos} draggable={!readOnly}
                onDragStart={e => { e.dataTransfer.setData(DRAG_TYPE, JSON.stringify({ kind: 'move', id: p.id })); e.dataTransfer.effectAllowed = 'move'; }}
                onClick={() => onDevice(p.id)}
                className={cn('absolute overflow-hidden text-xs text-white outline-offset-[-2px] focus-visible:outline focus-visible:outline-sky-400',
                  shelf ? 'z-[1]' : 'z-[2]', p.shelfId && !framed && 'px-[4%] pb-[1%] pt-px',
                  (selectedId === p.id || problemIds.has(p.id)) && 'outline outline-2',
                  problemIds.has(p.id) ? 'outline-amber-400' : 'outline-sky-400')}
                style={{ bottom: (p.uBottom - 1) * 100 / heightU + '%', height: ru * 100 / heightU + '%',
                  left: half && p.side === slot(true) ? '50%' : 0, width: half ? '50%' : '100%' }}>
                {d && <EquipmentArt device={d} face={face} mounted={single || (base ? false : undefined)} />}
                {upperRow && <span aria-hidden className="absolute inset-x-[4.5%] top-1/2 h-[6%] border-y border-zinc-600 bg-[#272c33]" />}
                <span className={cn((labels || !d) && !supporting
                  ? 'absolute inset-x-2 top-1/2 mx-auto w-fit max-w-[94%] -translate-y-1/2 truncate rounded bg-black/85 px-2 py-0.5 font-medium text-white'
                  : 'sr-only')}>{name}</span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
