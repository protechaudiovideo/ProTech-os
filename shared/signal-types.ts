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
export interface SignalUnit extends SignalProfile {
  id: string;
  name: string;
  sourceKey: string;
  placementId?: string;
  location?: string;
  review?: boolean;
}
export interface Terminal { unit: string; port: string }
export interface SignalLink {
  from: Terminal;
  to: Terminal;
  label?: string;
  // Preserved for review if a device is removed.
  issue?: string;
  description?: string;
}
export interface SignalPlan { units: SignalUnit[]; links: SignalLink[] }
export interface SignalEdit { terminal: Terminal; connect: Terminal | null; label?: string }
export const FIELD_TYPES = ['hdmi','optical','coax','analog','balanced','sub','speaker','distributed','ir','serial','relay','contact','trigger','usb','antenna','video','aes'] as const;
export interface FieldPortEdit {
  unit: string;
  fieldPort: { kind: typeof FIELD_TYPES[number]; label: string; direction: 'in'|'out'|'both'; face: 'front'|'rear'|'side'; arc?: 'arc'|'earc' } | null;
  remove?: string;
}
export type SignalChange = SignalEdit | FieldPortEdit;

export const signalNames: Record<SignalKind,string> = {
  hdmi: 'HDMI', hdmiCat: 'HDMI extender', avip: 'AV over IP', optical: 'Optical', coax: 'Digital coax',
  analog: 'Analog audio', balanced: 'Balanced audio', sub: 'Subwoofer', speaker: 'Speaker',
  distributed: 'Distributed audio', ir: 'IR', serial: 'Serial', relay: 'Relay', contact: 'Contact',
  trigger: 'Trigger', usb: 'USB', aes: 'AES', video: 'Video', antenna: 'Antenna', other: 'Other',
};
