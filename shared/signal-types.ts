// Connector identity is independent of the printed label, assigned role and rack U.
export type SignalKind = 'hdmi' | 'hdmiCat' | 'avip' | 'optical' | 'coax' | 'analog' | 'balanced' | 'sub' | 'speaker' | 'distributed' | 'ir' | 'serial' | 'relay' | 'contact' | 'trigger' | 'usb' | 'aes' | 'video' | 'antenna' | 'other';
export interface SignalPort {
  id: string;
  label: string;
  kind: SignalKind;
  direction: 'in' | 'out' | 'both';
  connector?: string;
  note?: string;
  face?: 'front' | 'rear' | 'side';
  // Mutually exclusive uses of the same physical jack or amplifier channels.
  manual?: boolean;
  claims?: string[];
  // Protocol group for proprietary links.
  protocol?: string;
  arc?: 'arc' | 'earc';
}
export interface SignalProfile {
  label: string;
  ports: SignalPort[];
  maxPowered?: number;
  source?: string;
  note?: string;
  // Multiple chassis in one kit appear as distinct endpoints.
  part?: string;
}
export interface SignalIdentity { brand: string; model: string; sku: string; name: string; category: string }
// Limited to public technical facts, never arbitrary text or complete catalog records.
export interface PortEvidence {
  groups: Omit<import('./catalog-specs').PortEvidence,'field'|'value'>[];
  conflicts: string[];
  url: string;
  sheet?: string;
}
export interface SignalUnit extends SignalProfile {
  portEvidence?:PortEvidence;
  id: string;
  name: string;
  sourceKey: string;
  placementId?: string;
  location?: string;
  review?: boolean;
  speaker?: import('./rack-wiring').RackEndpoint['speaker'];
  peer?: PeerRack;
}
export interface Terminal { unit: string; port: string }
export interface PeerRack { id:string; name:string; locked:boolean }
export const inspectionStates = ['planned','landed','tested','review'] as const;
export type InspectionState = typeof inspectionStates[number];
export const inspectionLabels = {planned:'Planned', landed:'Landed', tested:'Tested', review:'Needs review'} as const;
export interface InspectionEdit { terminal:Terminal; inspection:{state:InspectionState; note?:string} }
// AWG / conductor count. Only explicit selections belong on a saved link.
export const SPEAKER_WIRES = ['16/2','16/4','14/2','14/4','12/2','12/4','18/2','18/4'] as const;
export type SpeakerWire = typeof SPEAKER_WIRES[number];
export interface SpeakerWireEdit { terminal: Terminal; speakerWire: SpeakerWire | null }
export interface SignalLink {
  speakerWire?: SpeakerWire;
  owner?: PeerRack;
  frozenBy?: string;
  circuit?: import('./signal-circuit').SignalCircuit;
  inspection?: InspectionEdit['inspection'] & { at:string; by:string };
  from: Terminal;
  to: Terminal;
  label?: string;
  // Preserved for review if a device is removed.
  issue?: string;
  description?: string;
}
export interface SignalPlan {
  /** Project-wide planned speaker wire options. Never proof of a specific cable on a run. */
  speakerWires?: SpeakerWire[];
  units: SignalUnit[];
  links: SignalLink[];
  routes?: import('./signal-routing').SignalRoute[];
}
export interface SignalEdit {
  terminal: Terminal;
  connect: Terminal | null;
  label?: string;
  speakerWire?: SpeakerWire | null;
}
export const FIELD_TYPES = ['hdmi','optical','coax','analog','balanced','sub','speaker','distributed','ir','serial','relay','contact','trigger','usb','antenna','video','aes'] as const;
export interface FieldPortEdit {
  unit: string;
  fieldPort: { kind: typeof FIELD_TYPES[number]; label: string; direction: 'in'|'out'|'both'; face: 'front'|'rear'|'side'; arc?: 'arc'|'earc' } | null;
  remove?: string;
}
export type SignalChange = SignalEdit | SpeakerWireEdit | FieldPortEdit | InspectionEdit | import('./signal-routing').RouteEdit
  | {terminal:Terminal; circuit:import('./signal-circuit').SignalCircuit|null};

export const signalNames: Record<SignalKind,string> = {
  hdmi: 'HDMI', hdmiCat: 'HDMI extender', avip: 'AV over IP', optical: 'Optical', coax: 'Digital coax',
  analog: 'Analog audio', balanced: 'Balanced audio', sub: 'Subwoofer', speaker: 'Speaker',
  distributed: 'Distributed audio', ir: 'IR', serial: 'Serial', relay: 'Relay', contact: 'Contact',
  trigger: 'Trigger', usb: 'USB', aes: 'AES', video: 'Video', antenna: 'Antenna', other: 'Other',
};
