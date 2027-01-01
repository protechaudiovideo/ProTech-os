import type { WiringSocket } from './rack-wiring';

/** Response-only location of a saved Floor Plans symbol. No PDF or storage credentials. */
export interface FloorLink {
  planId: string;
  planVersion: number;
  planName: string;
  deviceId: string;
  deviceName: string;
  floorId: string;
  floorName: string;
  roomId: string | null;
  roomName: string | null;
  wireLabel: string;
  href: string;
}

export type FloorLinks = Record<string, FloorLink>;

/** Use the run marked on the wire before a socket's custom name. Never infer a
 * wire code from an automatically generated device name or room description. */
export function socketWireCode(socket: WiringSocket) {
  return socket.path?.run?.trim() || (socket.autoLabel != null ? socket.label.trim() : undefined);
}

export function floorLink(links: FloorLinks | undefined, label: string | undefined): FloorLink | undefined {
  const code = label?.trim();
  return code && links && Object.hasOwn(links, code) ? links[code] : undefined;
}

export function socketFloorLink(links: FloorLinks | undefined, socket: WiringSocket) {
  return floorLink(links, socketWireCode(socket));
}
