import { rackArtwork } from '@shared/rack-art';
import type { ArtDevice } from './EquipmentArt';
import { Panel, Port } from './RackPanelArt';

// Each layout follows the front and back diagram for the SKU in rack-switch-models.
const layouts = {
  'usw-24': { ports: 24, label: 'USW', fans: 0 },
  'usw-48-poe': { ports: 48, label: 'USW PoE', fans: 0 },
  'usw-pro-48-poe': { ports: 48, label: 'USW Pro PoE', fans: 0 },
  'usw-pro-max-48-poe': { ports: 48, label: 'USW Pro Max PoE', fans: 4 },
  'usw-pro-xg-24': { ports: 24, label: 'USW Pro XG', fans: 4 },
  'usw-pro-xg-48-poe': { ports: 48, label: 'USW Pro XG PoE', fans: 5 },
};
type Model = keyof typeof layouts;

function SwitchFront({ model }: { model: Model }) {
  const { ports, label, fans } = layouts[model];
  const single = model === 'usw-pro-xg-24';
  const standard24 = model === 'usw-24';
  const groupSize = fans ? 8 : 6;
  return <Panel silver>
    <rect x="53" y="21" width="48" height="48" rx="5" fill="#16171a" />
    <circle cx="77" cy="45" r="13" stroke="#3255d1" strokeWidth="4" fill="#0b235f" />
    <circle cx="77" cy="45" r="6" fill="#b9e3ff" />
    <text x="77" y="80" textAnchor="middle" fontSize="7" fill="#222833">{label}</text>
    <path d="M119 7H912" stroke="#555d67" strokeDasharray="152 7" strokeWidth="3" />
    {Array.from({ length: ports }, (_, i) => {
      const col = single ? i : Math.floor(i / 2);
      const x = (standard24 ? 495 : 134) + col * 29.25 + Math.floor(col / groupSize) * 5;
      const y = single ? 56 : i % 2 ? 60 : 30;
      return <g key={i} transform={`translate(${x},${y}) scale(.94 1)`}>
        <Port x={0} y={0} flip={!single && i % 2 === 0} indicator={fans ? '#ccecff' : '#abe76a'} />
        {!!fans && <path d="M-12 -9H12V9H-12Z" fill="#e1f5ff" opacity=".68" />}
      </g>;
    })}
    {Array.from({ length: ports / 12 }, (_, i) => {
      const x = standard24 ? 898 : 864 + (single ? i : Math.floor(i / 2)) * 34;
      const y = single ? 62 : i % 2 ? 60 : 30;
      return <g key={i} data-jack="sfp" transform={`translate(${x},${y})`}>
        <rect x="-15" y="-12" width="30" height="24" fill="#12151b" stroke="#888f9b" strokeWidth="3" />
        <path d="M-9 7H9" stroke="#565d63" strokeWidth="3" />
      </g>;
    })}
    <circle cx="928" cy="80" r="2.5" fill="#44484f" />
  </Panel>;
}

function SwitchRear({ model }: { model: Model }) {
  const { fans } = layouts[model];
  const firstFan = model === 'usw-pro-max-48-poe' ? 355 : 262;
  return <Panel silver>
    {!fans && <path d="M84 9H889" stroke="#555d67" strokeWidth="3" strokeDasharray="155 7" />}
    <rect x="81" y="16" width="51" height="17" fill="#b0b5bc" />
    {model.startsWith('usw-pro-') && <g data-jack="backup">
      <rect x="82" y="41" width="130" height="37" rx="6" fill="#101115" stroke="#767d84" strokeWidth="4" />
      <path d="M99 55H199M99 64H199" stroke="#b29968" strokeWidth="3" strokeDasharray="3 6" />
    </g>}
    {Array.from({ length: fans }, (_, i) => <circle key={i} data-fan="" cx={firstFan + 96 * i} cy="45"
      r="30" stroke="#101115" strokeWidth="14" strokeDasharray="33 4.7" fill="#acb1b7" />)}
    <path d="M704 43h39m-39 7h57m-57 7h52" stroke="#868a90" strokeWidth="3" />
    <g data-jack="power" transform="translate(853,49)">
      <rect x="-34" y="-26" width="68" height="52" rx="4" fill="#62676e" />
      <path d="M-26 18V-7L-15 -18H15L26 -7V18Z" fill="#141619" />
      <path d="M-15 3v9M0 -9v9M15 3v9" stroke="#c3c5c9" strokeWidth="4" />
      {!!fans && <rect x="39" y="-7" width="7" height="14" fill="#636977" />}
    </g>
  </Panel>;
}

function PatchPanel({ silver, rear }: { silver: boolean; rear: boolean }) {
  return <Panel silver={silver} wrap={!silver}>
    {rear && <path d="M55 10H945M55 80H945" stroke={silver ? '#7d8288' : '#848990'} strokeWidth="7" />}
    {Array.from({ length: 24 }, (_, i) => <g key={i} transform={`translate(${74.5 + i * 37},45)`}>
      <rect data-keystone="" x="-15" y="-17" width="30" height="34" fill="#090b0e" stroke={silver ? '#888d94' : '#484c51'} />
      {!silver && !rear && <>
        <rect x="-15" y="-35" width="30" height="11" fill="#e1e4e8" />
        <text y="32" fontSize="10" textAnchor="middle">{i + 1}</text>
      </>}
    </g>)}
  </Panel>;
}

export function switchArt(device: ArtDevice, face: 'front' | 'rear') {
  const key = rackArtwork(device).artKey;
  const rear = face === 'rear';
  if (key && Object.hasOwn(layouts, key)) {
    return rear ? <SwitchRear model={key as Model} /> : <SwitchFront model={key as Model} />;
  }
  if (key === 'uacc-rack-panel-patch-blank-24' || key === 'wp-bpp-24') {
    return <PatchPanel silver={key !== 'wp-bpp-24'} rear={rear} />;
  }
  if (key === 'sr-blnk-1u' || key === 'sr-blnk-3u') return <Panel wrap rowHeight={key === 'sr-blnk-3u' ? 270 : 90} />;
  if (key === 'rk-bgp1u' || key === 'sr1ubrush') return <Panel wrap>
    <rect x="87" y="13" width="826" height="64" rx="13" fill="#07090c" />
    <path d="M99 43H901M99 49H901" stroke="#383c42" strokeDasharray="2 3" strokeWidth="53" />
    <path d="M90 46H910" stroke="#07090c" strokeWidth="4" />
    {rear && <path d="M61 83H939" stroke="#626871" strokeWidth="7" strokeDasharray="25 8" />}
  </Panel>;
}
