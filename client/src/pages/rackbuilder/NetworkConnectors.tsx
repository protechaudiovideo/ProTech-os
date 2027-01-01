import { Button } from '@/components/ui/button';
import { networkConnectors, networkTerminalProfile, type NetworkProfile } from '@shared/network-connectors';
import { rackModels } from '@shared/rack-art';
import type { SignalUnit } from '@shared/signal-types';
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

function details(model: string): Detail[] {
  switch (model) {
    case 'Dream Machine Pro':
    case 'UDM-PRO-MAX':
    case 'UDM-SE':
    case 'UDM-Beast':
      return [gateway(model)];
    case 'AN-220-RT':
      return [{ crop:[670,10,226,70], targets:[['lan-1',750,46,'',54,40], ['wan-1',816,46,'',54,40]] }];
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
      return [{ crop:[416,78,235,83], size:[1000,180], targets:[['interface-1',518,118,'UPS']] }];
    case 'WB-250-IPW-2':
      return [{ crop:[0,0,200,90], size:[200,90], targets:[['network-1',77,57]] }];
    case 'WB-300-IP-3':
      return [{ crop:[27,0,285,90], size:[340,90], targets:[['network-1',147,49], ['ups-1',277,47]] }];
    case 'UNVR':
    case 'UNVR-G2':
      return [{ crop:[168,15,202,64], targets:[['network-1',247,56], ['network-2',289,59,'SFP+']] }];
    case 'UNVR-Pro':
      return [{ crop:[756,18,193,75], size:[1000,180], targets:[['network-1',856,57,'LAN'], ['network-2',895,61,'SFP+']] }];
    case 'UNVR-Instant':
      return [{ crop:[26,4,249,70], size:[456,97], targets:[
        ...Array.from({length:6},(_,i): Target => ['camera-'+(i+1),55+i*31,33,String(i+1),31,42]),
        ['network-1',253,33,'LAN'],
      ] }];
    case 'USP-PDU-Pro':
      return [
        { face:'front', crop:[785,88,160,90], size:[1000,180], targets:[
          ['network-1',845,147], ['bypass-22',893,122,'',40,26], ['bypass-23',893,148,'',40,26],
        ] },
        { face:'rear', crop:[62,88,160,90], size:[1000,180], targets:[['bypass-24',163,148]] },
      ];
    case 'UPS-2U-US':
      return [{ crop:[712,48,218,126], size:[1000,180], targets:[
        ['surge-in',813,90], ['surge-out',863,90], ['network-1',863,141],
      ] }];
    case 'UPS-Tower-US':
      return [
        { crop:[25,2,150,68], size:[200,568], targets:[['network-1',100,34,'MGMT']] },
        { crop:[25,410,150,68], size:[200,568], targets:[['surge-in',75,442], ['surge-out',125,442]] },
      ];
    case 'UCI':
      return [
        { face:'front', crop:[770,7,170,81], targets:[['network-1',854,56]] },
        { face:'rear', crop:[415,7,170,81], targets:[['coax-1',500,52]] },
      ];
    case 'S33':
      return [{ crop:[1,43,108,136], size:[110,330], targets:[['network-1',55,83], ['network-2',55,137]] },
        { crop:[1,184,108,136], size:[110,330], targets:[['coax-1',55,252]] }];
    case 'UCK-G2-SSD':
      return [{ crop:[0,0,184,62], size:[310,62], targets:[['network-1',84,41]] }];
    case 'OVRC-300-PRO':
      return [{ crop:[234,0,211,90], size:[490,90], targets:[['network-1',311,55]] }];
    case 'CORE 3':
      return [{ crop:[245,14,209,76], size:[454,90], targets:[['lan-1',364,59,'',34], ['network-1',398,59,'',34]] }];
    case 'CORE Lite':
      return [{ crop:[218,0,182,61], size:[400,61], targets:[['network-1',346,33,'LAN']] }];
    case 'CP4':
      return [{ crop:[720,7,220,77], targets:[['network-1',783,51]] }];
    case 'IP2IR': {
      // Global Caché's front panel photo shows Ethernet on the left,
      // followed by DC and the IR learner. The three IR outputs are opposite.
      const width = 320, height = 116;
      return [{ crop:[0,0,width,height], size:[width,height], targets:[['network-1',76,58,'',105,96]],
        layout:{width,height,name:'iTach Ethernet',sockets:[
          socket('rj45',76,58,105,96,'LAN'), socket('dc',186,58,92,89,'5 V'),
          socket('ir-window',271,58,55,65,'IR'),
        ]} }];
    }
    case 'Caséta Smart Hub':
      return [{ crop:[153,27,146,63], size:[450,90], targets:[['network-1',263,68]] }];
    case 'A1842':
      return [{ crop:[124,18,202,68], size:[450,90], targets:[['network-1',271,60]] }];
    case 'TV 4K 128 GB (Wi-Fi and Ethernet)':
      return [{ crop:[0,0,202,68], size:[202,68], targets:[['network-1',101,33]] }];
    case 'Connect:Amp':
      return [{ crop:[82,14,205,60], size:[450,180], targets:[['network-1',117,47,'1',32], ['network-2',150,47,'2',32]] }];
    case 'Amp':
      return [{ crop:[81,15,234,71], size:[448,132], targets:[['network-1',179,44,'1'], ['network-2',222,44,'2']] }];
    case 'Port':
      return [{ crop:[82,7,202,63], size:[450,90], targets:[['network-1',160,33,'1'], ['network-2',203,33,'2']] }];
    case 'Amp Multi':
      return [{ crop:[322,39,253,69], size:[1000,180], targets:[['network-1',457,67,'LAN']] }];
    case 'AVR-X2800H':
    case 'AVR-S970H':
    case 'AVR-S980H':
      return [{ crop:[262,19,220,89], size:[1000,370], targets:[['network-1',346,66,'LAN']] }];
    case 'AVR-X3900H':
    case 'AVR-X6800H':
    case 'STEREO 70s':
    case 'CINEMA 50': {
      const x = model === 'STEREO 70s' ? 283 : model === 'AVR-X6800H' ? 175 : 256;
      const height = model === 'STEREO 70s' ? 247 : model === 'CINEMA 50' ? 374 : 385;
      return [{ crop:[x-95,6,215,82], size:[1000,height], targets:[['network-1',x,54,'LAN']] }];
    }
    default: return [];
  }
}

// Some network sockets already have measured positions on the signal
// drawing. Select by reviewed connector text, never by RJ45 shape alone.
// Restrict this projection to landmarks with no signal assignment of their own.
function signalDetail(profile: NetworkProfile, unit?: SignalUnit): Detail[] {
  const spec = networkTerminalProfile(profile.model);
  if (!spec || (unit && (unit.label !== spec.label || unit.part !== spec.part))) return [];
  // The label identifies an illustration only. This object never enters the wiring plan.
  const layout = terminalLayout(unit ?? { ...spec, name:profile.model, id:'', sourceKey:'' });
  if (!layout) return [];
  const labels: Record<string,string> = {
    'LAN':'network-1', 'IP CONTROL':'network-1', 'TCP/IP':'network-1', 'NETWORK':'network-1',
    'LAN A':'network-1', 'LAN B':'network-2', 'PoE IN':'network-1', 'LAN OUT':'lan-1',
    'DANTE':'network-2', 'PRI':'network-2', 'SEC':'network-3',
    'THRU':'lan-1', 'PoE':'network-1', 'REMOTE':'network-1',
  };
  const sockets = layout.sockets.filter(s => s.jack === 'rj45' && !s.id).map(s => ({
    ...s, id:/^[1-8]$/.test(s.text) ? 'camera-'+s.text : labels[s.text],
  }));
  if (!sockets.length || sockets.some(s=>!s.id)) return [];
  const x = Math.min(...sockets.map(s => s.x-s.w/2));
  const y = Math.min(...sockets.map(s => s.y-s.h/2));
  const x2 = Math.max(...sockets.map(s => s.x+s.w/2));
  const y2 = Math.max(...sockets.map(s => s.y+s.h/2));
  const height = Math.min(layout.height, (y2-y)*1.32);
  const width = Math.min(layout.width, Math.max(height*3, (x2-x)+20));
  const left = Math.max(0, Math.min(layout.width-width, (x+x2-width)/2));
  const top = Math.max(0, Math.min(layout.height-height, (y+y2-height)/2));
  const targets: Target[] = sockets.map(s => {
    // Control4 CORE 1 label boxes slightly overhang their jack, unlike the hit regions.
    const width = Math.min(s.w, ...sockets.filter(o => o!==s && Math.abs(s.y-o.y)<(s.h+o.h)/2).map(o => Math.abs(s.x-o.x)));
    return [s.id,s.x,s.y,'',width,s.h];
  });
  const context = layout.sockets.filter(s => s.x-s.w/2 >= left && s.y-s.h/2 >= top &&
    s.x+s.w/2 <= left+width && s.y+s.h/2 <= top+height &&
    // In an enlarged detail, hide the neighboring antenna label that
    // overlaps the controller's PoE legend at small phone widths.
    !(profile.model === 'CORE 1' && s.jack === 'dc'));
  return [{ crop:[left,top,width,height], size:[layout.width,layout.height], targets,
    layout:{...layout,sockets:context} }];
}

export function networkRegions(profile: NetworkProfile, unit?: SignalUnit) {
  const device = rackModels.find(d => d.model === profile.model);
  const current = device && networkConnectors(device);
  if (!current || !profile.source || profile.positionUnknown || profile.face !== current.face || current.ports.length !== profile.ports.length) return [];
  if (current.ports.some(jack => !profile.ports.some(p =>
    p.id === jack.id && p.media === jack.media && p.role === jack.role && p.format === jack.format && p.face === jack.face))) return [];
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
  const device = rackModels.find(d => d.model === profile.model);
  const ports = new Map(profile.ports.map(p => [p.id,p]));
  if (!device || !regions.length) {
    return <p className="text-label text-ink-muted">Connector guide · positions unverified</p>;
  }
  return <div className="flex min-w-0 gap-2" role="group" data-testid="network-face" aria-label={profile.model+' network ports'}>
    {regions.map(({ face = profile.face, crop, size = [1000,90], layout, targets }, i) => {
      const [left,top,width,height] = crop;
      return <div key={i} className="min-w-0 flex-1">
        {regions.length > 1 && <div className="text-label text-ink-muted">
          {face === 'front' ? 'Front' : 'Rear'}{regions.every(r=>!r.face) && (i ? ' · lower' : ' · upper')}
        </div>}
        <div className="relative overflow-hidden rounded-md" data-face={face} style={{aspectRatio: width+' / '+height}}>
          <svg aria-hidden="true" className="absolute inset-0" width="100%" height="100%" viewBox={crop.join(' ')}>
            <svg width={size[0]} height={size[1]}>
              {layout ? <TerminalDrawing layout={layout}/> : <EquipmentFigure device={{ model: device.model, manufacturer: device.manufacturer, ru: device.ru ?? null }}
                face={face} mounted={false}/>}
            </svg>
            {targets.map(([id,x,y,text]) => text && <text key={id} x={x} y={y+3} fontFamily="Arial, sans-serif"
              fontWeight="bold" textAnchor="middle" fontSize={Math.min(10,36/text.length)} fill="white"
              stroke="black" strokeWidth="2" paintOrder="stroke">{text}</text>)}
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
