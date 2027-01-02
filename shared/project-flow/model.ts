// Shared, read-only projection of the current rack wiring. IDs are local to
// this diagram. Never use a rendered device name to join two pieces of gear.
import type { RackDoc } from '../rackbuilder-rules';
import type { RackEndpoint, WiringPlan as RackWiring } from '../rack-wiring';

export const layers = ['video', 'audio', 'speaker', 'network', 'control', 'power', 'other'] as const;
export type Layer = typeof layers[number];
export type FlowRack = {
  id:string; name:string; locked:boolean; version:number;
  wiring:RackWiring; doc:RackDoc; endpoints:RackEndpoint[];
};
export type Device = {
  id:string; name:string; model:string; room:string;
  role:'source'|'receiver'|'display'|'speaker'|'sub'|'switch'|'router'|'access-point'|'power'|'control'|'rack'|'other';
  rack?:string; rackId?:string; placementId?:string;
  note?:string;
};
export type End = {device:string; port:string|null};
export type Cable = {
  id:string; from:End; to:End; layer:Layer; type:string;
  paths:string[]; rackId:string; label?:string; note?:string;
  locked?:boolean; state:'suggested'|'open'|'confirmed';
  status?:string;
  // IDs of known upstream cables, e.g. selected matrix inputs or a switch uplink.
  upstream?:string[];
  circuit?:string;
};
export type WiringPlan = {
  racks:Pick<FlowRack,'id'|'name'|'locked'|'version'>[];
  devices:Device[]; cables:Cable[];
};
export type DrawingOptions = {
  selected?:string; mobile?:boolean;
};
