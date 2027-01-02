// The Layout editor's state, ported from the standalone app's zustand store onto a tiny store of its own (no new
// dependency): the plan document, undo/redo (100 steps), the floor shown, the tool, the selection and layers.
// `rev` goes up on every change to the document and drives the autosave (autosave.ts).
import { useSyncExternalStore } from 'react';
import type { Cable, Device, PlanDoc, PlanFileInfo, Pt, Room } from '@shared/layout/types';
import { defaultPlate } from '@shared/layout/plate';
import { deviceBounds } from '@shared/layout/geometry';
import { assignWireLabels, isAccessPoint } from '@shared/layout/wireLabels';
import { newId } from '../api';
import { simplifyImportedFloors } from './floorInfo';

export type Tool =
  | { kind: 'select' }
  | { kind: 'pan' }
  | { kind: 'place'; type: string; plate?: Device['plate'] }
  | { kind: 'room'; outlineId?: string }
  | { kind: 'cable' }
  | { kind: 'calibrate' };

export type Selection = { devices: string[]; room: string | null; cable: string | null; legend: boolean };
export const EMPTY_SEL: Selection = { devices: [], room: null, cable: null, legend: false };

export interface Layers { rooms: boolean; roomNames: boolean; cables: boolean; labels: 'off' | 'full' | 'wire'; legend: boolean }

export type SaveState = 'saved' | 'saving' | 'dirty' | 'error' | 'conflict';
export interface Conflict { version: number; updatedByName: string | null; message: string; issued?: boolean }

export interface EditorState {
  /** Distinguishes successive openings or reloads of the same plan. Never part of the saved document. */
  session: symbol;
  planId: string;
  jobId: string | null;
  planName: string;
  files: PlanFileInfo[];
  readOnly: boolean;
  doc: PlanDoc | null;
  /** the server version this document is based on (sent as expectedVersion) */
  baseVersion: number;
  rev: number;
  past: PlanDoc[];
  future: PlanDoc[];
  floorId: string | null;
  tool: Tool;
  sel: Selection;
  layers: Layers;
  /** View only. Never saved, included in undo history, or sent to the exporter. */
  hiddenTypes: string[];
  roomScan: { busy: boolean; message: string; error?: boolean } | null;
  lastRot: Record<string, number>;
  saveState: SaveState;
  conflict: Conflict | null;
}

const clone = <T,>(v: T): T => structuredClone(v);

const initial: EditorState = {
  session: Symbol(),
  planId: '', jobId: null, planName: '', files: [], readOnly: true, doc: null, baseVersion: 0, rev: 0, past: [], future: [], floorId: null,
  tool: { kind: 'select' }, sel: EMPTY_SEL, layers: { rooms: true, roomNames: true, cables: true, labels: 'off', legend: true }, lastRot: {},
  saveState: 'saved', conflict: null, hiddenTypes: [], roomScan: null,
};

let state: EditorState = initial;
const listeners = new Set<(s: EditorState, prev: EditorState) => void>();

function setState(patch: Partial<EditorState> | ((s: EditorState) => Partial<EditorState>)) {
  const prev = state;
  state = { ...state, ...(typeof patch === 'function' ? patch(state) : patch) };
  if (state.rev !== prev.rev && !state.roomScan?.busy) state.roomScan = null;
  for (const l of listeners) l(state, prev);
}

export function subscribe(fn: (s: EditorState, prev: EditorState) => void) {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

export const getState = () => state;

/** React hook: one slice of the editor state (the selector must return something already in the state). */
export function useEditor<T>(select: (s: EditorState) => T): T {
  return useSyncExternalStore((cb) => subscribe(cb), () => select(state), () => select(state));
}

function changeDoc(fn: (d: PlanDoc) => void, snapshot: boolean) {
  const d = state.doc;
  if (!d || state.readOnly) return;
  const next = clone(d);
  fn(next);
  // Reveal a type when a placement, batch or type change would otherwise be invisible.
  let hiddenTypes = state.hiddenTypes;
  if (snapshot && hiddenTypes.length) {
    const before = new Map(d.devices.map(device => [device.id, device.type]));
    const reveal = new Set(next.devices.filter(device => before.get(device.id) !== device.type).map(device => device.type));
    if (reveal.size) hiddenTypes = hiddenTypes.filter(type => !reveal.has(type));
  }
  setState((s) => ({
    hiddenTypes, doc: next, rev: s.rev + 1, saveState: s.saveState === 'conflict' ? 'conflict' : 'dirty',
    ...(snapshot ? { past: [...s.past.slice(-99), d], future: [] } : {}),
  }));
}

export const ed = {
  load(view: { id: string; job?: { id: string } | null; name: string; version: number; doc: PlanDoc; files: PlanFileInfo[] }, readOnly: boolean, keepFloor = false) {
    const floorId = keepFloor && view.doc.floors.some((f) => f.id === state.floorId) ? state.floorId : (view.doc.floors[0]?.id ?? null);
    // Show short labels on older plans without triggering a save on open.
    const floors = simplifyImportedFloors(view.doc.floors, view.files);
    setState({
      ...initial, session: Symbol(), layers: state.planId === view.id ? state.layers : initial.layers, planId: view.id, jobId: view.job?.id ?? null, planName: view.name, files: view.files, readOnly,
      doc: { ...view.doc, floors }, baseVersion: view.version, floorId, tool: readOnly ? { kind: 'pan' } : { kind: 'select' },
    });
  },
  reset() { setState(initial); },
  setPlanName(name: string) { setState({ planName: name }); },
  addFile(f: PlanFileInfo) { setState((s) => ({ files: [...s.files.filter((x) => x.id !== f.id), f] })); },
  setFloor(id: string) { setState({ floorId: id, sel: EMPTY_SEL }); },
  setTool(t: Tool) { setState({ tool: state.readOnly && t.kind !== 'pan' && t.kind !== 'select' ? state.tool : t }); },
  setRoomScan(roomScan: EditorState['roomScan']) { setState({ roomScan }); },
  setHiddenTypes(hiddenTypes: string[]) {
    setState({ hiddenTypes, sel: EMPTY_SEL });
  },
  setSel(s: Partial<Selection>) {
    const sel = { ...EMPTY_SEL, ...s };
    // Select all, room selection and the sidebar also go through this path.
    if (sel.devices.length && state.hiddenTypes.length) {
      const visible = new Set(state.doc?.devices.filter(d => !state.hiddenTypes.includes(d.type)).map(d => d.id));
      sel.devices = sel.devices.filter(id => visible.has(id));
    }
    setState({ sel });
  },
  clearSel() { setState({ sel: EMPTY_SEL }); },
  setLayers(l: Partial<Layers>) { setState((s) => ({ layers: { ...s.layers, ...l } })); },
  setSave(saveState: SaveState, conflict: Conflict | null = null) { setState({ saveState, conflict }); },
  saved(version: number, atRev: number) {
    setState((s) => ({ baseVersion: version, saveState: s.rev === atRev ? 'saved' : 'dirty', conflict: null }));
  },
  /** "Keep mine" after a conflict: the next save goes on top of the version that is there now. */
  rebase(version: number) { setState((s) => ({ baseVersion: version, conflict: null, saveState: 'dirty', rev: s.rev + 1 })); },
  setLastRot(type: string, rot: number) { setState((s) => ({ lastRot: { ...s.lastRot, [type]: rot } })); },

  /** snapshot for undo, then apply */
  change(fn: (d: PlanDoc) => void) { changeDoc(fn, true); },
  /** apply without snapshot (during drags, after one snapshot()) */
  mutate(fn: (d: PlanDoc) => void) { changeDoc(fn, false); },
  snapshot() {
    const d = state.doc;
    if (!d || state.readOnly) return;
    setState((s) => ({ past: [...s.past.slice(-99), clone(d)], future: [] }));
  },
  undo() {
    const { past, doc, future } = state;
    if (!past.length || !doc || state.readOnly) return;
    setState((s) => ({ doc: past[past.length - 1]!, past: past.slice(0, -1), future: [clone(doc), ...future], rev: s.rev + 1, saveState: s.saveState === 'conflict' ? 'conflict' : 'dirty', sel: EMPTY_SEL }));
    ed.keepFloor();
  },
  redo() {
    const { past, doc, future } = state;
    if (!future.length || !doc || state.readOnly) return;
    const [next, ...rest] = future;
    setState((s) => ({ doc: next!, past: [...past, clone(doc)], future: rest, rev: s.rev + 1, saveState: s.saveState === 'conflict' ? 'conflict' : 'dirty', sel: EMPTY_SEL }));
    ed.keepFloor();
  },
  /** After undo/redo the shown floor may no longer exist (or one came back). */
  keepFloor() {
    const d = state.doc;
    if (d && !d.floors.some((f) => f.id === state.floorId)) setState({ floorId: d.floors[0]?.id ?? null });
  },

  addDevice(type: string, x: number, y: number, extra?: Partial<Device>) {
    const id = newId();
    const floorId = state.floorId!;
    const rot = state.lastRot[type] ?? 0;
    ed.change((d) => {
      const placed: Device = { id, floorId, type, x, y, rot, size: 1, status: 'planned', ...extra };
      if (type === 'outlet') {
        const preset = state.tool.kind === 'place' && state.tool.type === type ? state.tool.plate : undefined;
        placed.plate = clone(placed.plate ?? preset ?? defaultPlate());
      }
      d.devices.push(placed);
      if (isAccessPoint(type)) assignWireLabels(d, new Map([[id, '']]), true);
    });
    return id;
  },
  addRoom(points: Pt[]) {
    const tool = state.tool;
    const pending = tool.kind === 'room' && tool.outlineId && state.doc?.rooms.find(r =>
      r.id === tool.outlineId && r.floorId === state.floorId && r.points.length < 3);
    if (pending) {
      ed.change(d => { d.rooms.find(r => r.id === pending.id)!.points = points; });
      ed.setTool({ kind: 'select' });
      return pending.id;
    }
    const id = newId();
    const floorId = state.floorId!;
    ed.change((d) => {
      const n = d.rooms.filter((r) => r.floorId === floorId).length + 1;
      d.rooms.push({ id, floorId, name: `Room ${n}`, points } as Room);
    });
    return id;
  },
  addCable(points: Pt[]) {
    const id = newId();
    const floorId = state.floorId!;
    ed.change((d) => { d.cables.push({ id, floorId, points, color: '#0ea5e9' } as Cable); });
    return id;
  },
  deleteSelection() {
    const { sel } = state;
    if (!sel.devices.length && !sel.room && !sel.cable) return;
    ed.change((d) => {
      const ids = new Set(sel.devices);
      d.devices = d.devices.filter((x) => !ids.has(x.id));
      if (sel.room) d.rooms = d.rooms.filter((r) => r.id !== sel.room);
      if (sel.cable) d.cables = d.cables.filter((c) => c.id !== sel.cable);
    });
    setState({ sel: EMPTY_SEL });
  },
  /** Keep the selection together where possible. Reverse direction near sheet edges. */
  duplicateSelection(offset = 12) {
    const { sel, doc, readOnly, floorId } = state;
    const floor = doc?.floors.find(f => f.id === floorId);
    if (!doc || !floor || readOnly || !sel.devices.length) return;
    const selected = new Set(sel.devices);
    const originals = doc.devices.filter(d => d.floorId === floorId && selected.has(d.id));
    if (!originals.length) return;
    const bounds = originals.map(d => deviceBounds(doc, floor.widthPt, d));
    function shift(axis: 'x' | 'y', length: number) {
      const half = bounds.map(b => axis === 'x' ? b.halfWidth : b.halfHeight);
      const before = Math.min(...originals.map((d, i) => d[axis] - half[i]));
      const after = Math.min(...originals.map((d, i) => length - d[axis] - half[i]));
      const step = Math.max(offset, 2 * Math.max(...half) + offset / 2);
      return after >= step || after >= before ? step : -step;
    }
    const dx = shift('x', floor.widthPt), dy = shift('y', floor.heightPt);
    const inside = (value: number, half: number, length: number) =>
      half * 2 >= length ? length / 2 : Math.min(length - half, Math.max(half, value));
    const copies = originals.map((device, i) => {
      const copy = clone(device);
      copy.id = newId();
      copy.x = inside(device.x + dx, bounds[i].halfWidth, floor.widthPt);
      copy.y = inside(device.y + dy, bounds[i].halfHeight, floor.heightPt);
      delete copy.wireLabel;
      delete copy.status;
      delete copy.photoIds;
      delete copy.equipment;
      delete copy.mediaBoxId;
      delete copy.mediaBoxVersion;
      return copy;
    });
    ed.change(d => { d.devices.push(...copies); });
    setState({ sel: { ...EMPTY_SEL, devices: copies.map(d => d.id) }, tool: { kind: 'select' } });
  },
  updateDevices(ids: string[], fn: (d: Device) => void, snapshot = true) {
    const set = new Set(ids);
    (snapshot ? ed.change : ed.mutate)((doc) => { for (const d of doc.devices) if (set.has(d.id) && !state.hiddenTypes.includes(d.type)) fn(d); });
  },
  removeFloor(floorId: string) {
    ed.change((d) => {
      d.floors = d.floors.filter((x) => x.id !== floorId);
      d.devices = d.devices.filter((x) => x.floorId !== floorId);
      d.rooms = d.rooms.filter((r) => r.floorId !== floorId);
      d.cables = d.cables.filter((c) => c.floorId !== floorId);
    });
    ed.keepFloor();
  },
  moveFloor(floorId: string, by: -1 | 1) {
    ed.change((d) => {
      const i = d.floors.findIndex((f) => f.id === floorId);
      const j = i + by;
      if (i < 0 || j < 0 || j >= d.floors.length) return;
      [d.floors[i], d.floors[j]] = [d.floors[j]!, d.floors[i]!];
    });
  },
};
