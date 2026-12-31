import { rackArtwork } from '@shared/rack-art';
import type { ArtDevice } from './EquipmentArt';
import { Panel, Port } from './RackPanelArt';

const ink = '#555e69';
const dark = '#131820';
const line = '#858c95';

// All coordinates are relative to the 1U plate. The two-bay Pro Max and Beast
// differ in copper bank, optical cages, vents and rear-panel connections.
export function gatewayArt(device: ArtDevice, face: 'front' | 'rear') {
  const key = rackArtwork(device).artKey;
  if (key !== 'udm-beast' && key !== 'udm-pro-max' && key !== 'udm-se') return;
  const beast = key === 'udm-beast';
  const se = key === 'udm-se';
  return <Panel silver>
    <g fill={ink} fontSize="7" textAnchor="middle">
      {face === 'front' ? <g data-front={key}>
        <rect x="72" y="9" width="70" height="70" rx="15" fill={dark} stroke={line} strokeWidth="2" />
        <path d="M92 29v17a15 15 0 0 0 30 0V29h-8v17a7 7 0 0 1-14 0V36h-4v-7Z" fill="#f3f5f8" />
        <path d="M98 27v6M103 22v6M103 37v5" stroke="#68b9ff" strokeWidth="3" />
        {beast ? <path d="M157 8h464" stroke={ink} strokeWidth="4" strokeDasharray="73 6" />
          : <path d="M69 4h864" stroke={line} strokeWidth="2" strokeDasharray="112 5" />}
        {!se && <Bay x={beast ? 159 : 194} />}
        <Bay x={beast ? 400 : se ? 405 : 433} />
        {Array.from({ length: beast ? 10 : 8 }, (_, i) => {
          const top = i % 2 === 0;
          const x = (beast ? 659 : 699) + Math.floor(i / 2) * 32;
          return <g key={i}>
            <Port x={x} y={top ? 31 : 59} flip={top} />
            <text x={x} y={top ? 14 : 83}>{i + 1}{se && ' ϟ'}</text>
          </g>;
        })}
        {!beast && <>
          <Port x={855} y={59} />
          <text x="855" y="39">9 WAN</text>
          <text x="855" y="83">2.5G</text>
        </>}
        {(beast ? [835, 890] : [903]).map((x, i) => <g key={x}>
          <text x={x} y="14">{beast ? i === 0 ? '10G' : '25G' : '10G'}</text>
          {[32, 58].map(y => <g key={y} data-jack="sfp" transform={'translate(' + x + ' ' + y + ')'}>
            <rect x="-16" y="-12" width="32" height="24" fill={dark} stroke={line} strokeWidth="2" />
            <path d="M-11 5h22" stroke="#a39671" strokeDasharray="2 1" strokeWidth="3" />
          </g>)}
        </g>)}
        <circle cx="939" cy="36" r="3.8" fill={dark} />
        <text x="938" y="52" fontSize="5.5">RESET</text>
      </g> : <g data-rear={key}>
        <Backup x={beast ? 121 : 109} />
        {beast ? <>
          <rect x="190" y="46" width="22" height="10" rx="5" fill={dark} stroke={line} strokeWidth="2" />
          <text x="201" y="39">CONSOLE</text>
          {Array.from({ length: 5 }, (_, i) => <Fan key={i} x={292 + i * 81} />)}
        </> : <>
          <path d="M54 6h891" stroke={ink} strokeWidth="4" strokeDasharray="69 6" />
          <text x={se ? 179 : 781} y="36">UniFi</text>
          <text x={se ? 179 : 781} y="45">{se ? 'UDM-SE' : 'UDM-Pro-Max'}</text>
          <text x={se ? 179 : 781} y="56">CE  FCC</text>
        </>}
        <g data-jack="power" transform={'translate(' + (beast ? 867 : 885) + ' 47)'}>
          <rect x="-43" y="-24" width="86" height="49" rx="6" fill={beast ? '#393f48' : '#c0c5ca'} stroke={line} />
          <path d="M-30-12l9-8h42l9 8v31h-60Z" fill={dark} stroke="#777e86" strokeWidth="2" />
          <path d="M-15-3v13M0-11V2M15-3v13" stroke="#c4c7c9" strokeWidth="5" />
          <circle cx="-37" r="3" /><circle cx="37" r="3" />
          <text y="-29">100–240V AC</text>
        </g>
      </g>}
    </g>
  </Panel>;
}

function Bay({ x }: { x: number }) {
  return <g data-bay="hdd" transform={'translate(' + x + ' 16)'}>
    <rect width="222" height="60" rx="3" fill="#e2e5e8" stroke={line} strokeWidth="2" />
    <path d="M10 25v10" stroke="#f2f6ff" strokeWidth="3" />
    <path d="M212 27l-5 3 5 3" stroke={line} fill="none" />
    <circle cx="199" cy="30" r="2" />
  </g>;
}

function Backup({ x }: { x: number }) {
  return <g data-jack="rps" transform={'translate(' + x + ' 48)'}>
    <rect x="-40" y="-11" width="80" height="22" rx="2" fill={dark} stroke={line} strokeWidth="2" />
    <path d="M-29-4h59M-29 4h59" stroke="#91886e" strokeWidth="3" strokeDasharray="2 3" />
    <text y="-17">DC BACKUP</text>
  </g>;
}

function Fan({ x }: { x: number }) {
  return <g data-fan="" transform={'translate(' + x + ' 45)'}>
    <rect x="-38" y="-39" width="76" height="78" rx="4" fill="#bcc3cb" stroke={line} />
    <circle r="34" fill="#242930" />
    {[8, 15, 22, 29].map(r => <circle key={r} r={r} fill="none" stroke="#b7bec5" strokeWidth="3" />)}
    <path d="M-24-24l48 48M24-24l-48 48" stroke="#b7bec5" strokeWidth="3" />
  </g>;
}
