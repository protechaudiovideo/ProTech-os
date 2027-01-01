import type { SignalKind, SignalUnit } from '@shared/signal-types';

// All geometry is in panel coordinates as viewed from the connection side.
// A port can have several mutually exclusive functions. Draw one target per
// physical terminal, and keep its alternative functions in the named list.
export type Jack = 'hdmi' | 'hdmi-v' | 'rj45' | 'serial' | 'ir' | 'optical' | 'line' | 'coax' |
  'stereo' | 'ac-pair' | 'iec-v' | 'knob' | 'dip' | 'phoenix' | 'db9' | 'usb-v' | 'ac-three' |
  'rca' | 'input' | 'output' | 'usb-b' | 'usb-c' | 'usb-a' | 'posts' | 'iec' | 'dc' | 'vent' | 'gpio';

export interface Socket {
  jack: Jack;
  x: number;
  y: number;
  w: number;
  h: number;
  text: string;
  id?: string;
  kind?: SignalKind;
  roles?: string[];
}

export interface TerminalLayout {
  width: number;
  height: number;
  sockets: Socket[];
  name: string;
  split?: number;
}

function socket(jack: Jack, x: number, y: number, w: number, h: number, text = '',
  id?: string, kind?: SignalKind, roles?: string[]): Socket {
  return { jack, x, y, w, h, text, id, kind, roles };
}

// Binary B-540-EXT-70-SLIM pp. 6–7, B-660-EXT-444-40 pp. 7 and 9,
// B-360-1CAT-30 pp. 7–8. See each kit's installation guide in signal-video.
function binary(model: string, tx: boolean): TerminalLayout {
  const flow = tx ? 'in' : 'out';
  const cat = tx ? 'cat-out-1' : 'cat-in-1';
  const hdmi = 'hdmi-' + flow + '-1';
  if (model === 'B-360-1CAT-30') return {
    name: 'UTP end and HDMI end', width: 720, height: 82, split: 360, // design-exception: Manufacturer illustration viewBox coordinates.
    sockets: [
      socket('rj45', 174, 41, 100, 80, tx ? 'UTP OUT' : 'UTP IN', cat, 'hdmiCat'),
      socket('dc', 427, 41, 72, 80, '12V'),
      socket('hdmi', 529, 41, 112, 80, 'HDMI ' + flow.toUpperCase(), hdmi, 'hdmi'),
      socket('ir', 663, 41, 96, 80, tx ? 'IR FLASHER' : 'IR RECEIVER', tx ? 'ir-out' : 'ir-in', 'ir'),
    ],
  };
  const slim = model === 'B-540-EXT-70-SLIM';
  return { name: 'Rear panel', width: slim ? 670 : 790, height: 94, sockets: [ // design-exception: Manufacturer illustration viewBox coordinates.
    socket('dc', 78, 47, 100, 90, '18V'),
    socket('rj45', slim ? 190 : 218, 47, 116, 90, tx ? 'HDBT OUT' : 'HDBT IN', cat, 'hdmiCat'),
    socket('ir', slim ? 292 : 330, 47, 76, 90, 'IR IN', 'ir-in', 'ir'),
    socket('ir', slim ? 369 : 424, 47, 76, 90, 'IR OUT', 'ir-out', 'ir'),
    socket(slim ? 'serial' : 'rj45', slim ? 451 : 534, 47, slim ? 86 : 116, 90, 'RS-232', 'serial', 'serial'),
    socket('hdmi', slim ? 568 : 686, 47, 130, 90, 'HDMI ' + flow.toUpperCase(), hdmi, 'hdmi'),
  ] };
}

// AVPro Global AC-MX-42 rear drawing, as seen in the manufacturer's
// AC-MX-42backsquare product image. IP control is in the network panel.
function matrix(): TerminalLayout {
  return { name: 'Rear panel', width: 1290, height: 122, sockets: [ // design-exception: Manufacturer illustration viewBox coordinates.
    socket('rj45', 74, 61, 113, 116, 'IP CONTROL'),
    ...Array.from({length:6}, (_,i) => {
      const input = i < 4, n = input ? i+1 : i-3;
      return socket('hdmi',190+i*121,61,119,116, (input ? 'IN ' : 'OUT ')+n, 'hdmi-'+(input?'in-':'out-')+n,'hdmi');
    }),
    socket('optical',894,61,77,116,'SPDIF','optical-out','optical'),
    socket('line',1019,61,164,116,'L    AUDIO OUT    R','audio-out','analog'),
    socket('serial',1150,61,90,116,'RS-232','serial','serial'),
    socket('dc',1234,61,72,116,'5V'),
  ] };
}

// OriginPRO 1RU and 2RU datasheets, page 3. The 8-channel models have a
// different panel. A paired Hi-Z/BTL assignment highlights both channels.
function origin(banks: number, tall: boolean, dante: boolean): TerminalLayout {
  const eight = banks === 4;
  const width = tall || eight ? 910 : 455;
  const height = tall ? 180 : 90;
  const start = tall && !eight ? 448 : 0;
  const sockets: Socket[] = [];
  if (tall) sockets.push(eight ? socket('vent',430,34,780,48) : socket('vent',216,90,390,144));
  sockets.push(socket('rj45', start+43, eight && tall ? 103 : 27, 54, 42, 'LAN'));
  if (dante) sockets.push(socket('rj45', start+43, 68, 54, 38, 'DANTE'));
  sockets.push(socket(tall && eight ? 'iec-v' : 'iec',width-(eight ? 57 : 44), tall && eight ? 91 : 48,74,73,'AC IN'));
  const top = tall && eight ? 96 : 24;
  const bottom = tall && eight ? 144 : 65;
  if (eight) {
    sockets.push(socket('vent',113,top+10,65,60),socket('vent',756,top+9,94,65));
  } else if (!tall) {
    sockets.push(socket('vent',128,63,109,34));
  }
  const digital = start+(eight ? 240 : 151);
  sockets.push(
    socket('gpio',start+(eight ? 179 : 103),top,62,40,'GPIO'),
    socket('coax',digital,top,28,44,'OUT','coax-out','coax'),
    socket('coax',digital+29,top,24,44,'IN','coax-in','coax')
  );
  for (let i=0; i<(eight?4:2); i++) {
    const x = start + (eight ? 601 : 207) + i*29;
    const n = i*2+1;
    sockets.push(socket('rca',x,top+14,28,68,n+'/'+(n+1),'rca'+n,'analog'));
  }
  for (let i=0; i<(eight?8:4); i++) {
    const bank = Math.floor(i/2);
    const x = start + (eight ? 313 + bank*69 : 270) + i%2*24;
    sockets.push(socket('input',x,top+(eight?0:bank*41),24,39,'IN'+(i+1),'bal'+(i+1),'balanced'));
  }
  for (let i=0; i<banks*2; i++) {
    const bank = Math.floor(i/2);
    const pair = bank*2+1;
    const center = eight ? (tall ? [302,370,459,527][bank] : 325+bank*69) : start+331;
    const x = center + (i%2 ? 1 : -1) * (eight && tall ? 15 : 12);
    sockets.push(socket('output',x,eight ? bottom : top+bank*41,eight && tall ? 30 : 24,39,
      'CH'+(i+1),'out'+(i+1),'speaker',['line'+pair,'bridge'+pair]));
  }
  return { name:'Rear panel', width, height, sockets };
}

// Origin A1650 product sheet, pp. 1 and 3. Each bank numbers zones
// top to bottom in pairs. Only the left bank has a global output.
// https://docs.originacoustics.com/wp-content/uploads/2026/07/OA_A1650_Datasheet_07-10-26.pdf
function distributed(): TerminalLayout {
  const sockets: Socket[] = [
    socket('iec-v',49,44,77,84,'AC IN'),
    socket('dip',146,23,64,37,'BRIDGE'), socket('dip',146,65,64,37,'GLOBAL'),
    socket('ir',213,24,35,42,'IN','trigger-in','trigger'),
    socket('ir',213,66,35,42,'OUT','trigger-out','trigger'),
    socket('stereo',248,44,31,72,'OUT','loop','analog'),
  ];
  for (let i=0; i<8; i++) {
    const zone = i+1;
    const offset = i<4 ? 0 : 301;
    sockets.push(socket('stereo',283+offset+i%4*46,44,39,72,'Z'+zone,'in'+zone,'analog'));
    for (const side of ['left','right']) {
      const x = 472+offset+i%2*44+(side==='left' ? 0 : 22);
      sockets.push(socket('phoenix',x,i%4<2 ? 23 : 66,22,41,zone+(side==='left' ? 'L' : 'R'),
        'z'+zone+'-'+side,'speaker',['bridge'+zone]));
    }
  }
  return { name:'Rear panel',width:865,height:90,sockets }; // design-exception: Manufacturer illustration viewBox coordinates.
}

// Origin SUBA-150, manual pp. 8–9. Trigger OUT is above IN, unlike
// the A1650. The upper left RCA is the shared LFE connection.
function subwoofer(): TerminalLayout {
  return { name:'Rear panel',width:765,height:80,sockets:[ // design-exception: Manufacturer illustration viewBox coordinates.
    socket('stereo',55,40,25,73,'IN','line-in','analog',['lfe']),
    socket('stereo',80,40,25,73,'OUT','line-out','analog'),
    socket('ir',121,21,38,36,'OUT','trigger-out','trigger'),
    socket('ir',121,59,38,36,'IN','trigger-in','trigger'),
    socket('knob',210,44,46,62,'X-OVER'),socket('knob',258,44,46,62,'PHASE'),socket('knob',306,44,46,62,'VOL'),
    socket('posts',426,40,72,73,'SUB 1','sub1','speaker'),
    socket('posts',499,40,72,73,'SUB 2','sub2','speaker'),
    socket('iec-v',727,40,62,74,'AC IN'),
  ] };
}

// Episode EA-MINI-5.1D-200 installation guide, page 9. One shared
// analog/optical jack. The five Phoenix pairs start with front left.
function episode(): TerminalLayout {
  const speakers = ['front-left','front-right','center','surround-left','surround-right'];
  return { name:'Rear panel',width:1260,height:254,sockets:[ // design-exception: Manufacturer illustration viewBox coordinates.
    ...speakers.map((channel,i)=>socket('phoenix',67+i*61,157,61,88,['FL','FR','C','SL','SR'][i],'speaker-'+channel,'speaker')),
    socket('coax',394,139,78,125,'LFE','lfe','sub'),
    socket('ir',467,167,67,95,'AUX / OPT','aux','analog',['optical']),
    ...Array.from({length:4},(_,i)=>socket('hdmi-v',540+i*91,122,78,151,i===3?'ARC':'IN '+(i+1),
      i===3?'hdmi-out-1':'hdmi-in-'+(i+1),'hdmi')),
    socket('rj45',920,139,132,129,'NETWORK'),
    socket('ir',1082,139,105,129,'IR IN','ir','ir'),
    socket('ac-pair',1185,124,102,190,'AC IN'),
  ] };
}

// Control4 CORE installation guides, revision B, page 1, Back view.
// The Lite and 1 count IR left-to-right. CORE 5 counts down each column,
// and the first two serial ports are separate DB9s above one another.
function smallCore(lite: boolean): TerminalLayout {
  const sockets: Socket[] = [
    socket('ac-three',116,69,110,100,'AC IN'),
    socket('usb-v',375,67,55,108,'USB','usb-1','usb'),
    socket('hdmi',528,78,90,86,'HDMI OUT','hdmi-out','hdmi'),
  ];
  for (let i=1; i<=(lite?3:4); i++) {
    sockets.push(socket('ir',(lite ? 196 : 154)+i*41,66,41,87,'IR '+i,'ir-'+i,'ir',
      i<=(lite?1:2) ? ['serial-'+i] : undefined));
  }
  if (lite) sockets.push(socket('rj45',751,76,119,106,'LAN'));
  else sockets.push(
    socket('coax',444,66,76,94,'DIGITAL','coax-out-1','coax'),
    socket('rj45',679,62,81,96,'LAN OUT'),socket('rj45',751,62,81,96,'PoE IN'),
    socket('dc',817,70,67,93,'ZIGBEE','zigbee','antenna'),
  );
  return { name:'Rear panel',width:875,height:lite?134:128,sockets }; // design-exception: Manufacturer illustration viewBox coordinates.
}

function core5(): TerminalLayout {
  const sockets: Socket[] = [
    socket('iec',72,39,68,74,'AC IN'),
    socket('rj45',244,51,47,49,'LAN'),
    // The two USB-A hosts are not individually numbered in the guide.
    socket('usb-v',273,51,24,48,'USB'),socket('usb-v',296,51,24,48,'USB'),
    socket('hdmi',326,56,45,42,'HDMI','hdmi-out','hdmi'),
    socket('dc',386,51,43,49,'Z-WAVE','zwave','antenna'),
    socket('db9',448,21,66,37,'SERIAL 1','serial-1','serial'),
    socket('db9',448,59,66,37,'SERIAL 2','serial-2','serial'),
    socket('coax',614,22,25,35,'IN','coax-in','coax'),
    socket('stereo',668,39,25,73,'IN','analog-in','analog'),
    socket('dc',775,50,32,50,'ZIGBEE','zigbee','antenna'),
  ];
  for (let i=0; i<4; i++) {
    const x = 142+i*20;
    sockets.push(socket('serial',x,32,20,29,'R'+(i+1),'relay-'+(i+1),'relay'),
      socket('serial',x,62,20,29,'C'+(i+1),'contact-'+(i+1),'contact'));
  }
  for (let i=0; i<8; i++) sockets.push(socket('ir',500+Math.floor(i/2)*28,i%2?58:22,28,35,
    'IR '+(i+1),'ir-'+(i+1),'ir',i<2?['serial-'+(i+3)]:undefined));
  for (let i=1; i<=3; i++) {
    sockets.push(socket('coax',i===1?614:640,i%2?58:22,25,35,'D'+i,'coax-out-'+i,'coax'),
      socket('stereo',668+i*26,39,25,73,'A'+i,'analog-out-'+i,'analog'));
  }
  return { name:'Rear panel',width:813,height:80,sockets }; // design-exception: Manufacturer illustration viewBox coordinates.
}

// Q-SYS Core Nano & Core 8 Flex manual, page 9. USB-A is unnumbered.
// Keep the two pairs visible as landmarks. Select their roles by name.
function qsys(flex: boolean): TerminalLayout {
  const sockets: Socket[] = [
    socket('serial',400,86,59,38,'A','serial-1','serial'),
    socket('serial',400,126,59,38,'B','serial-2','serial'),
    socket('usb-c',459,124,48,45,'USB C','usb-c-host','usb',['usb-c-device','usb-c-video']),
    socket('usb-b',511,116,53,66,'USB B','usb-b','usb'),
    socket('iec',760,84,102,124,'AC IN'),
  ];
  for (const [x, label] of [[590,'LAN A'],[680,'LAN B']] as const) {
    sockets.push(socket('rj45',x,42,84,70,label),socket('usb-a',x,92,79,31),socket('usb-a',x,126,79,31));
  }
  if (!flex) sockets.push(socket('vent',190,82,318,115));
  else {
    for (let i=0; i<8; i++) {
      sockets.push(socket('input',43+i%4*41,i<4 ? 42 : 124,41,62,'CH'+(i+1),'flex-'+(i+1),'balanced'));
    }
    sockets.push(socket('gpio',276,42,135,59,'GPIO IN'),socket('gpio',276,124,135,59,'GPIO OUT'));
  }
  return {name:'Rear panel',width:820,height:162,sockets}; // design-exception: Manufacturer illustration viewBox coordinates.
}

// The HDMI and speaker banks are shown as two detail strips. Auxiliary
// connectors remain available in the list. Channel order follows each North
// American manual's rear panel, from the installer's perspective.
const receivers = new Map([
  ['Denon AVR-X2800H',7], // p.22
  ['Denon AVR-S970H',7], ['Denon AVR-S980H',7], // p.23
  ['Denon AVR-X3900H',11], ['Marantz CINEMA 50',11], // p.25
  ['Denon AVR-X6800H',13], // p.26
  ['Marantz STEREO 70s',4], // p.20
]);

function receiver(model: string, count: number): TerminalLayout {
  const sockets: Socket[] = [];
  const stereo = count === 4;
  const extra = count === 13;
  const zone = extra || model === 'Marantz CINEMA 50';
  const outputs = [...zone ? ['zone-2'] : [], '1', ...stereo ? [] : ['2']];
  const inputs = extra ? 7 : 6;
  const width = 1100;
  const pitch = (width-20)/(inputs+outputs.length);
  for (let i=0; i<inputs+outputs.length; i++) {
    const out = outputs[i-inputs];
    const text = !out ? 'IN '+(i+1) : out==='zone-2' ? 'ZONE 2' : 'OUT '+out;
    const id = !out ? 'hdmi-in-'+(i+1) : out==='zone-2' ? 'hdmi-zone-2' : 'hdmi-out-'+out;
    sockets.push(socket('hdmi',10+(i+.5)*pitch,51,pitch-2,92,text,id,'hdmi'));
  }
  const groups = stereo ? ['speaker-a','speaker-b'] :
    ['front','center','surround','surround-back','height-1','height-2','height-3-front-wide'];
  const words = stereo ? ['A','B'] : ['F','C','S','SB','H1','H2','H3'];
  const bank = (width-20)/Math.min(count,11);
  let index = 0;
  for (let i=0; i<groups.length && index<count; i++) {
    for (const side of groups[i]==='center' ? [''] : ['right','left']) {
      const raised = index>=11;
      const x = 10 + bank * (raised ? index-2.5 : index+.5);
      const text = words[i] + (side ? ' '+side[0].toUpperCase() : '');
      const id = 'speaker-'+groups[i]+(side ? '-'+side : '');
      sockets.push(socket('posts',x,raised ? 150 : extra ? 244 : 158,bank-2,92,text,id,'speaker'));
      index++;
    }
  }
  return { name:'Rear HDMI and speaker banks',width,height:extra?296:210,sockets }; // design-exception: Manufacturer illustration viewBox coordinates.
}

function layoutFor(unit: SignalUnit): TerminalLayout | undefined {
  const kit = /^(Transmitter|Receiver) · Binary (B-540-EXT-70-SLIM|B-660-EXT-444-40|B-360-1CAT-30)$/.exec(unit.label);
  if (kit && unit.part === (kit[1] === 'Transmitter' ? 'tx' : 'rx')) return binary(kit[2], unit.part === 'tx');
  if (unit.label === 'AVPro Edge AC-MX-42') return matrix();
  if (unit.label === 'Episode EA-MINI-5.1D-200') return episode();
  if (unit.label === 'Origin A1650') return distributed();
  if (unit.label === 'Origin SUBA150') return subwoofer();
  if (unit.label === 'Control4 CORE 1' || unit.label === 'Control4 CORE Lite') return smallCore(unit.label.endsWith('Lite'));
  if (unit.label === 'Control4 CORE 5') return core5();
  if (unit.label === 'Q-SYS Core Nano' || unit.label === 'Q-SYS Core 8 Flex') return qsys(unit.label.endsWith('Flex'));
  const amp = /^Origin PROA(125|250|1000|1200)\.([124])(D?)$/.exec(unit.label);
  if (amp) return origin(Number(amp[2]),Number(amp[1])>=1000,!!amp[3]);
  const channels = receivers.get(unit.label);
  if (channels) return receiver(unit.label,channels);
}

// An older frozen snapshot or a field addition must never be attached to
// a drawing merely because its visible name resembles a supported model.
export function terminalLayout(unit: SignalUnit) {
  const layout = layoutFor(unit);
  if (layout && layout.sockets.every(s => !s.id ||
    unit.ports.some(p => !p.manual && p.id === s.id && p.kind === s.kind))) return layout;
}
