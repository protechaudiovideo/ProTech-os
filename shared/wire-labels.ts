import { resolve } from './signal-wiring';
import type { SignalUnit, SignalPlan, SignalLink } from './signal-types';

// Format for display only. Keep the original labels for edits, Floor Plans
// lookups, model matching and checks against previously saved wiring.
const spellings = new Map([
  'AC', 'AP', 'ARC', 'AV', 'AVR', 'Cat5e', 'Cat6', 'Cat6A', 'DC', 'DVR', 'eARC',
  'HDBaseT', 'HDMI', 'IR', 'IP', 'LAN', 'LED', 'LG', 'NVR', 'PDU', 'PoE', 'QSC',
  'RCA', 'RJ45', 'SFP', 'TV', 'UHD', 'UniFi', 'UPS', 'USB', 'WAN', 'WAP', 'WattBox', 'XLR',
].map(word => [word.toLowerCase(), word]));

export function wireTitle(value: string): string {
  return value.trim().replace(/\s+/g, ' ').replace(/[\p{L}\d]+(?:[-_’'][\p{L}\d]+)*/gu, token => {
    // Preserve identifiers such as KIT-SP2 and AN-620-SW-R-24-POE.
    if (/^[A-Z\d]+(?:[-_][A-Z\d]+)+$/.test(token)) return token;
    return token.replace(/[\p{L}\d]+(?:['’][\p{L}]+)*/gu, word => {
      const known = spellings.get(word.toLowerCase());
      if (known) return known;
      if (/^\d/.test(word) || /[a-z][A-Z]/.test(word)) return word;
      return word[0].toUpperCase() + word.slice(1);
    });
  });
}

// Only verified Origin Director products qualify from a model name alone.
// https://originacoustics.com/product/director-d85/ and the matching Director
// product pages for D65, D83, D83A, D87, D89 and D101.
const director = /^(?:Origin(?: Acoustics)? (?:Director )?|Director )D(?:65|83A?|85|87|89|101)$/i;

function speakerType(device: string) {
  if (/\b(?:subwoofers?|sub woofer|passive sub|powered sub)\b/i.test(device)) return 'Subwoofer';
  if (/\blandscape\b/i.test(device)) return 'Landscape Speaker';
  if (/\b(?:outdoor|exterior|patio)\b/i.test(device)) return 'Outdoor Speaker';
  if (/\bpendant\b/i.test(device)) return 'Pendant Speaker';
  if (/\bin[- ]?wall\b/i.test(device)) return 'In-Wall Speaker';
  if (/\b(?:in[- ]?)?ceiling\b/i.test(device) || director.test(device)) return 'In-Ceiling Speaker';
  return 'Speaker';
}

// Scope the type to the device portion. A room named "Outdoor Kitchen" must
// not change the loudspeaker type. Preserve room hierarchy and repeat numbers.
function parts(value: string) {
  const split = /\s+[-–—]\s+/.exec(value);
  return split
    ? { device:value.slice(0,split.index), room:value.slice(split.index+split[0].length) }
    : { device:value, room:'' };
}

function named(type: string, room: string) {
  return room ? type + ' – ' + wireTitle(room) : type;
}

export function wireName(value: string): string {
  const {device, room} = parts(value.trim());
  if (director.test(device) || /\b(?:loudspeakers?|speakers?|subwoofers?)$/i.test(device)) {
    return named(speakerType(device),room);
  }
  return wireTitle(value);
}

export function speakerWireName(unit: SignalUnit): string {
  // planSignals appends the duplicate index to name, not location or label.
  const name = unit.name.replace(/^U\d+ · /, '');
  const suffix = unit.label && name.startsWith(unit.label) ? name.slice(unit.label.length) : '';
  const number = /^ \d+$/.test(suffix) ? suffix : '';
  const { device, room } = parts(name);
  const type = unit.speaker?.sub || unit.ports.some(p=>p.protocol==='passive-sub' && p.direction==='in')
    ? 'Subwoofer' : speakerType(number ? unit.label : device);
  return named(type, room || unit.location || '') + number;
}

// Explicit installer text wins. Keep both physical terminals on the detailed
// drawing even when the wire label only needs the destination and room.
export function signalWireLabel(plan: SignalPlan, link: SignalLink): string {
  if (link.label?.trim()) return wireTitle(link.label);
  const target = resolve(plan, link.to);
  if (!target) return 'Unavailable Terminal';
  const { unit, port } = target;
  return port.kind === 'speaker' || port.kind === 'distributed'
    ? speakerWireName(unit) : wireName(unit.name);
}
