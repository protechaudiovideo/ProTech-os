import type { ArtDevice } from './EquipmentArt';
import { Panel, Port } from './RackPanelArt';

export function matrixArt(device: ArtDevice, face: 'front' | 'rear') {
  const rear = face === 'rear';
  const key = device.model?.toLowerCase();
  const brand = device.manufacturer?.toLowerCase();
  if (brand && brand !== (key === 'mc-tx1-rack' ? 'just add power' : 'orei')) return;
  const tag = rear ? { 'data-rear': key } : { 'data-front': key };
  if (key === 'mc-tx1-rack') return <Panel><g {...tag}><MaxColor rear={rear} /></g></Panel>;
  if (key === 'uhd48-ex230-k') return <Panel><g {...tag}><CatMatrix rear={rear} /></g></Panel>;
  if (key === 'uhd44-exb400r-k') return <Panel><g {...tag}><HdbaseMatrix rear={rear} /></g></Panel>;
}

const four = [0, 1, 2, 3];

function Hdmi({ x, y, vertical = false }: { x: number; y: number; vertical?: boolean }) {
  return <g data-jack="hdmi" transform={`translate(${x} ${y}) rotate(${vertical ? 90 : 0})`}>
    <path d="M-15-6H15V2L10 6H-10L-15 2Z" stroke="#a6a6a7" strokeWidth="1.6" fill="#07090b" />
    <path d="M-10-2H10" stroke="#a99062" strokeWidth="2" />
  </g>;
}

function Terminal({ x, y, pins = 3, green = true }: { x: number; y: number; pins?: number; green?: boolean }) {
  return <g data-jack="terminal" transform={`translate(${x} ${y})`}>
    <rect width={pins * 8} height="14" fill={green ? '#468b52' : '#6b6d70'} />
    <path d={`M2 8h${pins * 8 - 2}`} strokeWidth="8" stroke="#0b1311" strokeDasharray="5 3" />
  </g>;
}

function Pin({ x, y }: { x: number; y: number }) {
  return <circle data-jack="ir" cx={x} cy={y} r="6" fill="#0b0d11" stroke="#b9bdc5" strokeWidth="2.5" />;
}

// https://www.justaddpower.com/wp-content/uploads/2025/08/MC-TX1_Rack_Spec.pdf#page=3
// Front indicator groups reverse order relative to the three rear encoders.
function MaxColor({ rear }: { rear: boolean }) {
  return <g fontSize="7" fontWeight="bold">
    <rect x="55" y="2" width="890" height="86" rx="2" fill="#101318" />
    <g transform={rear ? 'translate(891 17)' : 'translate(70 24)'} fontSize="11">
      <text fontWeight="400">Just Add</text><text y="10">◉Power</text>
    </g>
    {rear ? <>
      <text x="60" y="14">MC-TX1-RACK</text>
      <path d="M347 6V84M633 6V84" stroke="#c6cbd2" strokeWidth="2" />
      {['A', 'B', 'C'].map((letter, i) => <g key={letter} transform={`translate(${65 + i * 286} 0)`} textAnchor="middle">
        <text x="141" y="21" fontSize="12">Encoder {letter}</text>
        <circle cx="21" cy="57" r="4" fill="#537f50" /><circle cx="39" cy="57" r="4" fill="#7b9f67" />
        <text x="21" y="74" fontSize="5">DATA</text><text x="39" y="74">⏻</text>
        <Port x={66} y={57} indicator="#979a9f" /><text x="66" y="84" fontSize="5">1 Gb NETWORK</text>
        <circle cx="115" cy="44" r="4" fill="#141516" stroke="#9c9e99" strokeWidth="2" />
        <Hdmi x={118} y={64} /><text x="118" y="84" fontSize="5">HDMI IN</text>
        {['STEREO', 'IR OUT', 'RS232'].map((label, j) => <g key={label} transform={`translate(${173 + j * 25} 0)`} fontSize="5">
          <text x="12" y="53">{['L  R  G', 'V  IR  G', 'TX RX G'][j]}</text>
          <Terminal x={0} y={58} /><text x="12" y="83">{label}</text>
        </g>)}
      </g>)}
    </> : <>
      <circle cx="302" cy="14" r="5" fill="#06080b" /><circle cx="708" cy="14" r="5" fill="#06080b" />
      {['C', 'B', 'A'].map((letter, i) => <g key={letter} transform={`translate(${429 + i * 52} 0)`}>
        <text y="47">Encoder {letter}</text><text y="58" fontSize="5">DATA</text><text x="3" y="72">⏻</text>
        {[56, 68].map(y => <circle key={y} cx="26" cy={y} r="3.5" fill="#5a875c" stroke="#090a0d" />)}
      </g>)}
      <g textAnchor="end">
        <path d="M813 16H925M813 42H892" stroke="#2375aa" strokeWidth="3" />
        <text x="925" y="36" fontSize="19" textLength="112" lengthAdjust="spacingAndGlyphs" fill="#247ab3">MaxColor</text>
        <text x="925" y="44" fontSize="6" fill="#247ab3">S E R I E S</text>
        <text x="925" y="66" fontSize="16">MC-TX1-RACK</text><text x="925" y="78" fontSize="8">4K60 Standard Rackmount Encoder</text>
      </g>
    </>}
  </g>;
}

// OREI UHD48-EX230-K user manual p.7. Four loop outputs surround the central HDMI inputs.
// https://cdn.shopify.com/s/files/1/1988/4253/files/UHD48-EX230-K_User_Manual_1.pdf?v=1794979973#page=7
function CatMatrix({ rear }: { rear: boolean }) {
  return <g transform="translate(168 8)" fontSize="6" textAnchor="middle">
    <rect width="664" height="74" rx="2" fill="#242326" stroke="#0a0c0e" strokeWidth="2" />
    {rear ? <>
      <Port x={50} y={40} /><text x="50" y="65">TCP/IP</text>
      <Terminal x={78} y={41} green={false} /><text x="90" y="31">RS-232</text>
      {[108, 236, 423, 551].map((x, i) => <g key={x} transform={`translate(${x} 0)`}>
        <rect x="0" y="14" width="77" height="52" rx="4" fill="none" stroke="#a2a7af" />
        <text x="39" y="22">OUTPUT {i+1}</text>
        <Hdmi x={13} y={38} vertical /><text x="13" y="62">HDMI</text>
        <g data-link="cat"><Port x={50} y={46} indicator="#c9974a" /></g><text x="50" y="30">RJ45</text>
      </g>)}
      {[198, 222, 514, 538].map((x, i) => <g key={x}><Pin x={x} y={47} /><text x={x} y="63">IR {i+1}</text></g>)}
      <text x="368" y="17">IN</text>
      {four.map(i => <g key={i}><Hdmi x={325 + i*28} y={36} vertical /><text x={325 + i*28} y="63">{i+1}</text></g>)}
      <circle cx="644" cy="40" r="8" fill="#08090a" stroke="#b6bab8" strokeWidth="4" /><text x="644" y="61">DC 12V</text>
    </> : <>
      <rect x="24" y="24" width="20" height="28" fill="#08090b" stroke="#42474e" strokeWidth="2" />
      <text x="34" y="35">I</text><text x="34" y="47">O</text>
      <circle cx="96" cy="45" r="3" fill="#608c67" /><circle cx="154" cy="45" r="9" fill="#131417" />
      {four.map(i => <g key={i} transform={`translate(${201 + i*104} 0)`}>
        {four.map(n => <g key={n}><text x={16*n} y="43">{n+1}</text><circle cx={16*n} cy="51" r="2.4" fill="#8d959b" /></g>)}
        <text x="25" y="62">OUT {i+1}</text>
        <rect x="63" y="36" width="16" height="16" rx="2" fill="#e2ded9" />
      </g>)}
      <text x="619" y="22" fontSize="14" fontWeight="bold">HDMI</text>
    </>}
  </g>;
}

// https://cdn.shopify.com/s/files/1/1988/4253/files/UHD44-EXB400R-K.pdf?v=1695898025#page=8
// The larger matrix splits its HDBaseT groups on either side of the four inputs.
function HdbaseMatrix({ rear }: { rear: boolean }) {
  return <g fontSize="7" textAnchor="middle">
    <rect x="45" y="2" width="910" height="86" fill="#252427" />
    {rear ? <>
      {['IN', 'OUT'].map((name, group) => <g key={name} transform={`translate(${173+group*129} 0)`}>
        <text x="48" y="12">IR {name}</text>
        {[0, 1, 2, 3, 4].map(i => <g key={i}>
          <Pin x={24*i} y={22} /><text x={24*i} y="39">{i === 4 ? 'ALL' : i + 1}</text>
        </g>)}
      </g>)}
      {four.map(i => <g key={i}>
        <g transform={`translate(${446 + i*84} 0)`}>
          <circle cy="22" r="9" stroke="#ce9a52" strokeWidth="4" fill="#17171b" />
          <Terminal x={21} y={17} pins={5} /><text x="37" y="12">AUDIO {i + 1}</text>
        </g>
        <g transform={`translate(${[116, 200, 448, 532][i]} 0)`}>
          <Hdmi x={0} y={58} vertical />
          <g data-link="hdbaset"><Port x={40} y={61} /></g>
          <text x="22" y="84">OUTPUT {i+1}</text>
        </g>
        <Hdmi x={282 + i*41} y={58} vertical /><text x={282 + i*41} y="83">IN {i+1}</text>
      </g>)}
      <Port x={686} y={61} /><text x="686" y="84">TCP/IP</text>
      <path d="M714 54H764L760 73H718Z" fill="#080b0f" stroke="#c0c3c7" strokeWidth="3" />
      <path d="M722 60H759M725 67H754" stroke="#adb0b4" strokeWidth="3" strokeDasharray="3 5" />
      <text x="740" y="83">RS-232</text>
      <circle cx="800" cy="31" r="5" stroke="#aeada8" strokeWidth="3" fill="#121417" />
      <rect x="814" y="23" width="103" height="51" rx="2" fill="#08090b" stroke="#404246" strokeWidth="3" />
      <path d="M822 31H876V54L868 64H830L822 54Z" stroke="#a1a4a9" fill="none" strokeWidth="2" />
      <path d="M837 37v12M849 44v12M861 37v12" stroke="#bec0c4" strokeWidth="4" />
      <rect x="885" y="30" width="24" height="36" fill="#25272a" />
      <text x="897" y="43">I</text><text x="897" y="60">O</text>
    </> : <>
      <ellipse cx="73" cy="29" rx="7" ry="12" transform="rotate(15 73 29)" fill="#277eb9" />
      <path d="M66 19Q55 28 64 39Q59 28 66 19M82 18Q87 30 77 41Q91 32 82 18" fill="#55a5cf" />
      <text x="118" y="40" fontWeight="bold" fontStyle="italic" fontSize="21" textLength="67" lengthAdjust="spacingAndGlyphs">REI</text>
      <text x="105" y="75" fontSize="9">UHD44-EXB400R-K</text>
      <rect x="166" y="10" width="206" height="69" rx="6" fill="#151618" stroke="#3e4144" />
      <rect x="185" y="29" width="141" height="33" rx="3" fill="#090e14" />
      <circle cx="359" cy="37" r="3" fill="#669069" /><circle cx="359" cy="54" r="7" fill="#303237" />
      <text x="341" y="39">PWR</text><text x="341" y="56">IR</text>
      {['OUTPUT', 'INPUT'].map((label, row) => <g key={label} transform={`translate(0 ${row*36})`}>
        <text x="442" y="30">{label}</text>
        {four.map(i => <g key={i} transform={`translate(${463+i*38} 0)`}>
          <rect y="18" width="19" height="18" rx="2" fill="#f5f3e2" /><text x="10" y={row ? 47 : 14}>{i+1}</text>
        </g>)}
        {(row ? ['ENTER', 'DOWN', 'LOCK'] : ['MENU', 'UP', 'POWER']).map((name,i) => <g key={name} transform={`translate(${791+i*40} 0)`}>
          <rect y="18" width="19" height="18" rx="2" fill="#f5f3e2" /><text x="10" y={row ? 47 : 14}>{name}</text>
        </g>)}
      </g>)}
    </>}
  </g>;
}
