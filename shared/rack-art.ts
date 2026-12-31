import { playerModels } from './rack-player-models';
import { interfaceModels } from './rack-interface-models';
import { modemModels } from './rack-modem-models';
import { mixerModels } from './rack-mixer-models';
import { matrixModels } from './rack-matrix-models';
import { originModels } from './rack-origin-models';
import { sourceModels } from './rack-source-models';
import { kommanderModels } from './rack-kommander-models';
import { wirelessModels } from './rack-wireless-models';
import { gatewayModels } from './rack-gateway-models';
import { processorModels } from './rack-processor-models';
import { audioModels } from './rack-audio-models';
import { receiverModels } from './rack-receiver-models';
import { powerModels } from './rack-power-models';
import { switchModels } from './rack-switch-models';
import { unifiModels } from './rack-unifi-models';
import { networkModels } from './rack-network-models';
import { avModels } from './rack-av-models';
import { starters } from './rack-models';

export const rackModels = [...starters, ...avModels, ...networkModels, ...unifiModels, ...switchModels, ...processorModels, ...receiverModels, ...powerModels, ...audioModels, ...gatewayModels, ...wirelessModels, ...originModels, ...kommanderModels, ...sourceModels,
  ...matrixModels, ...mixerModels, ...modemModels, ...interfaceModels, ...playerModels];

export interface ArtworkInput {
  name?: string | null; brand?: string | null; manufacturer?: string | null; model?: string | null; sku?: string | null;
  productUrl?: string | null; category?: string | null; rackMountable?: boolean | null; rackUnits?: number | null;
  isRackItem?: boolean | null; ru?: number | null;
}
export interface RackArtwork {
  status: 'ready' | 'pending' | 'not_required';
  referenceUrl: string | null;
  artKey: string | null;
}

// Register only reviewed renderers. A new seed, imported photo or a family
// resemblance must never silently satisfy an illustration requirement.
const reviewed = new Map<string, string>([
  'MC-TX1-RACK', 'UHD48-EX230-K', 'UHD44-EXB400R-K', 'X32 RACK', 'XR18', 'CSMA 2120',
  'UCI', 'UCK-G2-SSD', 'PoE Gateway', 'S33', 'OVRC-300-PRO', 'RB-UL4', 'MRX-5', 'MC-TX1', 'MC-RX1',
  'DP-UB820-K', 'UBPX700U', 'Fios TV One', 'Fios TV One Mini',
  'TL-SG105', 'SR1UBRUSH', 'B100S', 'HEOS AMP HS2', 'AC-MV-41', 'Renegade 2K-2', 'DDS-BTN44', 'TVAMP2',
  'KA02 I', 'KA04', 'KA18', 'KA68', 'Kommander-KA14', 'Kommander-KA28', 'Kommander-KA34', 'XLS 1502',
  'A1650', 'SUBA150', 'PROA1000.1', 'PROA1000.1D', 'PROA1000.2', 'PROA1000.4', 'PROA1200.1',
  'PROA1200.2', 'PROA125.1', 'PROA125.2', 'PROA125.4', 'PROA250.2', 'PROA250.4',
  'D850', 'B-660-MTRX-4x4', 'B-660-MTRX-8X8', 'Connect:Amp', 'A1842',
  'AN-520-RT', 'AN-220-SW-F-8-POE', 'AN-220-SW-R-8-POE', 'AN-620-SW-R-8-POE',
  'AN-210-SW-C-8-POE', 'AN-110-SW-R-8', 'AMS-1816P',
  'UNVR-G2', 'UNVR-Pro', 'UNVR-Instant', 'USW-Ultra', 'USW-Ultra-60W', 'USW-Ultra-210W',
  'Rack Mount for USW-Ultra', 'USW-Flex', 'USW-Flex-2.5G-8-PoE', 'Mobile Router',
  'USW-48-POE', 'USW-Pro-48-POE', 'USW-Pro-Max-48-POE', 'USW-Pro-XG-48-POE', 'USW-24', 'USW-Pro-XG-24',
  'UACC-Rack-Panel-Patch-Blank-24', 'WP-BPP-24', 'RK-BGP1U', 'SR-BLNK-1U', 'SR-BLNK-3U',
  'CORE 8 FLEX', 'LEA-CONNECT-354', 'ESP-880A', 'NVR-EG08POE-1U4K1', 'NVR-MX08POE-1U16MP1-10TB',
  'C4-CORE1-RMK', 'CORE Lite', 'CS168', 'LEA-CONNECT-168D',
  'UPS-2U-US', 'UPS-Tower-US', 'USP-PDU-Pro', 'OR500LCDRM1U', 'WB-250-IPW-2', 'WB-300-IP-3', 'WB-200-CE-4',
  'BLX24R/SM58-H10', 'SLXD14D-H55', 'SLXD24/B58-H55', 'SLXD24D+/B58-G57', 'SLXD24D/SM58', 'BLX14/SM31-H11',
  'UDM-Beast', 'UDM-PRO-MAX', 'UDM-SE', 'MP-M80', 'QIO-GP8X8', 'QIO-ML2X2', 'SPA-QF 60X4',
  'HEOS Link HS2', 'CINEMA 50', 'AV 20', 'AV 30', 'AU-AMB-1', 'AU-M3', 'AU-MMS-1E',
  'AVR-X3900H', 'AVR-X6800H', 'STEREO 70s', 'G5S', 'NUC13ANHi5',
  'EA-AMP-HYB-2D-1000', 'EA-COM-DSP-8-4', 'EA-300-LYNK', 'EA-MINI-5.1D-200',
  'EA-RSP-2D-200', 'EA-RSP-8D-100', 'EA-RSP-12D-100', 'TS-PAMP4-125-V2', 'TS-PAMP8-125-V2',
  'TS-SA1-200', 'DSP 2-750 MKIII', 'MA4', 'TS-AMS16', 'TS-AMS8-V2',
  'AN-220-RT', 'AN-210-SW-R-16-POE', 'AN-110-SW-R-16', 'AN-110-SW-R-24',
  'AN-220-SW-R-16-POE', 'AN-220-SW-R-24-POE', 'AN-620-SW-R-24-POE',
  'Dream Machine Pro', 'USW-16-POE', 'USW-Pro-24-POE', 'USW-Pro-Max-24-POE', 'UNVR',
  'WB-800-IPVM-12', 'WB-800-IPVM-6', 'WB-100-RSW-8', 'WB-800-FP',
  'WB-OVRC-UPS-1100-1', 'WB-OVRC-UPS-1500-1', 'CORE 1', 'CORE 3', 'CORE 5',
  'TV 4K 128 GB (Wi-Fi and Ethernet)', 'LUM-221-NVR-8CH-0T', 'LUM-221-NVR-8CH-4T',
  'AVR-X2800H', 'AVR-S970H', 'AVR-S980H', 'Core Nano', 'PROA250.1',
  'AC-MX-42', 'ClickShare C-10', 'IP2IR', 'EA-AMP-8D-70A', 'EA-DYN-8D-100',
  'EA-DYN-12D-100', 'EA-RSP-16D-100', 'SR-VENT-1U', 'SR-VENT-2U',
  'SR-SHELF-FIXED-1U', 'SR-SHELF-FIXED-1U-9D', 'SR-SHELF-FIXED-2U',
  'SR-SHELF-FIXED-2U-9D', 'SR-SHELF-2U', 'Branded panel', 'Core 110f', 'CP4', 'U1',
  'RSHA-SONOS-AMP2', 'Amp Multi Rack Mount', 'Sonos Amp Rack Mount',
].map(model => [model, model.toLowerCase().replace(/[^a-z0-9]+/g, '-')]));
reviewed.set('Port', 'sonos-port');
reviewed.set('Amp', 'sonos-amp');
reviewed.set('Amp Multi', 'sonos-amp-multi');
reviewed.set('Caséta Smart Hub', 'caseta');

const clean = (s?: string | null) => (s ?? '').replace(/SLXD(\d+D)\+/gi, 'slxd$1plus').replace(/[™®]/g, '').normalize('NFKD').toLowerCase().replace(/[^a-z0-9]/g, '');
const maker = (s?: string | null) => {
  const value = clean(s);
  if (/^(ubiquiti(networks)?(unifi)?|unifi)$/.test(value)) return 'unifi';
  if (/^(control4|c4)$/.test(value)) return 'control4';
  if (/^(qsys|qsc)$/.test(value)) return 'qsc';
  if (value === 'rdl') return 'radiodesignlabsrdl';
  if (value === 'triadspeakers') return 'triad';
  if (value === 'araknisnetworks') return 'araknis';
  if (value === 'lumasurveillance') return 'luma';
  if (value === 'barcocommercial') return 'barco';
  return value;
};
type Model = typeof starters[number];
const aliases = new Map<string, Set<Model>>();
for (const d of rackModels) {
  for (const alias of [d.model, ...(d.aliases ?? [])]) {
    for (const key of [clean(alias), clean(d.manufacturer + alias)]) {
      if (!key) continue;
      if (!aliases.has(key)) aliases.set(key, new Set());
      aliases.get(key)!.add(d);
    }
  }
}

// Resolve whole identifiers, never a substring such as "Amp" in "Amp Multi".
// Several catalogs store a reseller part number beside a descriptive model.
export function rackArtModel(input: ArtworkInput): Model | undefined {
  if (/\b(?:software|drivers?)\b/i.test(input.category ?? '')) return;
  const brand = maker(input.manufacturer || input.brand);
  const hits = new Set<Model>();
  const values = [input.sku, input.model, input.name].map(clean).filter(Boolean);
  for (const key of values) {
    for (const d of aliases.get(key) ?? []) {
      if (!brand && ['amp', 'port', 'u1', 'flex', 'mobilerouter'].includes(key)) continue;
      if (brand && maker(d.manufacturer) !== brand &&
          !(brand === 'denon' && d.model === 'HEOS AMP HS2') &&
          !(brand === 'heos' && d.model === 'HEOS Link HS2') &&
          !(brand === 'sonos' && d.manufacturer === 'RackStackMount') &&
          !(brand === 'elitecoreaudio' && d.model === 'Branded panel')) continue;
      hits.add(d);
    }
  }
  if (hits.size !== 1) return;
  const d = [...hits][0]!;
  if (input.model && ![input.sku, input.model].some(id => aliases.get(clean(id))?.has(d))) return;
  // Cable Internet is a modem and OvrC bundles a hub with its license.
  const title = [input.name, input.model, input.sku].join(' ')
    .replace(/\bCable (?:Internet|Modem)\b/gi, '')
    .replace(/\bLifetime License\b/gi, d.model === 'OVRC-300-PRO' ? '' : 'license');
  if (d.category !== 'accessories' && d.model !== 'WB-100-RSW-8' && /\b(?:mount|bracket|stand|cover|rack kit|replacement|flasher|adapter|remote|cable|license)\b/i.test(title)) return;
  return d;
}

function needsArt(input: ArtworkInput) {
  if (input.isRackItem || input.rackMountable || (input.rackUnits ?? input.ru ?? 0) > 0) return true;
  const text = [input.brand, input.manufacturer, input.name, input.model, input.sku, input.category].join(' ');
  if (/\b(?:software|drivers?|licenses)\b/i.test(input.category ?? '')) return false;
  // A manufacturer name (Cable Matters) must not hide a physical patch panel.
  if (/\bpatch pann?el\b(?![ -]rack)/i.test(text) && !/\b(?:patch cords?|replacement|wall mount|keystone jack)\b/i.test(text)) return true;
  if (/^totalmount$/.test(maker(input.manufacturer ?? input.brand)) ||
      /\b(?:switch flex utility|travel router|mesh wi-fi|single room bundle|usb wi-fi|mini wall rack)\b/i.test(text)) return false;
  if (/\b(?:labor|service fee|license|programming|patch cord|power cord|cable|drivers?|rack screws?|wall-mounted rack|patch panel rack|open-frame rack|USB Wi-Fi|router 3-pack|rack rails?|access point|in-wall|outdoor speaker|wall mount|rack cabinet)\b/i.test(text)) return false;
  if (/\b(?:network switches|network video recorders|rack accessories|power conditioners|av receivers|amplifiers|power amplifiers|rack mounted|rack hardware)\b/i.test(input.category ?? '')) return true;
  if (/\b(?:rack[ -]?(?:mount(?:ed|able)?|shelf|panel|pdu|strip|ups|vent|blank|device)|\d+\s*u\b.*(?:shelf|vent|blank|panel|mount)|patch panel|pdu|wattbox|shelf.*\d+\s*u|network switch|ethernet switch|poe\+* switch|\d+[ -]port\b.*switch|router|nvr|dvr|avr|av receiver|matrix switcher|hdmi[ ™-]+(?:extender )?matrix|ovrc pro hub|rack encoder|rack mixer|digital rack|mixer[ -]amplifier|roku[ -]+ultra|fios tv one|blu[ -]?ray player|audio processor|dsp|power amplifier|digital amplifier|multi[ -]?channel amplifier|streaming amplifier|ups|apple tv|sonos[- ]+(?:amp|port)|control4 core|mini pc)\b/i.test(text)) return true;
  return /\b(?:AN-\d+-(?:SW|RT)|C4-CORE|EA-(?:AMP|DYN|RSP)-|SR-(?:SHELF|VENT)-|WB-800-IPVM-|USW-|AVR-)/i.test(text);
}

export function rackArtwork(item: ArtworkInput): RackArtwork {
  const match = rackArtModel(item);
  const artKey = match && reviewed.get(match.model);
  const referenceUrl = match?.productUrl ?? item.productUrl ?? null;
  if (artKey && (match?.productUrl || match?.model === 'Branded panel')) return { status: 'ready', artKey, referenceUrl };
  return { status: match || needsArt(item) ? 'pending' : 'not_required', referenceUrl, artKey: null };
}
