import { rackArtwork } from '@shared/rack-art';
import type { ArtDevice } from './EquipmentArt';
import { Panel, Port } from './RackPanelArt';

// Match only the reviewed models. Compact items keep their proportions even when
// a user allocates a full row, or the gallery shows a non-rack endpoint.
export function sourceDetailsArt(device: ArtDevice, face: 'front' | 'rear') {
  const key = rackArtwork(device).artKey;
  const tag = face === 'front' ? { 'data-front': key } : { 'data-rear': key };
  const rear = face === 'rear';
  if (key === 'ac-mv-41') return <Panel><g {...tag}><Multiviewer rear={rear} /></g></Panel>;
  if (key === 'renegade-2k-2') return <Panel tall shelf><g {...tag}><Renegade rear={rear} /></g></Panel>;
  const box = key === 'b100s' ? '0 0 450 90' : key === 'heos-amp-hs2' ? '0 0 450 270'
    : key === 'dds-btn44' ? '0 0 177 208' : key === 'tvamp2' ? '0 0 450 83' : null;
  if (!box) return;
  return <svg {...tag} aria-hidden="true" width="100%" height="100%" viewBox={box} preserveAspectRatio="xMidYMax meet"
    className="pointer-events-none block" fontFamily="Arial, sans-serif" fill="#eef1f4">
    {key === 'b100s' && <Bluesound rear={rear} />}
    {key === 'heos-amp-hs2' && <HeosAmp rear={rear} />}
    {key === 'dds-btn44' && <WallInterface rear={rear} />}
    {key === 'tvamp2' && <Cresza rear={rear} />}
  </svg>;
}

function Jack({ x, y, color = '#848a92' }: { x: number; y: number; color?: string }) {
  return <circle cx={x} cy={y} r="8" fill="#0c1015" stroke={color} strokeWidth="4" />;
}

function Block({ x, y, n }: { x: number; y: number; n: number }) {
  return <g transform={'translate(' + x + ' ' + y + ')'}>
    <rect width={7 * n + 3} height="16" fill="#429768" stroke="#151719" />
    <path d={'M3 8h' + 7 * n} stroke="#172520" strokeWidth="9" strokeDasharray="4 3" />
  </g>;
}

function FigureEight({ x, y }: { x: number; y: number }) {
  return <g transform={'translate(' + x + ' ' + y + ')'}>
    <rect x="-17" y="-10" width="34" height="20" rx="9" fill="#090a0c" stroke="#959da8" strokeWidth="2" />
    {[-8, 8].map(dx => <circle key={dx} cx={dx} r="3" fill="#bcc0c3" />)}
  </g>;
}

// B100S owner’s manual, identification of controls, page 5.
function Bluesound({ rear }: { rear: boolean }) {
  return <g transform="translate(80 1)">
    <rect x="1" y="1" width="288" height="86" rx="4" fill="#25292e" stroke="#575d65" strokeWidth="2" />
    {rear ? <>
      <Port x={36} y={29} /><rect x="22" y="47" width="28" height="13" fill="#0a0c10" stroke="#c3c8cd" />
      <Jack x={76} y={21} color="#e9ad69" />
      <rect x="66" y="39" width="20" height="18" fill="#08090a" stroke="#969ba2" />
      {[99, 126, 196, 223].map(x => <Block key={x} x={x} y={13} n={3} />)}
      <Jack x={173} y={21} /><Jack x={262} y={21} />
      <path d="M97 58h21" stroke="#08090b" strokeWidth="7" />
      <Jack x={141} y={53} /><Block x={162} y={47} n={4} /><FigureEight x={243} y={54} />
    </> : <>
      <path d="M2 45h286" stroke="#090a0e" strokeWidth="8" />
      <path d="M140 45h10" stroke="#6ed6fa" strokeWidth="4" />
      <text x="145" y="35" textAnchor="middle" fontSize="18" letterSpacing="2">BLUESOUND</text>
      <text x="145" y="62" textAnchor="middle" fontSize="8" letterSpacing="2">PROFESSIONAL</text>
      <text x="255" y="77" fontSize="8">B100S</text>
    </>}
  </g>;
}

// HEOS Amp HS2 manual, front and rear views, pages 9 and 11.
function HeosAmp({ rear }: { rear: boolean }) {
  return <g transform="translate(2 78)">
    <path d="M35 184h60M350 184h60" stroke="#555a61" strokeWidth="11" />
    <rect x="2" y="2" width="442" height="178" rx="8" fill="#202327" stroke="#505862" strokeWidth="3" />
    <path d="M4 58Q185 105 442 124" stroke="#111318" strokeWidth="4" fill="none" />
    {rear ? <>
      <rect x="50" y="26" width="349" height="130" rx="13" fill="#222529" stroke="#0d0e12" strokeWidth="3" />
      <g transform="translate(72 83) rotate(90)"><FigureEight x={0} y={0} /></g>
      <circle cx="192" cy="65" r="4" fill="#727982" />
      <rect x="113" y="79" width="152" height="74" rx="4" fill="#121417" />
      {['#be4041', '#47494b', '#be4041', '#47494b'].map((c, i) =>
        <circle key={i} cx={135 + i * 36} cy="113" r="12" fill="#181a1e" stroke={c} strokeWidth="7" />)}
      <rect x="303" y="51" width="22" height="18" fill="#070809" stroke="#83848a" strokeWidth="2" />
      <rect x="332" y="42" width="13" height="27" fill="#08090b" stroke="#c0c6cd" strokeWidth="2" />
      <Port x={370} y={56} flip /><Jack x={286} y={125} color="#ae90bf" />
      <Jack x={315} y={95} color="#ededed" /><Jack x={315} y={124} color="#ce4444" />
      <Jack x={345} y={134} /><circle cx="372" cy="127" r="6" fill="#73787e" />
    </> : <>
      <path d="M10 4v174M436 4v174" stroke="#989da5" strokeWidth="6" />
      <rect x="190" y="169" width="66" height="9" fill="#649ed3" />
    </>}
  </g>;
}

function Hdmi({ x, y, input = false }: { x: number; y: number; input?: boolean }) {
  return <path data-jack={input ? 'hdmi-in' : 'hdmi-out'} transform={'translate(' + x + ' ' + y + ')'}
    d="M-15-6h30v7l-5 5h-20l-5-5Z" fill="#07090b" stroke="#c1c5c7" strokeWidth="2" />;
}

function Multiviewer({ rear }: { rear: boolean }) {
  if (!rear) return <>
    <text x="85" y="41" fontWeight="bold" fontSize="22">AV<tspan fontSize="14">Pro</tspan><tspan fill="#86c95e" fontSize="10"> EDGE</tspan></text>
    <text x="117" y="55" fontSize="9">AC-MV-41</text>
    <rect x="275" y="12" width="108" height="66" rx="4" fill="#121418" stroke="#41444a" />
    {[[479, 30], [479, 57], [450, 44], [507, 44], [535, 29], [535, 59]].map(([x, y], i) =>
      <rect key={i} x={x} y={y - 11} width="20" height="21" rx="3" fill="#d7dadd" />)}
    <path d="M593 45h288" stroke="#c4c9cb" strokeWidth="2" />
    {[1, 2, 3, 4].map(n => <g key={n} transform={'translate(' + (570 + n * 65) + ' 0)'}>
      <rect y="16" width="21" height="21" rx="2" /><rect y="54" width="21" height="21" rx="2" />
      <text x="8" y="13" fontSize="9">{n}</text>
    </g>)}
  </>;
  return <>
    {[0, 1, 2, 3].map(i => <g key={i} transform={'translate(' + (68 + i * 156) + ' 0)'}>
      <rect y="8" width="142" height="74" rx="3" stroke="#bbbec2" fill="none" />
      <Jack x={20} y={23} color="#eceeef" /><Jack x={51} y={23} color="#c14543" />
      <Block x={88} y={19} n={5} /><Hdmi x={31} y={66} input /><Hdmi x={109} y={66} />
    </g>)}
    <Block x={691} y={19} n={5} /><rect x="745" y="14" width="23" height="21" fill="#090c0d" stroke="#a2a6ad" />
    <Hdmi x={753} y={66} /><Block x={785} y={19} n={3} /><Port x={846} y={22} flip />
    <path d="M788 67h20" stroke="#0b0d0f" strokeWidth="9" /><Jack x={846} y={64} />
    <circle cx="899" cy="64" r="7" fill="#aaaeb0" />
  </>;
}

function Renegade({ rear }: { rear: boolean }) {
  return <g transform="translate(0 23)">
    <rect x="45" y="1" width="910" height="132" rx="5" fill="#232427" stroke="#51535a" strokeWidth="2" />
    {rear ? <>
      {['CHANNEL B OUTPUT', 'INPUT FROM AMPLIFIER', 'CHANNEL A OUTPUT'].map((label, i) =>
        <g key={i} transform={'translate(' + (159 + 341 * i) + ' 0)'}>
          <rect x="-86" y="17" width="172" height="100" rx="7" fill="none" stroke="#8d949b" strokeWidth="2" />
          <text y="30" textAnchor="middle" fontSize="10">{label}</text>
          {[-42, 42].map(x => <g key={x} data-jack="speakon">
            <circle cx={x} cy="70" r="29" fill="#0a0b0c" stroke="#373a3e" strokeWidth="5" />
            <circle cx={x} cy="70" r="14" fill="#151719" stroke="#52565a" strokeWidth="3" />
            <rect x={x - 6} y="46" width="12" height="14" fill="#878b8e" />
          </g>)}
        </g>)}
      {[276, 615].map(x => <g key={x}>{[26, 50, 74, 98].map(y =>
        <path key={y} d={'M' + x + ' ' + y + 'h102'} stroke="#989da1" strokeWidth="11" strokeDasharray="13 16" />)}</g>)}
    </> : <g stroke="#48b7df" strokeWidth="6" fill="none">
      <path d="M429 38h57l-57 52h68M498 69h14a24 20 0 1 1 35 0h18" />
      <text x="498" y="86" fill="#e9f3f6" fontSize="13" stroke="none">ZERO-OHM</text>
      <path d="M427 101h140" strokeWidth="3" />
    </g>}
  </g>;
}

function WallInterface({ rear }: { rear: boolean }) {
  return <>
    {[49, 132].map(x => <g key={x}>
      <rect x={x - 30} y="4" width="60" height="200" fill="#b2b4b8" rx="5" />
      {[14, 194].map(y => <circle key={y} cx={x} cy={y} r="5" fill="#191b1e" />)}
    </g>)}
    <rect x="3" y="30" width="171" height="148" rx="9" fill="#c6c7c9" stroke="#85898f" strokeWidth="3" />
    {rear ? <>
      <Block x={69} y={34} n={5} /><Port x={89} y={94} />
      <text x="89" y="124" fontSize="10" textAnchor="middle" fill="#30363b">DANTE / PoE</text>
      <text x="15" y="167" fontSize="12" fontWeight="bold" fill="#272c30">RDL</text>
    </> : <>
      <rect x="17" y="34" width="60" height="139" rx="7" fill="#a9acaf" />
      <circle cx="47" cy="54" r="7" fill="#d4d5d6" stroke="#747881" />
      <path d="M31 54h1" stroke="#50bc70" strokeWidth="6" /><path d="M63 54h1" stroke="#509fe0" strokeWidth="6" />
      <path d="M39 90l16-15-8-7v30l8-7-16-15" fill="none" stroke="#545c64" strokeWidth="3" />
      <Jack x={113} y={58} color="#eee" /><Jack x={144} y={58} color="#c74743" />
      <Jack x={129} y={86} /><Jack x={129} y={131} />
      <circle cx="129" cy="151" r="4" fill="#57ba64" />
    </>}
  </>;
}

// TVAMP2 manufacturer photo. Its DC jack and master switch are on the left.
function Cresza({ rear }: { rear: boolean }) {
  return <>
    <rect x="2" y="2" width="446" height="78" rx="4" fill="#212327" stroke="#555960" strokeWidth="3" />
    {rear ? <>
      <rect x="14" y="19" width="30" height="43" rx="3" fill="#101216" stroke="#83878e" />
      <text x="29" y="35" fontSize="10" textAnchor="middle">I</text><text x="29" y="54" fontSize="10" textAnchor="middle">O</text>
      <Jack x={71} y={55} /><text x="59" y="37" fontSize="9">24V</text>
      <rect x="88" y="11" width="29" height="46" rx="4" fill="#3c4044" />
      <rect x="126" y="44" width="33" height="22" fill="#ae303f" />
      <path d="M129 50h28" stroke="#f7efea" strokeDasharray="3 3" strokeWidth="7" />
      <Jack x={177} y={54} /><Jack x={199} y={54} /><Hdmi x={261} y={58} input />
      <Jack x={304} y={22} color="#ededed" /><Jack x={304} y={54} color="#d34542" /><Jack x={335} y={22} />
      <rect x="325" y="43" width="20" height="22" fill="#0c0d10" stroke="#535861" />
      <g transform="translate(378 37) scale(1.6)"><Block x={0} y={0} n={4} /></g>
    </> : <>
      <text x="20" y="26" fontSize="13" fontWeight="bold" fill="#4f9579">CRESZA</text>
      <circle cx="76" cy="54" r="3" /><circle cx="99" cy="54" r="3" />
      <text x="426" y="66" fontSize="12" textAnchor="end" fontWeight="bold">TVAMP2</text>
    </>}
  </>;
}
