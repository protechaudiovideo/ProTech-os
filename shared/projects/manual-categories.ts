// Product manual categories (D-51: Ben wants manuals "sorted and ... filter them by object type — networking,
// sound, TVs"). Every manual gets one category: worked out from its name (and file name) by the deterministic
// keyword and brand rules below when it is added, or when an old row has none yet; an admin can change it.

export const MANUAL_CATEGORIES = ['networking', 'audio', 'video', 'control', 'power', 'cameras', 'shades', 'other'] as const;
export type ManualCategory = (typeof MANUAL_CATEGORIES)[number];

export const MANUAL_CATEGORY_LABELS: Record<ManualCategory, string> = {
  networking: 'Networking',
  audio: 'Audio',
  video: 'TVs & video',
  control: 'Control',
  power: 'Power',
  cameras: 'Cameras',
  shades: 'Shades',
  other: 'Other',
};

export function isManualCategory(value: unknown): value is ManualCategory {
  return typeof value === 'string' && (MANUAL_CATEGORIES as readonly string[]).includes(value);
}

// A term matches as a whole word: letters may not touch it on either side, digits and punctuation may
// ("C4-16AMP3" is an amp, "AN-510-AP-I" an access point, "clamp" is not an amp).
const words = (...terms: string[]) => new RegExp(`(?<![a-z])(?:${terms.join('|')})(?![a-z])`, 'i');

// The rules run in this order and the first that matches wins, so the more specific kinds come first:
// shades before control (Lutron makes both), power before networking (WattBox is "IP" power), cameras before
// networking (UniFi Protect), lighting controls before networking (a Lutron dimmer "switch" is not a network
// switch), audio before video (a soundbar or speaker mount is audio), and the control brands last (a Control4 amp
// is audio, a Control4 access point is networking).
const RULES: Array<[ManualCategory, RegExp]> = [
  ['shades', words('shades?', 'blinds?', 'drape(?:s|ry)?', 'draperies', 'curtains?', 'somfy', 'hunter ?douglas', 'power ?view', 'sivoia', 'qmotion', 'roller ?shades?', 'window treatments?')],
  ['power', words('wattbox', 'wb-\\d+', 'ups', 'surge', 'pdu', 'power conditioners?', 'power strips?', 'battery backup', 'panamax', 'furman', 'apc', 'power distribution', 'power management')],
  ['cameras', words('cameras?', 'cams?', 'nvrs?', 'dvrs?', 'luma', 'doorbells?', 'hikvision', 'dahua', 'axis', '2n', 'intercoms?', 'surveillance', 'unifi protect', 'video doorbell')],
  ['control', words('dimmers?', 'keypads?', 'remotes?', 'remote controls?', 'touch ?screens?', 'touch ?panels?', 'thermostats?', 'lighting', 'light switch(?:es)?', 'lutron', 'caseta', 'radio ?ra ?\\d?', 'homeworks', 'vantage')],
  ['networking', words('switch(?:es)?', 'routers?', 'access points?', 'aps?', 'waps?', 'wi-?fi', 'wireless', 'mesh', 'poe', 'network(?:ing)?', 'firewalls?', 'modems?', 'ethernet', 'araknis', 'unifi', 'ubiquiti', 'luxul', 'ruckus', 'eero', 'netgear', 'cisco', 'meraki', 'pakedge', 'tp-?link', 'omada', 'gigabit')],
  ['audio', words('speakers?', 'subwoofers?', 'subs?', 'amps?', 'amplifiers?', 'sound ?bars?', 'soundbars?', 'receivers?', 'avr', 'audio', 'streamers?', 'in-?ceiling', 'in-?wall', 'loudspeakers?', 'sonos', 'sonance', 'ambisonic', 'adept', 'episode', 'bose', 'klipsch', 'polk', 'denon', 'marantz', 'yamaha', 'triad', 'origin acoustics', 'james loudspeaker', 'bowers', 'b&w', 'paradigm', 'speakercraft', 'niles', 'russound', 'bluesound', 'jbl', 'definitive technology', 'martin logan', 'kef', 'rotel', 'nad', 'anthem', 'mcintosh')],
  ['video', words('tvs?', 'televisions?', 'displays?', 'monitors?', 'projectors?', 'projection', 'screens?', 'mounts?', 'hdmi', 'hdbaset', 'matrix', 'video', 'extenders?', 'baluns?', 'oled', 'qled', 'samsung', 'lg', 'sony', 'hisense', 'tcl', 'vizio', 'epson', 'jvc', 'sanus', 'strong', 'chief', 'seura', 'just add power', 'atlona', 'kaleidescape', 'apple tv', 'roku', 'binary', 'snap ?av')],
  ['control', words('control4', 'c4', 'crestron', 'savant', 'urc', 'rti', 'josh(?:\\.ai)?', 'controllers?', 'automation', 'home control', 'smart home')],
];

/** The category a manual's name (and file name) points to; 'other' when nothing matches. */
export function classifyManual(name: string, fileName?: string | null): ManualCategory {
  const text = [name, fileName && fileName !== '__link__' ? fileName.replace(/\.pdf$/i, '') : '']
    .join(' ')
    .replace(/[_]+/g, ' ');
  for (const [category, pattern] of RULES) if (pattern.test(text)) return category;
  return 'other';
}
