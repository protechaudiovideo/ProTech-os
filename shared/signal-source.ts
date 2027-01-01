import type { SignalIdentity, SignalKind, SignalPort, SignalProfile } from './signal-types';

// Signal connections only. The power and network plans already own AC, LAN and camera PoE.
type Extra = Pick<SignalPort, 'face' | 'note' | 'protocol' | 'claims'>;
const out = (id: string, label: string, kind: SignalKind, connector: string, extra: Extra = {}): SignalPort =>
  ({ id, label, kind, connector, direction: 'out', ...extra });
const input = (id: string, label: string, kind: SignalKind, connector: string, extra: Extra = {}): SignalPort =>
  ({ id, label, kind, connector, direction: 'in', ...extra });
const hdmi = (note: string) => out('hdmi-out', 'HDMI out', 'hdmi', 'HDMI', { note });
const optical = () => out('optical-out', 'Optical out', 'optical', 'TOSLINK');
const coax = () => out('coax-out', 'Digital coax out', 'coax', 'RCA · S/PDIF');
const host = (id: string, label: string, connector: string, face?: SignalPort['face']) =>
  out(id, label, 'usb', connector, { face });
const bank = (n: number, make: (i: number) => SignalPort) => Array.from({length:n}, (_, i) => make(i + 1));

function recorder(luma: boolean, mx: boolean, model: string): SignalProfile {
  const source = luma
    ? 'https://www.snapav.com/dx/api/dam/v1/collections/5aaae55a-0d38-4b01-a336-2c6f868283b7/items/061b7c4d-413e-4aca-9385-6dc54373cfbb/renditions/5c007d2a-7a4a-44b3-82be-ee764fe12538?binary=true'
    : 'https://icr-eb-bucket.s3.amazonaws.com/storage/docs/datasheet/Dat_' +
      (mx ? 'NVR-MX08POE-1U16MP1_D1.05' : 'NVR-EG08POE-1U4K1') + '.pdf#page=2';
  const ports = [
    hdmi(luma || mx ? 'Up to 3840 × 2160' : 'Up to 1920 × 1080'),
    out('vga', 'VGA out', 'video', 'VGA', { protocol: 'vga' }),
    input('audio-in', 'Audio in', 'analog', 'RCA · mono'),
    out('audio-out', 'Audio out', 'analog', 'RCA · mono'),
  ];
  if (luma) ports.push(host('usb-rear-1', 'Rear USB 3.0', 'USB-A 3.0', 'rear'), host('usb-rear-2', 'Rear USB', 'USB-A', 'rear'));
  else ports.push(host('usb-front', 'Front USB', 'USB 2.0', 'front'), host('usb-rear', 'Rear USB', 'USB 2.0', 'rear'));
  if (luma || mx) {
    ports.push(...bank(luma ? 8 : 4, i => input('alarm-in-' + i, 'Alarm in ' + i, 'contact', 'Alarm terminal')),
      ...bank(luma ? 4 : 2, i => out('alarm-out-' + i, 'Alarm out ' + i, 'relay', 'Alarm terminal')));
  }
  if (mx) ports.push(
    { ...input('rs232', 'RS-232', 'serial', 'RS-232', { note: 'For computer or keyboard control.' }), direction: 'both' },
    ...['half', 'full'].map(mode => ({
      ...input('rs485-' + mode, 'RS-485 · ' + mode + ' duplex', 'serial', 'RS-485', { protocol:'rs485-' + mode }),
      direction:'both' as const,
    })),
  );
  return {
    label: (luma ? 'Luma ' : 'IC Realtime ') + model, source, ports,
    note: luma || mx ? 'Check alarm wiring and output ratings in the recorder guide.' : 'HDMI and VGA mirror the same display.',
  };
}

function computer(nuc: boolean): SignalProfile {
  const speed = nuc ? 'USB-A 3.2 Gen 2' : 'USB-A 3.2 Gen 1';
  const ports = [
    ...bank(2, i => out('hdmi-' + i, 'HDMI ' + i, 'hdmi', nuc ? 'HDMI 2.1 TMDS' : 'HDMI 2.0', {face:'rear'})),
    ...bank(2, i => host('usb-front-' + i, 'Front USB ' + i, speed, 'front')),
    host('usb-rear', 'Rear USB 3.2', speed, 'rear'),
    out('headset', 'Headset audio', 'analog', '3.5 mm', { face:nuc ? 'front' : 'rear' }),
  ];
  if (nuc) {
    ports.push(host('usb-rear-2', 'Rear USB 2.0', 'USB-A 2.0', 'rear'));
    for (const i of [1, 2]) {
      const claims = ['type-c-' + i];
      ports.push(
        out('tb-' + i, 'Thunderbolt ' + i, 'usb', 'USB-C · USB4', { claims, face:'rear' }),
        out('dp-' + i, 'DisplayPort via USB-C ' + i, 'video', 'USB-C', { claims, face:'rear', protocol:'displayport' }),
      );
    }
  }
  return {
    label: nuc ? 'ASUS NUC13ANHi5' : 'GMKtec G5S',
    source: nuc ? 'https://dlcdnets.asus.com/pub/ASUS/NUC/TPS/NUC13_Pro-AN-TPS_v1.5.pdf#page=22'
      : 'https://www.gmktec.com/products/gmktec-g5s-mini-pc-intel-celeron-n5095',
    note: nuc ? 'Each rear USB-C jack also carries DisplayPort.' : 'The USB-C socket supplies power only.',
    ports,
  };
}

function musicServer(m3: boolean): SignalProfile {
  const ports = [hdmi(m3 ? 'Assignable output' : 'Stereo PCM and on-screen display')];
  if (m3) {
    ports.push(input('analog-in', 'Line in', 'analog', 'RCA pair'), input('coax-in', 'Digital coax in', 'coax', 'RCA · S/PDIF'));
    for (const letter of ['A','B','C']) {
      ports.push(out('line-' + letter, 'Analog ' + letter, 'analog', 'RCA pair'),
        out('coax-' + letter, 'Digital coax ' + letter, 'coax', 'RCA · S/PDIF'),
        out('optical-' + letter, 'Optical ' + letter, 'optical', 'TOSLINK'));
    }
    ports.push(
      ...bank(3, i => out('trigger-' + i, 'Trigger out ' + 'ABC'[i - 1], 'trigger', '12 V DC · 100 mA', { face:'rear' })),
      ...bank(4, i => input('preset-' + i, 'Preset in ' + i, 'trigger', '5–24 V AC/DC', { face:'rear' })),
    );
  } else {
    ports.push(out('line-out', 'Line out', 'analog', 'RCA pair'), coax(),
      out('usb-dac', 'USB audio', 'usb', 'USB host', { note: 'Use an external USB DAC.' }));
  }
  return {
    label: m3 ? 'Autonomic M3' : 'Autonomic MMS-1e',
    source: m3 ? 'https://autonomic.biz/content/spec_sheets/Autonomic%20M3%20Spec%20Sheet.pdf#page=2'
      : 'https://autonomic.biz/autonomic-mms-1e-music-streamer/',
    note: m3 ? 'A, B and C are three streams. Each has several physical outputs.'
      : 'The analog, digital coax and HDMI outputs mirror one stream.',
    ports,
  };
}

function wireless(model: 'BLX4' | 'BLX4R' | 'SLXD4' | 'SLXD4D' | 'SLXD4D+'): SignalProfile {
  const dual = model.startsWith('SLXD4D');
  const digital = model.startsWith('SLXD');
  const guide = digital ? (model.endsWith('+') ? 'slxd4plus' : 'SLXD') : model === 'BLX4R' ? 'BLX4R' : 'BLX';
  const ports: SignalPort[] = [];
  for (let i = 1; i <= (dual ? 2 : 1); i++) {
    const prefix = dual ? 'Channel ' + i + ' · ' : '';
    ports.push(
      out('xlr-' + i, prefix + (digital ? 'XLR out' : 'Mic out'), 'balanced', 'XLR', { face:'rear' }),
      out('jack-' + i, prefix + (digital ? 'Aux out' : 'Instrument out'), digital ? 'balanced' : 'analog',
        digital ? '¼ in TRS' : '¼ in', { face:'rear' }),
    );
  }
  if (model !== 'BLX4') for (const jack of ['A','B']) {
    ports.push(input('antenna-' + jack, 'Antenna ' + jack, 'antenna', 'BNC', { protocol:'uhf', face:'rear' }));
  }
  return {
    label: 'Shure ' + model,
    source: 'https://pubs.shure.com/view/guide/' + guide + '/en-US.pdf#page=' + (guide === 'SLXD' || guide === 'BLX' ? 7 : 6),
    ports,
    note: digital ? 'XLR and ¼ in are two connections for the same channel. Check receiver gain and routing.'
      : 'Use the mic or instrument connection for the appropriate input level.',
  };
}

function streamLink(): SignalProfile {
  return {
    label: 'Denon HEOS Link HS2',
    source: 'https://assets.denon.com/documentmaster/us/heoslinkhs2_all_en_08052020.pdf#page=11',
    ports: [
      out('pre-out', 'Pre out', 'analog', 'RCA pair'), optical(), coax(),
      out('sub-out', 'Subwoofer out', 'sub', 'RCA'),
      input('line-in', 'Line in', 'analog', 'RCA pair'), input('aux-in', 'Aux in', 'analog', '3.5 mm'),
      input('optical-in', 'Optical in', 'optical', 'TOSLINK'),
      out('ir-out', 'IR out', 'ir', '3.5 mm', { note:'For compatible Denon equipment.' }),
      out('trigger', 'Trigger out', 'trigger', '12 V · 150 mA'), host('usb', 'USB storage', 'USB host', 'rear'),
    ],
  };
}

function bluesound(): SignalProfile {
  return {
    label: 'Bluesound Professional B100S',
    source: 'https://bluesoundprofessional.com/wp-content/uploads/2019/06/Bluesound-Professional-B100S-OM_EN.pdf#page=5',
    note: 'The manual and setup guide show IR and trigger inputs. The product page lists a trigger output. Check the markings on the installed unit before connecting.',
    ports: [
      input('line-in', 'Mic / line in', 'balanced', 'Phoenix · L/R'),
      out('line-out', 'Line out', 'balanced', 'Phoenix · L/R'),
      out('sub-out', 'Subwoofer out', 'sub', 'Balanced Phoenix', { note:'Verify the receiving input and cable.' }),
      coax(), optical(),
      // A new key prevents legacy trigger-out links from silently changing direction on refresh.
      input('ir-in', 'IR in', 'ir', 'Phoenix · IR in', { face:'rear' }),
      input('trigger-in', 'Trigger in', 'trigger', 'Phoenix · 12 V DC', { face:'rear' }),
      host('usb', 'USB storage', 'USB-A', 'rear'),
    ],
  };
}

function fios(mini: boolean): SignalProfile {
  return {
    label: 'Verizon Fios TV One' + (mini ? ' Mini' : ''),
    source: 'https://www.verizon.com/content/dam/verizon/support/consumer/documents/vms_4100_new_ethernet.pdf#page=' + (mini ? 6 : 5),
    ports: [
      hdmi('TV connection'),
      input('coax-in', 'Fios coax in', 'other', 'F-type', { protocol:'fios-coax' }),
      out('composite', 'Composite A/V', 'video', mini ? 'Fios adapter' : 'RCA', { protocol:'composite' }),
      ...mini ? [] : [optical()],
    ],
    note: mini ? 'Coax is optional for a wireless Mini.' : 'Use the coax service connection.',
  };
}

// Match exact SKU or model tokens. Never infer the chassis from a family prefix.
// Preserve the plus sign on Shure models to distinguish the two different receiver revisions.
const clean = (value: string) => value.toLowerCase().replace(/[^a-z0-9+]/g, '');
export function sourceProfiles(item: SignalIdentity): SignalProfile[] {
  const brand = clean(item.brand);
  const ids = new Set([item.sku, item.model, item.name].map(clean).filter(Boolean));
  const is = (...keys: string[]) => keys.some(k => ids.has(clean(k)) || (!!brand && ids.has(brand + clean(k))));
  const maker = (...names: string[]) => !brand || names.some(n => clean(n) === brand);
  if (maker('Luma', 'Luma Surveillance')) {
    for (const model of ['LUM-221-NVR-8CH-0T','LUM-221-NVR-8CH-4T']) if (is(model)) return [recorder(true,false,model)];
  }
  if (maker('IC Realtime')) {
    if (is('NVR-EG08POE-1U4K1')) return [recorder(false,false,'NVR-EG08POE-1U4K1')];
    if (is('NVR-MX08POE-1U16MP1-10TB','NVR-MX08POE-1U16MP1')) return [recorder(false,true,'NVR-MX08POE-1U16MP1')];
  }
  if (maker('UniFi','Ubiquiti','Ubiquiti UniFi')) {
    for (const model of ['UNVR-G2','UNVR-Instant']) if (is(model)) return [{
      label:'UniFi ' + model, source:'https://techspecs.ui.com/unifi/physical-security/' + model.toLowerCase(),
      ports:[hdmi('Built-in Viewport')],
    }];
  }
  if (maker('ASUS','Intel') && is('NUC13ANHi5')) return [computer(true)];
  if (brand === 'gmktec' && is('G5S','G5S Mini PC Intel N5095 8GB LPDDR4 128GB SSD Desktop Computer')) return [computer(false)];
  if (maker('Verizon','Arris','Fios')) {
    if (is('Fios TV One Mini','IPC4100','ARRIS IPC4100','Fios TV One Mini (IPC4100)')) return [fios(true)];
    if (is('Fios TV One','VMS4100','ARRIS VMS4100','Fios TV One (VMS4100)')) return [fios(false)];
  }
  if (maker('Xfinity','Comcast') && is('X1 TV Box')) return [{
    label:'Xfinity X1 TV Box', source:'https://www.xfinity.com/support/articles/identifying-video-connection-types',
    ports:[hdmi('TV connection')], note:'Check the exact X1 version for any other jacks.',
  }];
  if (brand === 'roku' && is('Ultra','ROKU-ULTRA-3')) return [{
    label:'Roku Ultra', source:'https://www.roku.com/products/players/roku-ultra',
    ports:[hdmi('TV connection')], note:'Check the hardware generation before adding other connections.',
  }];
  if (maker('Autonomic','Autonomic Controls')) {
    if (is('AU-MMS-1E','MMS-1e')) return [musicServer(false)];
    if (is('AU-M3','M3 Music Server')) return [musicServer(true)];
    if (is('AU-AMB-1','Advanced Music Bridge')) return [{
      label:'Autonomic Advanced Music Bridge', source:'https://autonomic.biz/advanced-music-bridge/',
      ports:[], note:'HDMI and both USB ports are for service only. Connect power and network.',
    }];
  }
  if (maker('Denon','HEOS') && is('HEOS Link HS2')) return [streamLink()];
  if (maker('Bluesound','Bluesound Professional') && is('B100S')) return [bluesound()];
  if (maker('Shure')) {
    if (is('SM58S')) return [{
      label:'Shure SM58S', source:'https://www.shure.com/en-US/docs/guide/sm58',
      ports:[out('mic-out', 'Mic out', 'balanced', 'XLR · male', { note:'Use a microphone-level input.' })],
    }];
    if (is('UA874US')) return [{
      label:'Shure UA874US', source:'https://pubs.shure.com/view/guide/UA874/en-US.pdf#page=1',
      ports:[out('rf-out', 'Antenna out', 'antenna', 'BNC', { protocol:'uhf' })],
      note:'Verify the receiver frequency and 10–15 V DC bias supply. An in-line bias adapter may be required.',
    }];
    if (is('BLX14/SM31-H11','BLX4')) return [wireless('BLX4')];
    if (is('BLX24R/SM58-H10','BLX4R')) return [wireless('BLX4R')];
    if (is('SLXD24D+/B58-G57','SLXD4D+')) return [wireless('SLXD4D+')];
    if (is('SLXD14D-H55','SLXD24D/SM58','SLXD4D')) return [wireless('SLXD4D')];
    if (is('SLXD24/B58-H55','SLXD4')) return [wireless('SLXD4')];
  }
  return [];
}
