import { NETWORK_HARDWARE } from './network-hardware';
import { rackArtModel, rackModels, type ArtworkInput } from './rack-art';
import { avrProfiles } from './signal-avr';
import { controlProfiles } from './signal-control';
import { proProfiles } from './signal-pro';
import { soundProfiles } from './signal-sound';
import { sourceProfiles } from './signal-source';
import { videoProfiles } from './signal-video';
import type { SignalProfile } from './signal-types';

type Face = 'front' | 'rear';
export interface NetworkConnector {
  id: string;
  label: string;
  role: 'wan' | 'lan' | 'network' | 'ups' | 'accessory' | 'coax' | 'bypass';
  media: 'copper' | 'fiber' | 'coax' | 'serial';
  number?: number;
  speed?: number; // Mbps
  format?: 'sfp' | 'sfp+' | 'sfp28';
  note?: string;
  /** The second socket on a shared interface cannot be used at the same time. */
  combo?: string;
  /** Still inspectable on the drawing, excluded from cable assignment. */
  reference?: boolean;
  face?: Face;
}

export interface NetworkProfile {
  model: string;
  source: string;
  face: Face;
  ports: NetworkConnector[];
  modem?: boolean;
  positionUnknown?: boolean;
  /** Only the Amp has a reviewed downstream role here. No fixed in/out jack. */
  sonos?: 'amp' | 'player';
}

const c4 = 'https://docs.control4.com/docs/product/';
const wb = 'https://www.snapav.com/wcsstore/ExtendedSitesCatalogAssetStore/attachments/documents/PowerManagement/ManualsAndGuides/';
const ui = 'https://techspecs.ui.com/unifi/';
const guide = (n: number) => c4 + 'araknis-' + n + '-router/quick-start-guide/english/latest/#page=5';
const rear = (model: string, source: string, ...ports: NetworkConnector[]): NetworkProfile =>
  ({ model, source, face: 'rear', ports });
const ethernet = (speed?: number, label = 'Network', n = 1): NetworkConnector =>
  ({ id: 'network-' + n, label, role: 'network', media: 'copper', speed });
const copper = (role: 'lan' | 'wan', number: number, speed: number, label = role.toUpperCase() + ' ' + number): NetworkConnector =>
  ({ id: role + '-' + number, label, role, media: 'copper', number, speed });
const fiber = (role: 'lan' | 'wan' | 'network', number: number, speed: number): NetworkConnector => {
  const format = speed === 25000 ? 'sfp28' : speed === 10000 ? 'sfp+' : 'sfp';
  const label = (role === 'network' ? '' : role.toUpperCase() + ' ' + number + ' · ') + format.toUpperCase();
  return { id: role + '-' + number, role, label, number: role === 'network' ? undefined : number, speed, format, media: 'fiber' };
};

// The planner already verifies LAN speeds, media and physical numbers. Restore
// the dedicated Internet jacks it intentionally excludes from LAN capacity.
// https://dl.ui.com/qsg/UDM-Pro/UDM-Pro_EN.html#_Hardware_Overview
function dream(model: string): NetworkProfile | undefined {
  const sku = model === 'Dream Machine Pro' ? 'UDM-PRO' : model.toUpperCase();
  const device = NETWORK_HARDWARE.find(d => d.kind === 'gateway' && d.sku.toUpperCase() === sku);
  if (!device?.ports) return;
  const beast = sku === 'UDM-BEAST';
  const ports = device.ports.map(p => {
    const speed = Math.max(...p.rates);
    if (p.media === 'fiber') return fiber('lan', p.number, speed);
    const port = copper('lan', p.number, speed);
    if (p.watts) port.note = p.poe + ' output';
    return port;
  });
  ports.push(copper('wan', beast ? 10 : 9, beast ? 10000 : sku === 'UDM-PRO' ? 1000 : 2500),
    fiber('wan', beast ? 13 : 10, beast ? 25000 : 10000));
  for (const p of ports) if (p.role === 'wan') p.note = 'Confirm the active WAN port in UniFi. Port roles can be reassigned.';
  return { model, source: device.source, face: 'front', ports: ports.sort((a,b) => a.number! - b.number!) };
}

const ups = (): NetworkConnector => ({
  id: 'ups-1', label: 'UPS Link', role: 'ups', media: 'serial',
  note: 'Connect directly to the WattBox interface on the UPS. Keep this cable off the network switch.',
});
const accessory = (): NetworkConnector => ({
  id: 'accessory-1', label: 'Accessory', role: 'accessory', media: 'serial',
  note: 'Connect to a green PDU jack on a WB-800-FP faceplate. Keep this cable off the network switch.',
});
const bypass = (id: string, label: string, note: string): NetworkConnector =>
  ({ id, label, role: 'bypass', media: 'copper', reference: true, note });
const coax = (): NetworkConnector => ({ id: 'coax-1', label: 'Cable in', role: 'coax', media: 'coax', face: 'rear', reference: true, note: 'Provider cable feed.' });
const surge = () => ['In','Out'].map(dir =>
  bypass('surge-' + dir.toLowerCase(), 'Surge ' + dir.toLowerCase(), 'Pass-through surge protection only. Use the management jack for network control.'));
const camera = (count: number, speed?: number): NetworkConnector[] => Array.from({ length: count }, (_, i) => ({
  id: 'camera-' + (i + 1), label: 'Camera PoE ' + (i + 1), number: i + 1, role: 'lan', media: 'copper',
  reference: true, speed, note: 'Dedicated camera connection. Use the recorder uplink for the LAN.',
}));

// Use the same manufacturer sources and labels as the signal maps. These
// specific models have reviewed Ethernet sockets on their drawings. Other
// RJ45 connectors (serial, HDBaseT, mic controls, AES50) stay in Signals.
const models = new Map<string, typeof controlProfiles>();
function register(resolve: typeof controlProfiles, names: string[]) {
  for (const model of names) models.set(model, resolve);
}
register(avrProfiles, ['AVR-X2800H','AVR-S970H','AVR-S980H','AVR-X3900H','AVR-X6800H',
  'CINEMA 50','STEREO 70s','AV 20','AV 30','EA-MINI-5.1D-200']);
register(controlProfiles, ['CORE Lite','CORE 1','CORE 5','CP4','Core 110f v2','EA-COM-DSP-8-4','MP-M80','SPA-QF 60X4',
  'CORE 8 FLEX','Core 110f','Core Nano','QIO-GP8X8','QIO-ML2X2']);
register(proProfiles, ['CS168','DSP 2-750 MKIII','ESP-880A','HEOS AMP HS2','KA02 I','KA04','KA18',
  'KA68','Kommander-KA28','Kommander-KA34','LEA-CONNECT-354','LEA-CONNECT-168D','MA4',
  'EA-300-LYNK','X32 RACK','XR18']);
register(soundProfiles, ['Port','Connect:Amp','EA-AMP-HYB-2D-1000','EA-RSP-2D-200','EA-RSP-8D-100','EA-RSP-12D-100','EA-RSP-16D-100',
  'PROA125.1','PROA125.2','PROA125.4','PROA250.1','PROA250.2','PROA250.4','PROA1000.1','PROA1000.1D',
  'PROA1000.2','PROA1000.4','PROA1200.1','PROA1200.2','TS-AMS16','TS-AMS8-V2','TS-SA1-200']);
register(sourceProfiles, ['UNVR-G2','LUM-221-NVR-8CH-0T','LUM-221-NVR-8CH-4T','NVR-EG08POE-1U4K1','NVR-MX08POE-1U16MP1-10TB',
  'AU-M3','AU-MMS-1E','B100S','Fios TV One','Fios TV One Mini','G5S','HEOS Link HS2','NUC13ANHi5',
  'SLXD14D-H55','SLXD24/B58-H55','SLXD24D+/B58-G57','SLXD24D/SM58']);
register(videoProfiles, ['A1842','A2169','TV 4K 128 GB (Wi-Fi and Ethernet)','AC-MX-42','AC-MV-41','B-660-MTRX-4x4','B-660-MTRX-8X8','ClickShare C-10',
  'DP-UB820-K','UBPX700U','UHD44-EXB400R-K','UHD48-EX230-K']);

// Signal-only drawings may exist before there is a rack elevation. Keep
// those exceptions narrow. Do not allow a family name or a different SKU
// (notably Apple TV A2737 without Ethernet) to borrow the drawing.
const signalOnly = [
  { manufacturer:'Apple', model:'A2169', category:'source', ru:null, productUrl:'https://support.apple.com/en-us/111922' },
  { manufacturer:'Q-SYS', model:'Core 110f v2', category:'processing', ru:null,
    productUrl:'https://help.qsys.com/Content/Hardware/Processing/Core_110f.htm' },
];
export function networkModel(model: string) {
  return rackModels.find(d => d.model === model) ?? signalOnly.find(d => d.model === model);
}

const signalCache = new Map<string, SignalProfile>();
export function networkTerminalProfile(model: string): SignalProfile | undefined {
  const resolve = models.get(model);
  if (!resolve || signalCache.has(model)) return signalCache.get(model);
  const device = networkModel(model);
  if (!device) return;
  const profiles = resolve({ brand: device.manufacturer, model, name: model, category: device.category, sku: '' });
  // Multi-unit OREI kits have an IP jack on the matrix only.
  const profile = profiles.length === 1 ? profiles[0] : profiles.find(p => p.part === 'tx');
  if (profile) signalCache.set(model, profile);
  return profile;
}

// Do not infer a jack from a category, an AC outlet count or the presence of
// an RJ45 outline. Alias and accessory exclusions match the elevation exactly.
export function networkConnectors(item: ArtworkInput): NetworkProfile | undefined {
  const exact = signalOnly.find(d => d.model.toLowerCase() === item.model?.trim().toLowerCase() &&
    d.manufacturer.toLowerCase() === (item.manufacturer || item.brand)?.trim().toLowerCase());
  if (exact && ((item.sku && item.sku.trim().toLowerCase() !== exact.model.toLowerCase()) ||
    /\b(?:accessor(?:y|ies)|adapter|software|driver|mount|bracket|remote|case|cover|stand|replacement|cable)\b/i.test(
      [item.name,item.category].join(' ')))) return;
  const device = exact ?? rackArtModel(item);
  if (!device) return;
  const { model, productUrl } = device;
  const source = productUrl ?? '';
  switch (model) {
    case 'AN-220-RT':
      return rear(model, guide(220), copper('lan', 1, 2500, 'LAN'), copper('wan', 1, 2500, 'WAN'));
    case 'AN-520-RT': {
      // LAN 2 defaults to LAN. WAN mode must be enabled explicitly (manual p. 23).
      const combo = { combo: 'lan-2', note: 'Use either SFP or RJ45 for LAN 2. Verify WAN mode before using this as WAN 2.' };
      return rear(model, guide(520), copper('lan', 1, 2500, 'LAN'), copper('wan', 1, 2500, 'WAN'),
        { ...fiber('lan', 2, 1000), ...combo, id: 'lan-2-sfp', label: 'LAN 2 / WAN 2 · SFP' },
        { ...copper('lan', 2, 1000, 'LAN 2 / WAN 2 · RJ45'), ...combo });
    }
    case 'Dream Machine Pro':
    case 'UDM-SE':
    case 'UDM-PRO-MAX':
    case 'UDM-Beast':
      return dream(model);
    case 'WB-800-IPVM-12':
      return rear(model, wb + 'WB-800-IPVM-12_QSG.pdf#page=3', ups(), accessory(), ethernet());
    case 'WB-800-IPVM-6':
      // Six-outlet models reverse the network and UPS jack positions.
      return rear(model, wb + 'WB-800-IVPM-6_QSG.pdf#page=2', ethernet(), accessory(), ups());
    case 'WB-800-FP':
      return rear(model, wb + '200-00731-A_WB-800-FP-QSG_DraftM.pdf#page=4',
        ...[1,2,3].map((number): NetworkConnector => ({
          id: 'pdu-' + number, label: 'PDU ' + number, number, role: 'accessory', media: 'serial',
          note: 'Green jack for the Accessory port on an 800 Series PDU.',
        })),
        ...[1,2].map((number): NetworkConnector => ({
          id: 'reserved-' + number, label: 'Accessory ' + number, number, role: 'accessory', media: 'serial',
          reference: true, note: 'Reserved for future use. Connect the PDU to a green jack.',
        })));
    case 'WB-OVRC-UPS-1100-1':
    case 'WB-OVRC-UPS-1500-1':
      return rear(model, wb + 'WB-OVRC-UPS_Manual.pdf#page=2', {
        id: 'interface-1', label: 'WattBox interface', role: 'ups', media: 'serial',
        note: 'Connect directly to UPS Link on the WattBox PDU. Keep this cable off the network switch.',
      });
    case 'WB-250-IPW-2': return rear(model, source, ethernet(100));
    case 'WB-300-IP-3': return rear(model, wb + 'WB-300-IP-3_Manual.pdf#page=2', ethernet(), ups());
    case 'USP-PDU-Pro':
      return { model, source: ui + 'accessories/usp-pdu-pro', face: 'front', ports: [
        { ...ethernet(100, 'Management 21'), number: 21 },
        ...[22,23,24].map((number): NetworkConnector => ({
          ...bypass('bypass-' + number, 'Bypass ' + number, 'Covered bypass jack. Use port 21 for network management.'),
          number, speed: 1000, face: number === 24 ? 'rear' : 'front',
        })),
      ] };
    case 'UPS-2U-US':
    case 'UPS-Tower-US':
      return rear(model, ui + 'integrations/' + model.toLowerCase(), ethernet(100, 'Management'), ...surge());
    case 'UNVR':
    case 'UNVR-Pro':
    case 'UNVR-G2':
      return { model, source, face: model === 'UNVR-Pro' ? 'front' : 'rear',
        ports: [ethernet(model === 'UNVR-G2' ? 2500 : 1000, 'Network · RJ45'), fiber('network', 2, 10000)] };
    case 'UNVR-Instant':
      return rear(model, source, ethernet(1000, 'Uplink'), ...camera(6, 1000));
    case 'LUM-221-NVR-8CH-0T':
    case 'LUM-221-NVR-8CH-4T':
      return rear(model, source, ethernet(1000, 'LAN'), ...camera(8));
    case 'NVR-EG08POE-1U4K1':
    case 'NVR-MX08POE-1U16MP1-10TB':
      return rear(model, source, ethernet(model.startsWith('NVR-EG') ? 100 : 1000, 'LAN'), ...camera(8, 100));
    case 'PoE Gateway':
      return { model, source, face: 'front', ports: Array.from({ length: 10 }, (_, i) => ({
        ...copper('lan', i + 1, i < 8 ? 2500 : 10000, 'Port ' + (i + 1)),
        note: (i < 8 ? 'PoE+ output. ' : '') + 'Auto-sensing. Verify which jack is in use for the Internet connection.',
      })) };
    case 'UCI':
      return { model, source, modem: true, face: 'front', ports: [ethernet(2500, '2.5 GbE'), coax()] };
    case 'S33':
      return { modem: true, ...rear(model, source, ethernet(2500, '2.5 GE'),
        { ...ethernet(1000, '1 GE', 2), note: 'Check ISP support before using the second Ethernet port.' }, coax()) };
    case 'UCK-G2-SSD': return rear(model, source, ethernet(1000, 'Ethernet · PoE in'));
    case 'OVRC-300-PRO':
    case 'CP4':
    case 'A2169':
    case 'A1842':
    case 'TV 4K 128 GB (Wi-Fi and Ethernet)':
      return rear(model, source, ethernet(1000));
    case 'CORE 1':
    case 'CORE 3':
      return rear(model, c4 + 'core-' + model.slice(-1) + '/dealer-installation-guide/english/latest/',
        ethernet(1000, 'ENET / PoE+ in'),
        { ...copper('lan', 1, 1000, 'ENET out'), note: 'Switched output for another network device.' });
    case 'CORE 5': return rear(model, c4 + 'core-5/data-sheet/english/latest/', ethernet(1000));
    case 'CORE Lite': return rear(model, source, ethernet(1000));
    case 'Caséta Smart Hub':
      return rear(model, 'https://support.lutron.com/us/en/product/casetawireless/article/product-selection/The-Caseta-Smart-Bridge', ethernet());
    case 'IP2IR':
      // The current product page lists 10BASE-T while the PDF lists 10/100.
      // Display the documented front panel without assuming negotiated speed.
      return { model, face:'front', source:'https://www.globalcache.com/products/itach/itach-ip/', ports:[ethernet()] };
    case 'Core 110f v2':
      // https://www.qsys.com/resource-files/productresources/dn/dsp_cores/core_110f/q_dn_core_110f_spec_sheet_v2.pdf#page=2
      return rear(model, source, ethernet(1000, 'LAN A'), { ...ethernet(1000, 'LAN B', 2),
        note: 'Redundant network. Verify Q-SYS Designer configuration before patching.' });
    case 'CORE 8 FLEX':
    case 'Core 110f':
    case 'Core Nano':
      return rear(model, source, ethernet(1000, 'LAN A'), ethernet(1000, 'LAN B', 2));
    // https://www.sonos.com/en-us/guides/sonosampmulti — USB-C is audio only.
    case 'Amp Multi':
      return { ...rear(model, source, ethernet(100)), sonos: 'player' };
    case 'Connect:Amp':
    case 'Amp':
    case 'Port': {
      const ports = [ethernet(100, 'Ethernet 1'), ethernet(100, 'Ethernet 2', 2)];
      if (model === 'Amp') for (const port of ports)
        port.note = 'Use either jack for the network. The spare can feed another wired Sonos player. No PoE.';
      return { ...rear(model, source, ...ports), sonos: model === 'Amp' ? 'amp' : 'player' };
    }
  }
  const profile = networkTerminalProfile(model);
  if (!profile?.source) return;
  const url = profile.source;
  switch (model) {
    case 'QIO-GP8X8':
    case 'QIO-ML2X2':
      return rear(model, url, ethernet(undefined, 'PoE in'),
        { id:'lan-1', role:'lan', label:'Through', media:'copper', reference: true, note: 'Verify external 24 V power before daisy chaining.' });
    case 'LEA-CONNECT-168D':
    case 'PROA1000.1D':
      // No automatic Dante assignment. The AV transport needs an explicit network design.
      return rear(model, url, ethernet(undefined,'Control LAN'),
        ...(model === 'PROA1000.1D' ? ['Dante'] : ['Dante primary','Dante secondary']).map((label,i) => ({
          ...ethernet(undefined,label,i+2), reference:true, note:'Dedicated audio network. Check the Dante plan.',
        })));
    case 'XR18': return { model, source:url, face:'front', ports:[ethernet(undefined,'Remote')] };
    case 'X32 RACK': return rear(model,url,ethernet(undefined,'Remote'));
    case 'EA-MINI-5.1D-200': return rear(model,url,ethernet(100));
    case 'SPA-QF 60X4':
    case 'G5S':
    case 'ClickShare C-10':
      return rear(model,url,ethernet(1000));
    default: return rear(model,url,ethernet());
  }
}
