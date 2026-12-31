// The editor's left panel (ported from the standalone LeftPanel): the plan's floors (add PDFs, rename, reorder,
// remove) and the shown floor's rooms with the devices in each, by type (LAY-02, LAY-05, LAY-32).
import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, EyeOff, FileUp, MoreHorizontal, PenLine, ScanLine, Trash2 } from 'lucide-react';
import { LayoutRow } from '@/components/ui/layout-stack';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';
import { DEVICE_MAP } from '@shared/layout/devices';
import { roomOf } from '@shared/layout/geometry';
import { LAYOUT_LIMITS } from '@shared/layout/doc';
import type { Device, Room } from '@shared/layout/types';
import { IconPreview } from '../Prims';
import { plural } from '../api';
import { ed, getState, useEditor } from './store';
import { scanFloor } from './importRooms';
import { uploadPlanPdf } from './upload';
import { ConfirmDialog } from './dialogs';

export const sectionTitle = 'text-small font-semibold text-ink-muted';

export function useUploader() {
  const planId = useEditor((s) => s.planId);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function onFiles(files: FileList | File[] | null) {
    if (!files || !('length' in files) || !files.length) return;
    setBusy(true);
    setError(null);
    const { session } = getState();
    try {
      for (const f of Array.from(files)) {
        const { file, floors, rooms } = await uploadPlanPdf(planId, f, setStatus, getState().doc!, () => getState().session === session);
        if (getState().session !== session) return;
        ed.addFile(file);
        const hadFloors = (getState().doc?.floors.length ?? 0) > 0;
        ed.change((d) => { d.floors.push(...floors); d.rooms.push(...rooms); });
        if (!hadFloors && floors[0]) ed.setFloor(floors[0].id);
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setStatus(null);
      setBusy(false);
    }
  }
  return { onFiles, status, error, busy };
}

async function scanForRooms() {
  const { session, planId, doc, readOnly, roomScan } = getState();
  if (!doc || readOnly || roomScan?.busy) return;
  const additions: Room[] = [];
  let missed = 0;
  for (const [i, floor] of doc.floors.entries()) {
    ed.setRoomScan({ busy: true, message: `Scanning floor ${i + 1} of ${doc.floors.length}…` });
    const found = await scanFloor(planId, floor, doc).catch(() => { missed++; return []; });
    const current = getState();
    if (current.session !== session) return;
    if (current.doc !== doc) {
      ed.setRoomScan({ busy: false, error: true, message: 'The plan changed. Scan again to include your edits.' });
      return;
    }

    additions.push(...found);
  }
  if (additions.length + doc.rooms.length > LAYOUT_LIMITS.rooms) {
    ed.setRoomScan({ busy: false, error: true, message: `No rooms added. A plan can have up to ${LAYOUT_LIMITS.rooms} rooms.` });
    return;
  }
  if (additions.length) ed.change(d => { d.rooms.push(...additions); });
  const pending = additions.filter(r => r.points.length < 3).length;
  const rooms = getState().doc!.rooms;
  const linked = doc.devices.filter(d => roomOf(d, rooms)).length;
  const message = [
    additions.length ? `Added ${plural(additions.length, 'room')}.` : 'No new rooms found.',
    pending && `${pending} need${pending === 1 ? 's' : ''} an outline.`,
    doc.devices.length && `${linked === doc.devices.length ? '' : linked + ' of '}${plural(doc.devices.length, 'device')} linked.`,
    missed && `Couldn’t scan ${plural(missed, 'floor')}. Try again.`,
  ].filter(Boolean).join(' ');
  ed.setRoomScan({ busy: false, message, error: missed > 0 });
}

export default function FloorsPanel({ className, onPicked, phone = false }: { className?: string; onPicked?: () => void; phone?: boolean }) {
  const doc = useEditor((s) => s.doc)!;
  const floorId = useEditor((s) => s.floorId);
  const sel = useEditor((s) => s.sel);
  const readOnly = useEditor((s) => s.readOnly);
  const fileRef = useRef<HTMLInputElement>(null);
  const up = useUploader();
  const scan = useEditor(s => s.roomScan);
  const [focusRoom, setFocusRoom] = useState<string | null>(null);
  const [removing, setRemoving] = useState<{ id: string; name: string; count: number } | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);

  const renamingIndex = doc.floors.findIndex((f) => f.id === renaming?.id);
  function saveFloorName() {
    const name = renaming?.name.trim();
    if (!renaming || !name) return;
    if (renamingIndex !== -1 && doc.floors[renamingIndex]!.name !== name) {
      ed.change((d) => { d.floors[renamingIndex]!.name = name; });
    }
    setRenaming(null);
  }

  useEffect(() => {
    const h = (e: Event) => setFocusRoom((e as CustomEvent<string>).detail);
    window.addEventListener('layout-room-created', h);
    return () => window.removeEventListener('layout-room-created', h);
  }, []);

  const rooms = doc.rooms.filter((r) => r.floorId === floorId);
  const devices = doc.devices.filter((d) => d.floorId === floorId);
  const byRoom = useMemo(() => {
    const m = new Map<string, Device[]>();
    for (const d of devices) {
      const k = roomOf(d, rooms)?.id ?? '_none';
      if (!m.has(k)) m.set(k, []);
      m.get(k)!.push(d);
    }
    return m;
  }, [devices, rooms]);

  return (
    <div className={cn('flex flex-col', className)} data-testid="floors-panel">
      <section className={cn('py-3 [overflow-wrap:anywhere]', !phone && 'px-3')}>
        <div className="mb-1.5 flex items-center justify-between gap-2">
          <h3 className={sectionTitle}>Floors</h3>
          {!readOnly && (
            <Button size="sm" variant="secondary" onClick={() => fileRef.current?.click()} disabled={up.busy || scan?.busy} data-testid="button-upload-pdf">
              <FileUp /> Add plan PDF
            </Button>
          )}
          <Input ref={fileRef} type="file" accept="application/pdf,.pdf" multiple hidden data-testid="input-plan-pdf"
            onChange={(e) => { void up.onFiles(e.target.files ? Array.from(e.target.files) : null); e.target.value = ''; }} />
        </div>
        {up.status && <p className="mb-1.5 text-small text-ink-muted" data-testid="text-upload-status">{up.status}</p>}
        {up.error && <p className="mb-1.5 text-small text-danger" data-testid="text-upload-error">{up.error}</p>}
        {!doc.floors.length && <p className="text-small text-ink-muted">No plans yet.{readOnly ? '' : ' Add the floor-plan PDFs; every page becomes a floor.'}</p>}
        <ul className="space-y-0.5">
          {doc.floors.map((f, i) => {
            const count = doc.devices.filter((d) => d.floorId === f.id).length;
            const current = f.id === floorId;
            return (
              <li key={f.id} className={cn('group flex min-h-9 items-center gap-1 rounded-lg pl-2 pr-0.5', current ? 'bg-brand-soft' : 'hover:bg-surface-sunk/70')} data-testid="floor-row">
                {phone || readOnly ? (
                  <Button surface="item" type="button" className={cn('flex min-w-0 flex-1 items-center gap-1 text-left', phone && 'min-h-11')}
                    onClick={() => { ed.setFloor(f.id); onPicked?.(); }} aria-label={`Show ${f.name}`} aria-current={current}
                    data-testid={`button-show-floor-${i}`}>
                    <span className="w-4 shrink-0 text-label text-ink-muted">{i + 1}</span>
                    <span className={cn('flex-1 truncate py-1.5 text-[14px]', current && 'text-brand-ink')}>{f.name}</span>
                  </Button>
                ) : (
                  <>
                    <Button surface="cell" type="button" className="w-4 shrink-0 text-left text-label text-ink-muted" onClick={() => { ed.setFloor(f.id); onPicked?.(); }} aria-label={`Show ${f.name}`}>{i + 1}</Button>
                    <Input density="compact" className={cn('flex-1', current && 'text-brand-ink')} value={f.name} aria-label="Floor name"
                      onFocus={() => ed.setFloor(f.id)} onChange={(e) => ed.mutate((p) => { const x = p.floors.find((y) => y.id === f.id); if (x) x.name = e.target.value; })}
                      data-testid={`input-floor-name-${i}`} />
                  </>
                )}
                <span className="shrink-0 text-label tabular-nums text-ink-muted" title={plural(count, 'device')}>{count}</span>
                {!readOnly && (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button type="button" variant="ghost" size={phone ? 'row' : 'step'} tone="muted" iconOnly="always" aria-label={`${f.name} options`} data-testid={`button-floor-menu-${i}`}>
                        <MoreHorizontal />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      {phone && <DropdownMenuItem onSelect={() => setRenaming({ id: f.id, name: f.name })} data-testid={`button-rename-floor-${i}`}><PenLine /> Rename floor</DropdownMenuItem>}
                      <DropdownMenuItem disabled={i === 0} onSelect={() => ed.moveFloor(f.id, -1)}><ArrowUp /> Move up</DropdownMenuItem>
                      <DropdownMenuItem disabled={i === doc.floors.length - 1} onSelect={() => ed.moveFloor(f.id, 1)}><ArrowDown /> Move down</DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem tone="destructive" onSelect={() => setRemoving({ id: f.id, name: f.name, count })} data-testid={`button-remove-floor-${i}`}><Trash2 /> Remove floor</DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
              </li>
            );
          })}
        </ul>
      </section>

      {floorId && (
        <section className={cn('border-t border-line pb-4 pt-3', !phone && 'px-3')}>
          <div className="mb-1.5 flex flex-wrap items-center justify-between gap-1">
            <h3 className={sectionTitle}>Rooms</h3>
            {!readOnly && (
              <LayoutRow space="tight">
                <Button size="sm" variant="secondary" disabled={up.busy || scan?.busy} onClick={scanForRooms}
                  title="Scan all floors for rooms" data-testid="button-scan-rooms"><ScanLine /> Scan for rooms</Button>
                <Button size="sm" variant="secondary" iconOnly="always" aria-label="Draw room" title="Draw room"
                  onClick={() => { ed.setTool({ kind: 'room' }); onPicked?.(); }} data-testid="button-draw-room"><PenLine /></Button>
              </LayoutRow>
            )}
          </div>
          {scan && <p role="status" className={cn('mb-2 text-small', scan.error ? 'text-danger' : 'text-ink-muted')}
            data-testid="room-scan-status">{scan.message}</p>}
          {!scan && !rooms.length && !readOnly && <p className="mb-2 text-small text-ink-muted">Scan all floors or draw a room to group devices.</p>}
          <ul className="divide-y divide-line">
            {rooms.map((r) => (
              <RoomItem key={r.id} id={r.id} name={r.name}
                pending={r.points.length < 3} onOutline={() => { ed.setTool({ kind: 'room', outlineId: r.id }); onPicked?.(); }}
                selected={sel.room === r.id} autoFocus={focusRoom === r.id} devices={byRoom.get(r.id) || []} readOnly={readOnly} />
            ))}
            {(byRoom.get('_none')?.length ?? 0) > 0 && (
              <RoomItem id={null} name={rooms.length ? 'Not in a room' : 'Devices'} selected={false} devices={byRoom.get('_none')!} readOnly={readOnly} />
            )}
          </ul>
        </section>
      )}
      <Dialog open={!!renaming} onOpenChange={(open) => !open && setRenaming(null)}>
        <DialogContent className="max-w-sm" aria-describedby={undefined}>
          <DialogTitle>Rename floor</DialogTitle>
          {renaming && (
            <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); saveFloorName(); }}>
              <Input autoFocus aria-label="Floor name" maxLength={120} value={renaming.name}
                onChange={(e) => setRenaming({ ...renaming, name: e.target.value })}
                data-testid={`input-floor-name-${renamingIndex}`} />
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setRenaming(null)}>Cancel</Button>
                <Button type="submit" disabled={!renaming.name.trim()} data-testid="button-save-floor-name">Save</Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={!!removing}
        title={`Remove ${removing?.name ?? 'this floor'}?`}
        description={removing?.count ? `Its ${plural(removing.count, 'device')}, rooms and cable runs are removed too. Undo brings them back.` : 'Its rooms and cable runs are removed too. Undo brings it back.'}
        confirm="Remove floor"
        onCancel={() => setRemoving(null)}
        onConfirm={() => { if (removing) ed.removeFloor(removing.id); setRemoving(null); }}
      />
    </div>
  );
}

function RoomItem({ id, name, selected, devices, autoFocus, readOnly, pending, onOutline }: { pending?: boolean; onOutline?: () => void; id: string | null; name: string; selected: boolean; devices: Device[]; autoFocus?: boolean; readOnly: boolean }) {
  const sel = useEditor((s) => s.sel);
  const hidden = useEditor(s => s.hiddenTypes);
  const [open, setOpen] = useState(true);
  const counts = new Map<string, number>();
  for (const d of devices) counts.set(d.type, (counts.get(d.type) || 0) + 1);
  return (
    <li className={cn('py-1', selected && 'bg-brand-soft/50')} data-testid="room-item">
      <div className="flex min-h-8 items-center gap-1">
        <Button variant="ghost" size="micro" tone="muted" type="button" className="disabled:invisible"
          disabled={!devices.length} onClick={() => setOpen(!open)} aria-expanded={open} aria-label={`${open ? 'Collapse' : 'Expand'} ${name.trim() || 'room'}`}>
          {open ? <ChevronDown /> : <ChevronRight />}
        </Button>
        {id && !readOnly ? (
          <Input density="compact" className="flex-1" value={name} autoFocus={autoFocus} aria-label="Room name"
            onFocus={(e) => { ed.setSel({ room: id }); if (autoFocus) e.target.select(); }}
            onChange={(e) => ed.mutate((p) => { const r = p.rooms.find((x) => x.id === id); if (r) r.name = e.target.value; })} data-testid="input-room-name" />
        ) : id ? (
          <Button surface="item" type="button" className="truncate text-control font-semibold" onClick={() => ed.setSel({ room: id })}>{name}</Button>
        ) : (
          <span className="min-w-0 flex-1 truncate text-[14px] font-semibold text-ink-muted">{name}</span>
        )}
        {pending ? readOnly ? <span className="text-label text-warn">No outline</span> : (
          <Button size="sm" variant="ghost" tone="brand" onClick={onOutline} aria-label={`Outline ${name}`}>Outline</Button>
        ) : <span className="shrink-0 pr-1 text-label tabular-nums text-ink-muted">{devices.length}</span>}
      </div>
      {open && devices.length > 0 && (
        <ul className="pb-1 pl-6">
          {[...counts.entries()].map(([type, n]) => {
            const def = DEVICE_MAP[type];
            if (!def) return null;
            const ids = devices.filter((d) => d.type === type).map((d) => d.id);
            const filtered = hidden.includes(type);
            const active = ids.every((x) => sel.devices.includes(x));
            return (
              <li key={type}>
                <Button surface="row" type="button" className="flex w-full items-center gap-2 text-left" aria-pressed={active}
                  onClick={() => filtered ? ed.setHiddenTypes(hidden.filter(t => t !== type)) : ed.setSel({ devices: ids })}
                  title={filtered ? 'Show this device type on all floors' : 'Select these devices'}>
                  <IconPreview def={def} size={16} />
                  <span className={cn('min-w-0 flex-1 truncate text-small', filtered ? 'text-danger' : active && 'text-brand-ink')}>{def.name}</span>
                  {filtered && <EyeOff className="size-4 text-danger" aria-label="Hidden" />}
                  <span className="tabular-nums text-ink-muted">×{n}</span>
                </Button>
              </li>
            );
          })}
        </ul>
      )}
    </li>
  );
}
