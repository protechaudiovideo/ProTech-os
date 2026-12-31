// Model-specific panels. Solid fills only. The port groupings follow the manufacturer
// drawings linked in the artwork registry. Live assignments belong to Wiring.
import type { ArtDevice } from './EquipmentArt';
import { Panel, Port } from './RackPanelArt';
import { rackArtwork } from '@shared/rack-art';

export function specialArt(device: ArtDevice, face: 'front' | 'rear') {
  const key = rackArtwork(device).artKey;
  const tag = face === 'front' ? { 'data-front': key } : { 'data-rear': key };
  const rear = face === 'rear';
  switch (key) {
    case 'cp4': return <Panel><g {...tag}>{rear ? <ProcessorRear /> : <ProcessorFront />}</g></Panel>;
    case 'ea-amp-8d-70a': return <Panel tall><g {...tag}>{rear ? <EpisodeRear /> : <EpisodeFront />}</g></Panel>;
    case 'u1': return <Panel shelf><g {...tag}>
      <path d="M44 3h5v80h902V3h5v85H44Z" fill="#343940" stroke="#515963" strokeWidth="1.5" />
    </g></Panel>;
    case 'd850': return <Panel tall><g {...tag}>{rear ? <RussoundRear /> : <RussoundFront />}</g></Panel>;
    case 'b-660-mtrx-4x4':
    case 'b-660-mtrx-8x8': {
      const count = key === 'b-660-mtrx-4x4' ? 4 : 8;
      return <Panel><g {...tag}>{rear ? <MatrixRear count={count} /> : <MatrixFront count={count} />}</g></Panel>;
    }
    case 'connect-amp':
    case 'a1842':
    case 'caseta':
    case 'sonos-port':
      // Position these small units at the shelf lip. Never stretch them into rack plates.
      return <svg {...tag} aria-hidden="true" className="pointer-events-none block" width="100%" height="100%"
        viewBox={(device.width === 'full' ? '-240 0 930 ' : '0 0 450 ') + (key === 'connect-amp' ? 180 : 90)}
        preserveAspectRatio="xMidYMax meet"
        fontFamily="Arial, sans-serif" fill="#e3e7ed">
        {key === 'caseta' && <Bridge rear={rear} />}
        {key === 'sonos-port' && <Streamer rear={rear} />}
        {key === 'connect-amp' && <ConnectAmp rear={rear} />}
        {key === 'a1842' && <FirstApple4K rear={rear} />}
      </svg>;
  }
}

function Bridge({ rear }: { rear: boolean }) {
  return <g transform="translate(153 27)">
    <rect x="1" y="1" width="143" height="61" rx="5" fill="#ededed" stroke="#b2b7be" strokeWidth="2" />
    <path d="M1 17H144" stroke="#a2afbf" strokeWidth="6" />
    <path d="M1 17H144" stroke="#effdff" strokeWidth="3" />
    {rear ? <>
      <circle cx="33" cy="41" r="11" fill="#f5f6f7" stroke="#999ea4" />
      <path d="M27 41h12M33 35v12" strokeWidth="2" stroke="#777c82" />
      <path d="M59 37h21l-3 9H62Z" fill="#1c2026" stroke="#a3a5ab" strokeWidth="2" />
      <Port x={110} y={41} flip />
    </> : <text x="72" y="12" fill="#8a919a" fontSize="10" textAnchor="middle" fontWeight="bold">LUTRON</text>}
  </g>;
}

function Streamer({ rear }: { rear: boolean }) {
  return <g transform="translate(82 7)">
    <rect x="1" y="1" rx="6" width="284" height="81" fill="#202123" stroke="#44474d" strokeWidth="2" />
    {!rear ? <path d="M143 1v10" stroke="#fbfdfd" strokeWidth="3" /> : <>
      <path d="M14 82V21q0-13 13-13h232q13 0 13 13v61" fill="none" stroke="#090c10" strokeWidth="2" />
      <circle cx="34" cy="27" r="14" fill="#16191c" stroke="#07090a" />
      <text x="34" y="32" textAnchor="middle" fontSize="15">∞</text>
      <circle cx="34" cy="61" r="13" fill="#292c30" stroke="#090c0e" />
      <circle cx="34" cy="61" r="7" fill="#090a0b" />
      <Port x={78} y={26} flip />
      <Port x={121} y={26} flip />
      <circle cx="164" cy="27" r="5" fill="#08090a" stroke="#656b71" />
      <g fontSize="6" textAnchor="middle">
        <text x="164" y="19">12V</text>
        <text x="99" y="46">IN</text><text x="185" y="46">OUT</text><text x="250" y="46">DIGITAL OUT</text>
      </g>
      {Array.from({ length: 5 }, (_, i) => <g key={i} data-jack="rca" transform={'translate(' + (78 + i * 43) + ' 61)'}>
        {i < 4 && <circle cy="-17" r="2.3" fill={i % 2 ? '#c44c50' : '#e1e5ec'} />}
        <circle r="14" fill="#080b0d" />
        <circle r="7" fill="#090c0e" stroke="#b3b8c0" strokeWidth="2" />
      </g>)}
    </>}
  </g>;
}

function ProcessorFront() {
  return <>
    <g data-mark="crestron" transform="translate(86 45)">
      {Array.from({ length: 6 }, (_, i) => <path key={i} transform={'rotate(' + i * 60 + ')'}
        d="M-4-7Q1-19 16-7Q8-9 5-2L0-5Z" />)}
      <text x="21" y="1" fontSize="17" fontWeight="bold" letterSpacing="1">CRESTRON</text>
      <text x="22" y="14" fontSize="8" letterSpacing="1.6">4-SERIES CONTROL</text>
    </g>
    <g textAnchor="middle" fontSize="8">
      <text x="259" y="30">COMPUTER</text>
      <path d="M247 60V42l6-6h12l6 6v18Z" fill="#0c0e10" stroke="#a2a6ab" strokeWidth="3" />
      <rect x="252" y="45" width="14" height="9" rx="1" fill="#c0c1c4" />
      {['PWR', 'NET', 'MSG', 'HW-R', 'SW-R'].map((label, i) =>
        <g key={label} transform={'translate(' + (307 + i * 32) + ' 48)'}>
          <text y="-18">{label}</text>
          <circle r={i < 3 ? 4 : 5} fill={['#72d18a', '#d6ad5f', '#603b3c'][i] ?? '#0a0e11'} stroke="#545960" />
        </g>)}
    </g>
    <text x="500" y="51" fontSize="12" letterSpacing="1.2">ADVANCED CONTROL PROCESSOR</text>
    <text x="916" y="54" textAnchor="end" fontSize="25" fontWeight="bold">CP4</text>
  </>;
}

// The CP4 uses detachable green terminal blocks. Each aperture is a physical pin.
function Terminals({ x, count }: { x: number; count: number }) {
  return <g transform={'translate(' + x + ' 39)'}>
    <rect width={count * 10} height="24" fill="#3e976e" stroke="#161e22" strokeWidth="2" />
    {Array.from({ length: count }, (_, i) => <g key={i} transform={'translate(' + (5 + i * 10) + ' 7)'}>
      <circle r="3" fill="#c2cec7" />
      <path d="M-2-2l4 4" stroke="#40494a" />
      <rect x="-3" y="6" width="6" height="7" fill="#101719" />
    </g>)}
  </g>;
}

function ProcessorRear() {
  return <g textAnchor="middle" fontSize="9">
    <text x="148" y="28">RELAY OUTPUT 1–8</text>
    <Terminals x={66} count={8} /><Terminals x={150} count={8} />
    <text x="286" y="28">I/O 1–8</text><Terminals x={241} count={9} />
    <text x="424" y="28">IR – SERIAL OUTPUT 1–8</text>
    <Terminals x={342} count={8} /><Terminals x={426} count={8} />
    <text x="542" y="28">COM 1</text><Terminals x={517} count={5} />
    <text x="588" y="28">COM 2</text><Terminals x={573} count={3} />
    <text x="624" y="28">COM 3</text><Terminals x={609} count={3} />
    <text x="682" y="28">MEMORY</text>
    <rect x="652" y="37" width="60" height="5" fill="#070809" />
    <rect x="657" y="54" width="50" height="14" fill="#d4d7d9" />
    <text x="743" y="28">USB</text>
    <rect x="728" y="42" width="30" height="15" fill="#050809" stroke="#b1b7be" strokeWidth="2" />
    <path d="M731 46h24" stroke="#aaaeb5" strokeWidth="3" />
    <text x="783" y="28">LAN</text><Port x={783} y={51} />
    <text x="835" y="28">NET</text><Terminals x={815} count={4} />
    <text x="888" y="28">24 VDC</text>
    <circle cx="888" cy="51" r="12" fill="#0b0d11" stroke="#9e9f9f" strokeWidth="2" />
    <circle cx="888" cy="51" r="3" fill="#b5b9c1" />
    <circle cx="926" cy="51" r="8" fill="#a2a6ac" />
    <path d="M921 51h10M926 46v10" stroke="#121417" strokeWidth="2" />
  </g>;
}

// Legacy Class D series, not the later Dynamic series. Four stereo zone modules.
function EpisodeFront() {
  return <>
    <rect x="46" y="2" width="908" height="85" fill="#1c1f23" />
    <rect x="46" y="89" width="908" height="89" fill="#2f3237" />
    <path d="M46 87h908" stroke="#090c11" strokeWidth="4" />
    <text x="145" y="81" fontSize="8" textAnchor="middle">POWER</text>
    <circle cx="145" cy="108" r="11" fill="#d9e1ef" stroke="#979ca7" strokeWidth="2" />
    <path d="M142 103a6 6 0 1 0 6 0M145 101v7" stroke="#4680c8" strokeWidth="1.7" fill="none" />
    {Array.from({ length: 8 }, (_, i) => <g key={i} transform={'translate(' + (198 + 16 * i) + ' 72)'}>
      <circle r="3.5" fill="#67cff0" />
      <text fontSize="7" textAnchor="middle" y="10">{i + 1}</text>
    </g>)}
    <g data-mark="episode" textAnchor="middle">
      <text x="866" y="44" fontSize="19" letterSpacing="5">epi<tspan fill="#ec5050">s</tspan>ode</text>
      <text x="864" y="60" fontSize="9">EA-AMP-8D-70A</text>
    </g>
  </>;
}

function RcaPair({ x, y, rightFirst = false }: { x: number; y: number; rightFirst?: boolean }) {
  const colors = ['#dce1e6', '#b64041'];
  if (rightFirst) colors.reverse();
  return <g transform={'translate(' + x + ' ' + y + ')'}>
    {colors.map((c, i) => <g key={c} data-jack="rca" transform={'translate(' + (i ? 14 : -14) + ' 0)'}>
      <circle r="11" fill={c} stroke="#94969b" strokeWidth="2" />
      <circle r="6" fill="#0b0d11" stroke="#a3a8b0" strokeWidth="2" />
    </g>)}
  </g>;
}

function EpisodeRear() {
  return <g fontSize="9" textAnchor="middle">
    <text x="149" y="27">GLOBAL</text>
    {[45, 73, 112, 140].map(y => <RcaPair key={y} x={149} y={y} rightFirst />)}
    <text x="88" y="49">IN A</text><text x="88" y="116">IN B</text>
    <text x="88" y="77">LOOP OUT</text><text x="88" y="144">LOOP OUT</text>
    {Array.from({ length: 4 }, (_, i) => <g key={i} transform={'translate(' + (261 + 135 * i) + ' 0)'}>
      <rect x="-60" y="28" width="120" height="139" rx="7" fill="none" stroke="#9fa6ae" />
      <text y="21">CH {2 * i + 1}/{2 * i + 2}</text>
      <circle cx="-13" cy="45" r="9" fill="#0c0d10" stroke="#aeb4bb" />
      <path d="M-13 39v6" stroke="#cbd0d6" strokeWidth="2" />
      <text x="14" y="48">LEVEL</text>
      <rect x="-37" y="59" width="11" height="11" fill="#090b0c" stroke="#b1b6bb" />
      <text x="5" y="68">BRIDGED</text>
      <RcaPair x={0} y={94} />
      <text y="121">SPEAKER OUTPUT</text>
      <g transform="translate(0 89)"><Terminals x={-20} count={4} /></g>
    </g>)}
    <text x="790" y="30">POWER</text>
    <rect x="777" y="39" width="26" height="36" rx="3" fill="#0a0d0f" stroke="#81868d" strokeWidth="2" />
    <text x="790" y="53">I</text><text x="790" y="69">O</text>
    <AcInlet x={882} y={65} />
    <text x="865" y="122">12V TRIGGER</text>
    {[852, 878].map(x => <circle key={x} cx={x} cy="140" r="8" stroke="#b8bbc2" fill="#0b0e11" />)}
    <text x="852" y="160">IN</text><text x="878" y="160">OUT</text>
  </g>;
}

function AcInlet({ x, y }: { x: number; y: number }) {
  return <g transform={'translate(' + x + ' ' + y + ')'} data-jack="iec">
    <rect x="-34" y="-32" width="68" height="65" rx="5" stroke="#a5abb3" strokeWidth="2" fill="#0a0c10" />
    <path d="M-28 3v-19l11-11h34l11 11V3ZM-28 9h56v17h-56Z" stroke="#555b63" strokeWidth="2" fill="none" />
    <path d="M-16-13v11M0-21v11M16-13v11" stroke="#c1c4c8" strokeWidth="5" />
  </g>;
}

function Hdmi({ x, y, direction }: { x: number; y: number; direction: 'in' | 'out' }) {
  return <g data-jack={'hdmi-' + direction} transform={'translate(' + x + ' ' + y + ')'}>
    <path d="M-16-6h32v8l-5 5h-22l-5-5Z" fill="#090a0c" stroke="#a5abb2" strokeWidth="2" />
    <path d="M-11 0h22" stroke="#a79e8a" strokeWidth="3" />
  </g>;
}

function FirstApple4K({ rear }: { rear: boolean }) {
  return <g transform="translate(124 18)">
    <path d="M6 58h190l-13 12H19Z" fill="#15171a" />
    <rect x="1" y="1" width="200" height="64" rx="6" fill="#1d2024" stroke="#52555b" strokeWidth="2" />
    {rear ? <>
      <rect x="36" y="39" width="36" height="18" rx="9" fill="#393a40" />
      {[45, 63].map(x => <circle key={x} cx={x} cy="48" r="4" fill="#101115" stroke="#aaaaa8" strokeWidth="2" />)}
      <Hdmi x={101} y={48} direction="out" /><Port x={147} y={42} flip />
    </> : <circle cx="177" cy="32" r="2.5" fill="#f0f2f7" />}
  </g>;
}

// The older Connect:Amp is silver with a blue rear panel and spring speaker terminals.
// Its speaker sockets and subwoofer output are different from those of the black Amp.
function ConnectAmp({ rear }: { rear: boolean }) {
  return <g transform="translate(38 0)">
    <path d="M12 171h60M302 171h60" stroke="#565c62" strokeWidth="14" />
    <path d="M2 3h370v166h-74q-7 0-7-6v-5q0-7-8-7H91q-8 0-8 7v5q0 6-7 6H2Z"
      fill="#e7e8e9" stroke="#a0a5ad" strokeWidth="3" />
    <rect x="2" y="3" width="370" height="119" fill="#caccd1" stroke="#8d929a" strokeWidth="2" />
    {rear ? <>
      <rect x="50" y="18" width="272" height="99" rx="5" fill="#0986b8" />
      <Port x={79} y={47} flip /><Port x={112} y={47} flip />
      <RcaPair x={173} y={47} />
      <circle data-jack="rca" cx="218" cy="47" r="9" fill="#0c0f13" stroke="#c3a6cd" strokeWidth="4" />
      <text x="279" y="37" textAnchor="middle" fontWeight="bold" letterSpacing="1.5" fontSize="12">SONOS</text>
      <rect x="266" y="57" width="26" height="12" fill="#bd4d48" stroke="#234351" />
      <rect x="257" y="85" width="44" height="21" rx="10" fill="#1c252d" />
      {[269, 289].map(x => <circle key={x} cx={x} cy="95" r="5" fill="black" stroke="#d4d5d6" />)}
      {[79, 120, 173, 214].map((x, i) => <circle key={x} cx={x} cy="91" r="10" fill="#121517"
        data-jack="speaker" stroke={i % 2 ? '#de343b' : '#282c2f'} strokeWidth="6" />)}
    </> : <>
      <rect x="172" y="21" width="30" height="82" rx="8" fill="#f4f4f4" stroke="#858990" strokeWidth="2" />
      <path d="M181 29l10 6-10 6Z" fill="#646769" />
      <path d="M194 29v12M181 66h12M187 60v12M181 88h12" stroke="#646769" strokeWidth="2" />
      <circle cx="187" cy="50" r="3.5" fill="#c7e5fa" stroke="#a0a5ae" />
      <text x="187" y="142" fontSize="14" letterSpacing="1.5" textAnchor="middle" fill="#888d94" fontWeight="bold">SONOS</text>
    </>}
  </g>;
}

function RussoundFront() {
  return <>
    <g data-mark="russound" transform="translate(75 30)">
      <path d="M0-11h18V6H0Z" fill="#eceff2" />
      <path d="M5 5V-8h4c8 0 5 8 1 8l5 5" stroke="#2e3136" strokeWidth="3" fill="none" />
      <text x="22" y="5" fontWeight="bold" fontSize="18">Russound</text>
    </g>
    <path d="M48 91h904" stroke="#090c0f" strokeWidth="12" />
    <rect x="101" y="84" width="62" height="14" rx="4" stroke="#696d72" fill="#30353b" />
    <circle cx="132" cy="76" r="3.5" fill="#579aff" />
    <text x="132" y="113" textAnchor="middle" fontSize="8">POWER</text>
    {[1, 2, 3, 4].map(zone => <g key={zone} transform={'translate(' + (347 + 61 * zone) + ' 91)'}>
      <text y="-13" textAnchor="middle" fontSize="9">ZONE {zone}</text>
      <circle r="4" fill="#579aff" />
    </g>)}
    <text x="500" y="168" fontSize="10" textAnchor="middle">D850 Digital Power Amplifier</text>
  </>;
}

function RussoundRear() {
  return <g textAnchor="middle" fontSize="9">
    <g transform="translate(114 0)">
      <text y="17">BUS TRIGGER</text>
      {[-14, 14].map(x => <circle key={x} cx={x} cy="29" r="7" fill="#07090b" stroke="#aeb3b9" />)}
      <RcaPair x={0} y={58} rightFirst /><RcaPair x={0} y={88} rightFirst />
      <text x="-39" y="61">IN</text><text x="-39" y="91">OUT</text>
    </g>
    {[1, 2, 3, 4].map(zone => <g key={zone} transform={'translate(' + (28 + 164 * zone) + ' 0)'}>
      <rect x="-42" y="11" width="84" height="160" fill="#181c22" stroke="#80858e" rx="3" />
      <text y="23">TRIGGER</text>
      {[-14, 14].map(x => <circle key={x} cx={x} cy="34" r="7" fill="#07090b" stroke="#aeb3b9" />)}
      <rect x="-37" y="53" height="11" width="7" fill="#07090b" stroke="#86909b" />
      <RcaPair x={0} y={60} rightFirst />
      {[-29, 29].map(x => <circle key={x} cx={x} cy="99" r="8" fill="#06080a" stroke="#9599a0" />)}
      <text y="101">GAIN</text>
      <g transform="translate(0 83)"><Terminals x={-20} count={4} /></g>
      <text y="163">ZONE {zone}</text>
    </g>)}
    <text x="779" y="151" fontSize="14" fontWeight="bold">Russound</text>
    <text x="779" y="164">D850</text>
    <rect x="862" y="38" width="38" height="16" stroke="#83878d" fill="#161a1d" />
    <text x="881" y="49">115V</text>
    <AcInlet x={881} y={113} />
  </g>;
}

type MatrixSize = { count: 4 | 8 };

function MatrixFront({ count }: MatrixSize) {
  const start = count === 4 ? 480 : 347;
  return <>
    <text data-mark="binary" x="62" y="34" fontSize="17" letterSpacing="1.5" fontWeight="bold">BINARY</text>
    <path d="M63 52h100" stroke="#7a838f" strokeWidth="2" />
    <rect x={start} y="25" width={count * 34 + 26} height="42" fill="#0c1015" stroke="#505660" />
    {Array.from({ length: count }, (_, i) => <g key={i} transform={'translate(' + (start + i * 34 + 17) + ' 46)'}>
      <rect x="-14" y="-17" width="28" height="34" rx="3" fill="#171d25" />
      <text y="8" fontFamily="monospace" fontSize="24" textAnchor="middle" fill="#90c5eb">{i + 1}</text>
    </g>)}
    <circle cx="632" cy="46" r="7" fill="#352837" stroke="#483745" />
    <circle cx="685" cy="46" r="4" fill="#75c586" />
    <text x="685" textAnchor="middle" y="67" fontSize="8">STATUS</text>
    <circle cx="893" cy="46" r="14" fill="#0d1116" stroke="#717881" strokeWidth="2" />
    <path d="M889 40a8 8 0 1 0 8 0M893 36v10" stroke="#b7bfc8" strokeWidth="2" fill="none" />
  </>;
}

// The 4×4 has a jack-shaped serial connection and analog pairs stacked vertically.
// The 8×8 has separate terminal blocks and a long row of analog pairs above HDMI.
function MatrixRear({ count }: MatrixSize) {
  const small = count === 4;
  const lan = small ? 361 : 151;
  return <g textAnchor="middle" fontSize="8">
    <g transform="translate(93 46) scale(.82)"><AcInlet x={0} y={0} /></g>
    <Port x={lan} y={25} />
    <text x={lan} y="49">LAN</text>
    {small ? <>
      <rect data-jack="rs232" x="397" y="12" width="30" height="26" fill="#0c1013" stroke="#93999e" strokeWidth="2" />
      <path d="M403 17h18" stroke="#bc9d65" strokeWidth="5" strokeDasharray="1.3 1" />
      <text x="412" y="49">RS-232</text>
      <rect x="734" y="10" width="121" height="70" fill="#15181c" stroke="#7b858d" />
      <text x="794" y="21">AUDIO OUT</text>
      <circle cx="909" cy="55" r="10" fill="#0b0d10" stroke="#95999e" strokeWidth="2" />
      <text x="909" y="35">IR IN</text>
    </> : <>
      <g transform="translate(0 -26)"><Terminals x={180} count={3} /></g>
      <text x="195" y="49">RS-232</text>
      <g transform="translate(0 -26)"><Terminals x={752} count={4} /><Terminals x={888} count={4} /></g>
    </>}
    {Array.from({ length: count }, (_, i) => <g key={i}>
      <Hdmi direction="in" x={144 + i * 49} y={68} />
      <Hdmi direction="out" x={(small ? 529 : 565) + i * 49} y={68} />
      <g transform={small ? 'translate(' + (752 + 28 * i) + ' 50) rotate(90)'
        : 'translate(' + (i === 7 ? 850 : 260 + 76 * i) + ' 30)'}>
        <RcaPair x={0} y={0} />
      </g>
    </g>)}
  </g>;
}
