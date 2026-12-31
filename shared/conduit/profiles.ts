// Physical jacket and bore dimensions, independent of purchasing units.
// See docs/features/conduit-dimensions.md for product sheets and exceptions.
export type CableProfile = {
  id: string;
  name: string;
  odMm: number;
  source: string;
  estimated?: boolean;
  aliases?: string[];
  skus?: string[];
};

export type ConduitProfile = {
  id: string;
  name: string;
  sizes: { size: string; idMm: number }[];
  source: string;
  estimated?: boolean;
  flexible?: boolean;
};

function wirepath(
  id: string, name: string, jacketMm: number, plusMm: number, skus: string[], aliases: string[] = [],
): CableProfile {
  const tolerance = plusMm ? ' ± ' + plusMm : '';
  return {
    id, name, odMm: Number((jacketMm + plusMm).toFixed(3)), skus, aliases,
    source: 'Wirepath ' + skus[0] + ' · ' + jacketMm + tolerance + ' mm',
  };
}

// General planning options are deliberately distinct from known catalog products.
// Never treat a generic estimate as the measured diameter of an individual cable.
function generic(id: string, name: string, odMm: number, aliases: string[] = []): CableProfile {
  return { id, name, odMm, aliases, estimated: true, source: 'Estimate · check the jacket diameter' };
}

export const cables: CableProfile[] = [
  wirepath('cat6', 'Cat6', 6, 0.2, ['NST-CAT6-1000-BLU'], ['Cat 6', 'UTP', 'Ethernet']),
  wirepath('cat6a', 'Cat6A', 8.3, 0.2, ['SP-CAT6A-1000-BLU'], ['Cat 6A', 'UTP', 'Ethernet']),
  wirepath('speaker-14-4', 'Speaker 14/4', 7.5, 0.2, ['SP-144-500-WHT'], ['14-4', '14x4']),
  wirepath('speaker-16-2', 'Speaker 16/2', 5.3, 0.3, ['NST-162-500-WH', 'NST-162-500-BLK', 'NST-162-1000-BLK'], ['16-2', '16x2']),
  wirepath('shade', 'Lutron shade wire', 5.8, 0, ['SP-LUT1-500', 'SP-LUT1-1000', 'Lutron QSC-M'], ['QSC-M', 'QS link', 'Sivoia']),
  wirepath('speaker-14-2', 'Speaker 14/2', 6.3, 0.2, ['SP-142-500-WHT', 'SP-142-500-BLK'], ['14-2', '14x2']),
  wirepath('speaker-16-4', 'Speaker 16/4', 6.2, 0.3, ['NST-164-500-BLK'], ['16-4', '16x4']),
  wirepath('speaker-12-2', 'Speaker 12/2 direct burial', 7.8, 0.3, ['NST-122-DB-500-WH'], ['12-2', '12x2', 'outdoor']),
  wirepath('speaker-12-4', 'Speaker 12/4 direct burial', 9.4, 0.3, ['SP-124-DB-500-WH'], ['12-4', '12x4', 'outdoor']),
  generic('speaker-18-2', 'Speaker 18/2', 5.5, ['18-2', '18x2']),
  generic('speaker-18-4', 'Speaker 18/4', 6.5, ['18-4', '18x4']),
  wirepath('cat6-plenum', 'Cat6 plenum', 5.6, 0.2, ['NST-CAT6PL-1000-WHT'], ['Cat 6', 'CMP']),
  wirepath('cat6-db', 'Cat6 direct burial', 6.7, 0.2, ['SP-CAT6-DB-1000-BLK'], ['Cat 6', 'outdoor']),
  generic('cat6-shielded', 'Cat6 shielded', 7.5, ['Cat 6', 'STP', 'FTP']),
  generic('cat6a-shielded', 'Cat6A shielded', 9, ['Cat 6A', 'STP', 'FTP']),
  generic('cat5e', 'Cat5e', 5.5, ['Cat 5e', 'Ethernet']),
  { id: 'cat6-unifi', name: 'UniFi Cat6 CMR', odMm: 6.1, skus: ['U-CABLE-C6-CMR'], source: 'Ubiquiti U-CABLE-C6-CMR · 5.9 ± 0.2 mm' },
  wirepath('security-22-2', 'Security 22/2 plenum', 3.2, 0.3, ['SB-222PL-SLD-500-WH'], ['22-2', '22x2', 'alarm']),
  generic('security-22-4', 'Security 22/4', 4.5, ['22-4', '22x4', 'alarm']),
  generic('security-22-6', 'Security 22/6', 5.5, ['22-6', '22x6', 'alarm']),
  generic('power-18-2', 'Low-voltage power 18/2', 5.5, ['18-2', '18x2', 'security']),
  generic('control-18-4', 'Control 18/4', 6.5, ['18-4', '18x4', 'security']),
  generic('control', 'Control cable', 7, ['Control4', 'automation']),
  generic('access', 'Access control composite', 13, ['door', 'security']),
  generic('thermostat', 'Thermostat cable', 7, ['HVAC']),
  {
    ...generic('led-16-6', 'LED 16/6', 7.2, ['16-6', '16x6', 'RGBW', 'lighting', 'ICE Cable']),
    source: 'Estimate · based on SCP RGB-TW, verify ICE jacket', skus: ['16-6 LED Cable (500ft)'],
  },
  wirepath('rg6', 'RG6', 6.8, 0.2, ['SP-RG6-500-BLK'], ['RG-6', 'coax']),
  generic('rg6-quad', 'RG6 quad shield', 8, ['RG-6', 'coax']),
  {
    ...generic('lmr400', 'LMR-400 coax', 10.287, ['Bolton400', 'LMR400', 'RF', 'BT974723', '50 ohm']),
    source: 'Estimate · based on Times Microwave LMR-400, verify equivalent jacket',
    skus: ['BT974723', 'LMR®400 Equivalent Coaxial Cable 100ft'],
  },
  generic('xlr', 'XLR audio', 7, ['microphone', 'balanced audio']),
  generic('rca', 'RCA audio', 7, ['unbalanced audio', 'analog']),
  generic('toslink', 'Toslink audio', 6, ['optical', 'digital audio']),
  generic('subwoofer', 'Subwoofer cable', 8, ['coax', 'RCA']),
  generic('hdmi', 'HDMI', 10, ['video']),
  generic('hdmi-fiber', 'Fiber HDMI', 6, ['AOC', 'video']),
  generic('fiber', 'Single-mode fiber', 5, ['OS2', 'single mode']),
  generic('fiber-mm', 'Multimode fiber', 5, ['OM3', 'OM4', 'OM5']),
  generic('usb', 'USB extension', 7, ['USB-C']),
];

// Explicit trade sizes avoid shifting the following diameters when a series skips a size.
function bores(inches: [string, number][]): ConduitProfile['sizes'] {
  return inches.map(([size, id]) => ({ size, idMm: Number((id * 25.4).toFixed(4)) }));
}

const liquidtight: [string, number][] = [
  ['1/2', 0.622], ['3/4', 0.820], ['1', 1.041], ['1 1/4', 1.380], ['1 1/2', 1.575], ['2', 2.020],
];

export const conduits: ConduitProfile[] = [
  {
    id: 'emt', name: 'EMT', source: 'Western Tube EMT · nominal bore',
    sizes: bores([
      ['1/2', 0.622], ['3/4', 0.824], ['1', 1.049], ['1 1/4', 1.380], ['1 1/2', 1.610],
      ['2', 2.067], ['2 1/2', 2.731], ['3', 3.356], ['3 1/2', 3.834], ['4', 4.334],
    ]),
  },
  {
    id: 'pvc40', name: 'PVC Schedule 40', source: 'CANTEX Schedule 40 · minimum bore',
    sizes: bores([
      ['1/2', 0.578], ['3/4', 0.780], ['1', 1.004], ['1 1/4', 1.335], ['1 1/2', 1.564], ['2', 2.021],
      ['2 1/2', 2.414], ['3', 3.008], ['3 1/2', 3.486], ['4', 3.961], ['5', 4.975], ['6', 5.986],
    ]),
  },
  {
    id: 'pvc80', name: 'PVC Schedule 80', source: 'CANTEX Schedule 80 · minimum bore',
    // The published 3½-inch minimum ID conflicts with the stated OD and minimum wall.
    sizes: bores([
      ['1/2', 0.502], ['3/4', 0.698], ['1', 0.910], ['1 1/4', 1.227], ['1 1/2', 1.446], ['2', 1.881],
      ['2 1/2', 2.250], ['3', 2.820], ['4', 3.737], ['5', 4.713], ['6', 5.646],
    ]),
  },
  {
    id: 'ent', name: 'ENT (Smurf tube)', source: 'CANTEX EZ Flex · minimum bore', flexible: true,
    sizes: bores([['1/2', 0.574], ['3/4', 0.744], ['1', 0.999], ['1 1/4', 1.328], ['1 1/2', 1.558], ['2', 2.015]]),
  },
  {
    id: 'fmc', name: 'Flexible metal (FMC)', source: 'Southwire Galflex RWS · minimum bore', flexible: true,
    sizes: bores([
      ['1/2', 0.625], ['3/4', 0.812], ['1', 1], ['1 1/4', 1.25], ['1 1/2', 1.5],
      ['2', 2], ['2 1/2', 2.5], ['3', 3], ['3 1/2', 3.5], ['4', 4],
    ]),
  },
  {
    id: 'lfmc', name: 'Liquidtight metal', source: 'Electri-Flex LT · minimum bore', flexible: true,
    sizes: bores([...liquidtight, ['2 1/2', 2.480], ['3', 3.070], ['3 1/2', 3.5], ['4', 4]]),
  },
  {
    id: 'lfnc', name: 'Liquidtight nonmetallic', source: 'Electri-Flex NM type B · minimum bore', flexible: true,
    sizes: bores(liquidtight),
  },
  {
    id: 'hdpe', name: 'HDPE SDR 11', source: 'Atkore smooth wall SDR 11 · approximate bore', flexible: true, estimated: true,
    sizes: bores([
      ['1/2', 0.683], ['3/4', 0.853], ['1', 1.069], ['1 1/4', 1.349], ['1 1/2', 1.544], ['2', 1.930],
      ['2 1/2', 2.337], ['3', 2.845], ['4', 3.657], ['5', 4.521], ['6', 5.384],
    ]),
  },
];
