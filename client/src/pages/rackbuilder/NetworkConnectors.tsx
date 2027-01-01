import { Button } from '@/components/ui/button';
import { networkConnectors, networkModel, networkTerminalProfile, type NetworkProfile } from '@shared/network-connectors';
import type { SignalUnit } from '@shared/signal-types';
import { terminalTargets } from './terminal-targets';
import { terminalLayout, type TerminalLayout } from './terminal-layout';
import { TerminalDrawing } from './TerminalDrawing';
import { socket } from './terminal-parts';
import { EquipmentFigure } from './EquipmentFigure';

type Face = NetworkProfile['face'];
type Box = [x: number, y: number, width: number, height: number];
type Target = [id: string, x: number, y: number, text?: string, width?: number, height?: number];
type Detail = {
  crop: Box;
  targets: Target[];
  face?: Face;
  size?: [width: number, height: number];
  layout?: TerminalLayout;
  // A close-up may straddle an unrelated connector. Keep the actual
  // model artwork within these windows on a matching panel surface.
  focus?: { fill: string; windows: Box[] };
};
type Props = {
  profile: NetworkProfile;
  unit?: SignalUnit;
  selected?: string;
  disabled?: boolean;
  onSelect: (id: string) => void;
};

// A detail is a window onto the same flat SVG used by the elevation. The
// cabinet never scales independently on either axis. Coordinates and touch
// regions are in the original drawing units. No geometry is inferred from
// connection counts, artwork URLs, or a device's position in the rack.
function gateway(model: string): Detail {
  const beast = model === 'UDM-Beast';
  const pro = model === 'Dream Machine Pro';
  const x = beast ? 659 : pro ? 704 : 699;
  const targets = Array.from({ length: beast ? 10 : 8 }, (_, i): Target => [
    (beast && i === 9 ? 'wan-' : 'lan-') + (i + 1), x + Math.floor(i / 2) * 32,
    i % 2 ? pro ? 60 : 59 : pro ? 30 : 31, String(i + 1), 32, pro ? 30 : 28,
  ]);
  if (beast) {
    targets.push(['lan-11',835,32,'11',36,26], ['lan-12',835,58,'12',36,26],
      ['wan-13',890,32,'13',40,26], ['lan-14',890,58,'14',40,26]);
  } else {
    const sfp = pro ? 910 : 903;
    targets.push(['wan-9',pro ? 866 : 855,pro ? 60 : 59,'9',40,36],
      ['wan-10',sfp,32,'10',40,26], ['lan-11',sfp,58,'11',40,26]);
  }
  return { crop: beast ? [632,0,282,90] : pro ? [675,0,260,90] : [675,0,250,90], targets };
}

const isolate = (fill: string, ...windows: Box[]) => ({ fill, windows });

function details(model: string): Detail[] {
  switch (model) {
    case 'Dream Machine Pro':
    case 'UDM-PRO-MAX':
    case 'UDM-SE':
    case 'UDM-Beast':
      return [gateway(model)];
    case 'AN-220-RT':
      return [{ crop:[695,13,175,54], targets:[['lan-1',750,46,'',54,40], ['wan-1',816,46,'',54,40]] }];
    case 'AN-520-RT':
      return [{ crop:[720,10,230,74], targets:[['lan-2-sfp',748,45,'SFP'], ['lan-2',794,46,'RJ45'],
        ['lan-1',860,46], ['wan-1',916,46]] }];
    case 'PoE Gateway':
      return [{ crop:[205,2,248,90], size:[550,96], targets:[
        ...Array.from({length:8}, (_,i): Target => ['lan-'+(i+1),230+Math.floor(i/2)*32,i%2 ? 57 : 29,String(i+1),32,28]),
        ['lan-9',373,61,'9'], ['lan-10',423,61,'10'],
      ] }];
    case 'WB-800-IPVM-12':
      return [{ crop:[557,109,196,66], size:[1000,180], targets:[
        ['ups-1',610,143], ['accessory-1',655,143], ['network-1',700,143],
      ] }];
    case 'WB-800-IPVM-6':
      return [{ crop:[267,18,198,69], targets:[
        ['network-1',321,57,'NET'], ['accessory-1',366,57,'ACC'], ['ups-1',411,57,'UPS'],
      ] }];
    case 'WB-800-FP':
      return [{ crop:[604,5,260,80], targets:[
        ['pdu-1',637,45,'1'], ['pdu-2',682,45,'2'], ['pdu-3',727,45,'3'],
        ['reserved-1',782,45,'ACC 1'], ['reserved-2',827,45,'ACC 2'],
      ] }];
    case 'WB-OVRC-UPS-1100-1':
    case 'WB-OVRC-UPS-1500-1':
      return [{ crop:[428,87,180,62], focus:isolate('#20242a',[470,87,96,62]), size:[1000,180], targets:[['interface-1',518,118,'UPS']] }];
    case 'WB-250-IPW-2':
      return [{ crop:[0,22,154,56], focus:isolate('#20242a',[54,22,46,56]), size:[200,90], targets:[['network-1',77,57]] }];
    case 'WB-300-IP-3':
      return [{ crop:[104,13,216,68], focus:isolate('#20242a',[111,13,62,68],[255,13,47,68]), size:[340,90], targets:[['network-1',147,49], ['ups-1',277,47]] }];
    case 'UNVR':
    case 'UNVR-G2':
      return [{ crop:[182,23,172,54], focus:isolate('#d0d5db',[214,24,95,54]), targets:[['network-1',247,56], ['network-2',289,59,'SFP+']] }];
    case 'UNVR-Pro':
      return [{ crop:[756,18,193,75], size:[1000,180], targets:[['network-1',856,57,'LAN'], ['network-2',895,61,'SFP+']] }];
    case 'UNVR-Instant':
      return [{ crop:[26,4,249,70], size:[456,97], targets:[
        ...Array.from({length:6},(_,i): Target => ['camera-'+(i+1),55+i*31,33,String(i+1),31,42]),
        ['network-1',253,33,'LAN'],
      ] }];
    case 'USP-PDU-Pro':
      return [
        { face:'front', crop:[804,93,134,80], size:[1000,180], targets:[
          ['network-1',845,147], ['bypass-22',893,122,'',40,26], ['bypass-23',893,148,'',40,26],
        ] },
        { face:'rear', crop:[104,93,134,80], size:[1000,180], targets:[['bypass-24',163,148]] },
      ];
    case 'UPS-2U-US':
      return [{ crop:[712,48,218,126], size:[1000,180], targets:[
        ['surge-in',813,90], ['surge-out',863,90], ['network-1',863,141],
      ] }];
    case 'UPS-Tower-US':
      return [
        { crop:[34,1,132,58], focus:isolate('#f3f5f7',[45,8,78,43]), size:[200,568], targets:[['network-1',100,34,'MGMT']] },
        { crop:[34,413,132,58], size:[200,568], targets:[['surge-in',75,442], ['surge-out',125,442]] },
      ];
    case 'UCI':
      return [
        { face:'front', crop:[770,7,170,81], targets:[['network-1',854,56]] },
        { face:'rear', crop:[415,7,170,81], targets:[['coax-1',500,52]] },
      ];
    case 'S33':
      return [{ crop:[1,43,108,136], size:[110,330], targets:[['network-1',55,83], ['network-2',55,137]] },
        { crop:[1,174,108,136], focus:isolate('#cdd2d9',[12,205,86,70]), size:[110,330], targets:[['coax-1',55,252]] }];
    case 'UCK-G2-SSD':
      return [{ crop:[12,14,144,48], focus:isolate('#191b1f',[62,24,44,33]), size:[310,62], targets:[['network-1',84,41]] }];
    case 'OVRC-300-PRO':
      return [{ crop:[232,24,158,54], focus:isolate('#22242a',[289,24,44,54]), size:[490,90], targets:[['network-1',311,55]] }];
    case 'CORE 3':
      return [{ crop:[304,24,154,56], focus:isolate('#26282c',[348,24,66,56]), size:[454,90], targets:[['lan-1',364,59,'',34], ['network-1',398,59,'',34]] }];
    case 'CORE Lite':
      return [{ crop:[278,11,136,44], focus:isolate('#20242a',[322,11,48,44]), size:[400,61], targets:[['network-1',346,33,'LAN']] }];
    case 'CP4':
      return [{ crop:[699,13,168,58], focus:isolate('#20242a',[764,13,40,58]), targets:[['network-1',783,51]] }];
    case 'IP2IR': {
      // Global Caché’s front panel photo shows Ethernet on the left.
      const width = 320, height = 116;
      return [{ crop:[0,0,width,height], size:[width,height], targets:[['network-1',76,58,'',105,96]],
        layout:{width,height,name:'iTach Ethernet',sockets:[
          socket('rj45',76,58,105,96,'LAN'),
        ]} }];
    }
    case 'Caséta Smart Hub':
      return [{ crop:[198,46,130,44], focus:isolate('#ededed',[240,48,49,38]), size:[450,90], targets:[['network-1',263,68]] }];
    case 'A1842':
      return [{ crop:[199,35,144,48], focus:isolate('#1d2024',[248,35,46,44]), size:[450,90], targets:[['network-1',271,60]] }];
    case 'TV 4K 128 GB (Wi-Fi and Ethernet)':
      return [{ crop:[29,9,144,48], focus:isolate('#191a1c',[76,9,50,48]), size:[202,68], targets:[['network-1',101,33]] }];
    case 'Connect:Amp':
      return [{ crop:[54,24,159,46], focus:isolate('#0986b8',[96,24,75,46]), size:[450,180], targets:[['network-1',117,47,'1',32], ['network-2',150,47,'2',32]] }];
    case 'Amp':
      return [{ crop:[121,20,159,48], focus:isolate('#26282c',[155,20,90,43]), size:[448,132], targets:[['network-1',179,44,'1'], ['network-2',222,44,'2']] }];
    case 'Port':
      return [{ crop:[102,10,159,46], focus:isolate('#202123',[139,17,86,30]), size:[450,90], targets:[['network-1',160,33,'1'], ['network-2',203,33,'2']] }];
    case 'Amp Multi':
      return [{ crop:[365,42,184,50], focus:isolate('#26282c',[432,42,50,50]), size:[1000,180], targets:[['network-1',457,67,'LAN']] }];
    case 'AVR-X2800H':
    case 'AVR-S970H':
    case 'AVR-S980H':
      return [{ crop:[268,39,156,54], focus:isolate('#242529',[319,39,54,54]), size:[1000,370], targets:[['network-1',346,66,'LAN']] }];
    case 'AVR-X3900H':
    case 'AVR-X6800H':
    case 'STEREO 70s':
    case 'CINEMA 50': {
      const x = model === 'STEREO 70s' ? 283 : model === 'AVR-X6800H' ? 175 : 256;
      const height = model === 'STEREO 70s' ? 247 : model === 'CINEMA 50' ? 374 : 385;
      return [{ crop:[x-78,27,156,54], focus:isolate('#22252b',[x-20,27,43,54]), size:[1000,height], targets:[['network-1',x,54,'LAN']] }];
    }
    default: return [];
  }
}

// Some network sockets already have measured positions on the signal
// drawing. Select by reviewed connector text, never by RJ45 shape alone.
// Restrict this projection to landmarks with no signal assignment of their own.
function signalDetail(profile: NetworkProfile, unit?: SignalUnit): Detail[] {
  const spec = networkTerminalProfile(profile.model);
  if (!spec) return [];
  const selected = unit ?? { ...spec, name:profile.model, id:'', sourceKey:'' };
  const layout = terminalLayout(selected);
  if (!layout) return [];
  // The full wiring view owns the shared identity and jack legend checks.
  // Preserve the physical arrangement of just those network jacks here.
  const active = terminalTargets(selected,layout,profile).filter(t => t.kind === 'network');
  const sockets = layout.sockets.filter(s => active.some(t => s.x === t.x && s.y === t.y));
  if (!sockets.length || sockets.length !== active.length) return [];
  const x = Math.min(...sockets.map(s => s.x-s.w/2));
  const y = Math.min(...sockets.map(s => s.y-s.h/2));
  const x2 = Math.max(...sockets.map(s => s.x+s.w/2));
  const y2 = Math.max(...sockets.map(s => s.y+s.h/2));
  const height = Math.min(layout.height, (y2-y)*1.32);
  const width = Math.min(layout.width, Math.max(height*3, (x2-x)+20));
  const left = Math.max(0, Math.min(layout.width-width, (x+x2-width)/2));
  const top = Math.max(0, Math.min(layout.height-height, (y+y2-height)/2));
  // On wide recorder panels, print identifiers inside the camera jacks so
  // the numbers stay readable without moving the LAN jack or its hit area.
  const recorder = active.some(t => t.id.startsWith('camera-'));
  const targets: Target[] = sockets.map(s => {
    // Control4 CORE 1 label boxes slightly overhang their jack, unlike the hit regions.
    const width = Math.min(s.w, ...sockets.filter(o => o!==s && Math.abs(s.y-o.y)<(s.h+o.h)/2).map(o => Math.abs(s.x-o.x)));
    const target = active.find(t => s.x === t.x && s.y === t.y)!;
    return [target.id, s.x, s.y, recorder ? s.text : '', width, s.h];
  });
  return [{ crop:[left,top,width,height], size:[layout.width,layout.height], targets,
    layout:{...layout, sockets: recorder ? sockets.map(s=>({...s,text:''})) : sockets} }];
}

export function networkRegions(profile: NetworkProfile, unit?: SignalUnit) {
  const device = networkModel(profile.model);
  const current = device && networkConnectors(device);
  if (!current || !profile.source || current.source !== profile.source || profile.positionUnknown || profile.face !== current.face || current.ports.length !== profile.ports.length) return [];
  if (current.ports.some(jack => !profile.ports.some(p =>
    p.id === jack.id && p.media === jack.media && p.role === jack.role && p.format === jack.format && p.face === jack.face &&
    p.number === jack.number && p.reference === jack.reference))) return [];
  if (device?.manufacturer === 'Apple' && unit) {
    // Apple TV 4K models share a label but swap HDMI and Ethernet on the rear face.
    const apple = networkTerminalProfile(profile.model);
    if (!apple || unit.label !== apple.label || unit.note !== apple.note || unit.source !== apple.source) return [];
  }
  const hardware = details(profile.model);
  const regions = hardware.length ? hardware : signalDetail(profile,unit);
  const ports = new Map(profile.ports.map(p => [p.id, p]));
  const ids = regions.flatMap(d => d.targets.map(([id]) => id));
  // Fail closed for old, incomplete or unrecognized profiles. The editor
  // below still exposes named jacks and connections without guessing a side.
  if (!regions.length || ids.length !== ports.size || new Set(ids).size !== ids.length || regions.some(region =>
    region.targets.some(([id]) => !ports.has(id) || (ports.get(id)?.face ?? profile.face) !== (region.face ?? profile.face)))) {
    return [];
  }
  return regions;
}

export function NetworkConnectors({ profile, unit, selected, disabled, onSelect }: Props) {
  const regions = networkRegions(profile, unit);
  const device = networkModel(profile.model);
  const ports = new Map(profile.ports.map(p => [p.id,p]));
  if (!device || !regions.length) {
    return <p className="text-label text-ink-muted">Connector guide · positions unverified</p>;
  }
  return <div className="flex min-w-0 gap-2" role="group" data-testid="network-face" aria-label={profile.model+' network ports'}>
    {regions.map(({ face = profile.face, crop, size = [1000,90], layout, targets, focus }, i) => {
      const [left,top,width,height] = crop;
      const art = <svg width={size[0]} height={size[1]}>
        {layout ? <TerminalDrawing layout={layout}/> : <EquipmentFigure device={{ model: device.model, manufacturer: device.manufacturer, ru: device.ru ?? null }}
          face={face} mounted={false}/>}
      </svg>;
      return <div key={i} className="min-w-0 flex-1">
        {regions.length > 1 && <div className="text-label text-ink-muted">
          {face === 'front' ? 'Front' : 'Rear'}{regions.every(r=>!r.face) && (i ? ' · lower' : ' · upper')}
        </div>}
        <div className="relative overflow-hidden rounded-md" data-face={face} style={{aspectRatio: width+' / '+height}}>
          <svg aria-hidden="true" className="absolute inset-0" width="100%" height="100%" viewBox={crop.join(' ')}>
            {!focus ? art : <>
              <rect x={left} y={top} width={width} height={height} fill={focus.fill}/>
              {focus.windows.map(([x,y,w,h]) => <svg key={x+'-'+y} x={x} y={y} width={w} height={h}
                viewBox={[x,y,w,h].join(' ')} overflow="hidden">{art}</svg>)}
            </>}
            {targets.map(([id,x,y,text]) => text && <text key={id} x={x} y={y} dy=".33em" fontFamily="Arial, sans-serif"
              fontWeight="bold" textAnchor="middle" fontSize={layout ? Math.min(30,60/text.length) : Math.min(10,36/text.length)} fill="white"
              stroke="black" strokeWidth={layout ? 6 : 2} paintOrder="stroke">{text}</text>)}
          </svg>
          {targets.map(([id,x,y,,w=38,h=36]) => {
            const port = ports.get(id)!;
            return <div key={id} className="absolute" style={{
              left:(x-w/2-left)/width*100+'%',top:(y-h/2-top)/height*100+'%',width:w/width*100+'%',height:h/height*100+'%',
            }}>
              <Button type="button" surface="cell" data-tap="inline" className="absolute inset-0 group"
                data-testid={'network-face-'+id} disabled={disabled} aria-pressed={selected===id} aria-label={port.label}
                title={port.label} onClick={() => onSelect(id)}>
                <span className="absolute inset-0 rounded-sm group-aria-pressed:bg-brand/20 group-aria-pressed:ring-2 group-aria-pressed:ring-inset group-aria-pressed:ring-brand group-focus-visible:outline-2 group-focus-visible:outline-brand"/>
              </Button>
            </div>;
          })}
        </div>
      </div>;
    })}
  </div>;
}
