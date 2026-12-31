import { rackArtwork } from '@shared/rack-art';
import type { ArtDevice } from './EquipmentArt';
import { Panel, Port } from './RackPanelArt';

const ink = '#090d11';
const gray = '#383e46';
const steel = '#aab1bd';
const blue = '#467bf1';
const amber = '#fa933d';

// NEMA 5-15R seen head-on, with the ground at the bottom before rotation.
function Outlet({ x, y, n, angle = 0, fill = gray, size = 56 }: {
  x: number; y: number; n: number; angle?: number; fill?: string; size?: number;
}) {
  return <g data-outlet={n} transform={`translate(${x} ${y}) rotate(${angle}) scale(${size / 56})`}>
    <rect x="-27.5" y="-27.5" width="55" height="55" rx="2" fill={fill} stroke={ink} />
    <path d="M-17 -21h7v19h-7zM10 -20h6v17h-6zM-6 19v-6a6 6 0 0 1 12 0v6Z" fill={ink} />
  </g>;
}

function Mark({ x, y, scale = 1 }: { x: number; y: number; scale?: number }) {
  return <path data-mark="unifi" transform={`translate(${x} ${y}) scale(${scale})`} fill="#939ba5"
    d="M-15 -15h8V0a7 7 0 0 0 14 0v-4h5v-4h3v8a15 15 0 0 1-30 0ZM8 -11h4v4H8zm5 -4h2v3h-2zM6 -15h2v2H6z" />;
}

function PowerGlyph({ x, y }: { x: number; y: number }) {
  return <g transform={`translate(${x} ${y})`}><circle r="16" fill="#e3e7ee" stroke={blue} strokeWidth="3" />
    <path d="M0 -7v7M-4 -4a5.5 5.5 0 1 0 8 0" fill="none" stroke={gray} strokeWidth="2" /></g>;
}

function Cord({ x, y }: { x: number; y: number }) {
  return <g data-jack="ac" transform={`translate(${x} ${y})`}><circle r="18" fill={gray} stroke={ink} strokeWidth="2" />
    <path d="M-10 -5h20v26h-20z" fill={ink} /><circle cy="20" r="10" fill={gray} stroke={ink} strokeWidth="2" /></g>;
}

// The three numbered bypass jacks ship with covers. The management port is open.
function Bypass({ x, y, n }: { x: number; y: number; n: number }) {
  return <g data-jack="ethernet" transform={`translate(${x} ${y})`}>
    <rect x="-17" y="-13" width="34" height="26" fill={gray} stroke={ink} />
    <Mark x={0} y={0} scale={.48} /><text y={n === 22 ? -17 : 21}>{n}</text>
  </g>;
}

function Distribution({ rear }: { rear: boolean }) {
  return <Panel tall silver><g fill={gray} fontSize="6" textAnchor="middle">
    {rear ? <g data-rear="usp-pdu-pro">
      <Cord x={80} y={130} /><Bypass x={163} y={148} n={24} />
      <Mark x={101} y={45} scale={.45} /><text x="148" y="47">USP-PDU-Pro</text>
      {[500, 928].map(x => <circle key={x} cx={x} cy="166" r="6" fill="none" stroke={gray} />)}
    </g> : <g data-front="usp-pdu-pro">
      {[70, 98].map(x => [28, 62].map(y => <g data-jack="usb-c" key={x+y}>
        <rect x={x-4} y={y-10} width="8" height="20" rx="4" /><path d={`M${x} ${y-6}v12`} stroke={steel} strokeWidth="2" />
      </g>))}
      <rect x="55" y="110" width="48" height="48" rx="4" fill="#070f22" />
      <path d="M56 134h46M79 111v46" stroke={blue} /><circle cx="79" cy="134" r="10" fill="#eff8ff" stroke={blue} strokeWidth="3" />
      <text x="79" y="169">Distribution Pro</text>
      {Array.from({ length: 16 }, (_, i) => {
        const x = i < 12 ? 179 + i * 56 : 207 + (i-12) * 188;
        const y = i < 12 ? 45 : 134;
        return <g key={i}><Outlet x={x} y={y} angle={i < 12 ? -90 : 0} n={i+5} /><text x={x} y={y+35}>{i+5}</text></g>;
      })}
      <circle cx="893" cy="45" r="5" /><circle cx="927" cy="169" r="2" />
      <Port x={845} y={147} flip /><text x="845" y="169">21</text>
      <Bypass x={893} y={122} n={22} /><Bypass x={893} y={148} n={23} />
    </g>}
  </g></Panel>;
}

function RackUps({ rear }: { rear: boolean }) {
  return <Panel tall silver>{rear ? <g data-rear="ups-2u-us" fill={gray} fontSize="7" textAnchor="middle">
    <circle cx="101" cy="46" r="18" stroke={ink} strokeWidth="3" /><Cord x={101} y={131} />
    {[47, 133].map((y, row) => <g key={y}>
      <text x="410" y={y-34}>{row ? 'SURGE' : 'BACKUP'}</text>
      {[216, 282, 348, 472].map((x, i) => <g key={x}>
        <Outlet x={x} y={y} n={row * 4 + i + 1} angle={row ? 0 : 180} /><text x={x} y={y+36}>{row * 4 + i + 1}</text>
      </g>)}
    </g>)}
    {[48, 64].map(r => <circle key={r} cx="649" cy="89" r={r} stroke={ink} strokeWidth="12" fill="none" />)}
    <path d="M649 17v72l62 36M649 89l-62 36" fill="none" stroke="#d0d5db" strokeWidth="7" />
    <text x="838" y="66">SURGE PROTECTION</text><Port x={813} y={90} flip /><Port x={863} y={90} flip />
    <text x="813" y="112">IN</text><text x="863" y="112">OUT</text>
    <Port x={863} y={141} flip /><text x="863" y="165">MGMT</text>
  </g> : <g data-front="ups-2u-us">
    {[16, 164].map(y => [0, 1, 2, 3, 4].map(i => <g key={y+i} transform={`translate(${88+i*166} ${y})`}>
      <rect y="-6" width="158" height="12" rx="6" fill={gray} /><path d="M55 -6v12M103 -6v12" stroke={steel} strokeWidth="3" />
    </g>))}
    <PowerGlyph x={87} y={90} /><text x="113" y="94" fill={gray} fontSize="10">UPS</text><Mark x={500} y={90} />
  </g>}</Panel>;
}

function Tower({ rear }: { rear: boolean }) {
  return <svg aria-hidden="true" className="pointer-events-none block" width="100%" height="100%" viewBox="0 0 200 568" fill={gray}>
    <rect x="2" y="2" width="196" height="564" rx="28" fill="#f3f5f7" stroke={steel} strokeWidth="4" />
    {rear ? <g data-rear="ups-tower-us" textAnchor="middle" fontSize="9">
      <Port x={100} y={34} flip /><circle cx="131" cy="42" r="2" />
      {[55, 145].map((x, col) => <g key={x}>
        {[79, 135, 191, 247, 357].map((y, i) => <Outlet key={y} x={x} y={y} size={56} n={col * 5 + i + 1}
          fill="#f3f5f7" angle={col ? -90 : 90} />)}
        <text x={x} y="404">{col ? 'SURGE' : 'BACKUP'}</text>
      </g>)}
      <Port x={75} y={442} flip /><Port x={125} y={442} flip />
      <Cord x={70} y={504} /><circle cx="139" cy="504" r="18" stroke={ink} strokeWidth="3" />
    </g> : <g data-front="ups-tower-us">
      <path d="M18 202h164M10 50v140m0 16v152m0 17v140M190 50v140m0 16v152m0 17v140" stroke={steel} strokeWidth="4" />
      <PowerGlyph x={100} y={96} /><path d="M82 156h40" stroke={blue} strokeWidth="4" strokeDasharray="4 5" />
      <Mark x={100} y={384} /><text x="100" y="530" fontSize="10" textAnchor="middle">UPS</text>
    </g>}
  </svg>;
}

// CyberPower OR500LCDRM1U manual, page 1. The pair of RJ45 jacks is a pass-through.
function CyberPower({ rear }: { rear: boolean }) {
  return <Panel>{rear ? <g data-rear="or500lcdrm1u" textAnchor="middle" fontSize="7">
    {[89, 146, 203, 260, 380, 460].map((x,i) => <Outlet key={x} x={x} y={45} n={i+1} />)}
    <text x="174" y="13">BATTERY + SURGE</text><text x="420" y="13">SURGE ONLY</text>
    <rect x="519" y="18" width="110" height="52" rx="2" fill={gray} stroke={ink} />
    <circle cx="534" cy="68" r="4" /><circle cx="614" cy="19" r="4" />
    <text x="574" y="47">SNMP</text>
    <Port x={660} y={61} flip /><Port x={703} y={61} flip /><text x="681" y="36">IN    OUT</text>
    <path data-jack="usb" d="M738 72V54l4-4h15l4 4v18Z" fill={ink} stroke={steel} strokeWidth="3" />
    <text x="750" y="39">USB</text>
    <path data-jack="dry-contact" d="M787 53h44l-5 19h-34Z" fill={ink} stroke={steel} strokeWidth="4" />
    <path d="M796 60h28m-25 6h23" stroke={steel} strokeDasharray="3 3" strokeWidth="3" />
    <text x="810" y="39">DRY CONTACT</text>
    <circle cx="868" cy="42" r="15" fill={ink} stroke={steel} strokeWidth="2" /><Cord x={914} y={36} />
    <circle cx="914" cy="73" r="4" fill="#9d4240" />
  </g> : <g data-front="or500lcdrm1u">
    {[56, 109, 162, 452, 523, 594, 665, 736, 807].map(x =>
      <path key={x} d={`M${x} 9v75`} transform={`translate(${x < 200 ? 20 : 29} 0)`} stroke={ink} strokeWidth={x < 200 ? 40 : 58} strokeDasharray="6 4" />)}
    <rect x="215" y="11" width="122" height="68" rx="4" fill={ink} stroke={steel} strokeWidth="3" />
    <text x="232" y="42" fontSize="8">INPUT</text><text x="274" y="53" fontStyle="italic" fontSize="28">120</text>
    <text x="268" y="70" fontSize="8">OR500LCDRM1U</text>
    <rect x="361" y="10" width="59" height="37" fill={gray} stroke={ink} /><PowerGlyph x={399} y={28} />
    <circle cx="399" cy="66" r="12" stroke={ink} strokeWidth="4" />
    <text x="874" y="50" fontSize="12" fontWeight="bold">CyberPower</text>
  </g>}</Panel>;
}

function Inlet({ x }: { x: number }) {
  return <g transform={`translate(${x} 0)`}>
    <rect x="-29" y="5" width="58" height="78" fill={ink} rx="3" />
    <rect x="-21" y="10" width="42" height="19" fill="#e76924" rx="2" />
    <path data-jack="ac" d="M-24 77V54l9-10h30l9 10v23Z" fill="none" stroke={steel} strokeWidth="2" />
    <path d="M-12 61v12M0 50v11M12 61v12" stroke={steel} strokeWidth="4" />
  </g>;
}

// The WB-250 uses its two short ends. The WB-200 and WB-300 have outlets on both faces.
function Compact({ code, rear }: { code: string; rear: boolean }) {
  const wifi = code === 'wb-250-ipw-2';
  const ip = code === 'wb-300-ip-3';
  return <svg aria-hidden="true" className="pointer-events-none block" width="100%" height="100%"
    viewBox={wifi ? '0 0 200 90' : '0 0 340 90'} fill="#e2e6ed" fontFamily="Arial, sans-serif" fontSize="7" textAnchor="middle">
    <g data-front={rear ? undefined : code} data-rear={rear ? code : undefined}>
      <rect x={wifi ? 2 : 30} y="1" width={wifi ? 196 : 280} height="87" rx={wifi ? 6 : 2} fill="#20242a" stroke={gray} strokeWidth="2" />
      {!wifi && <path d="M1 87h338" stroke={gray} strokeWidth="5" />}
      {wifi ? rear ? <>
        <Port x={77} y={57} flip /><text x="77" y="36">NETWORK</text>
        <circle cx="40" cy="68" r="3" fill={ink} /><text x="40" y="59">RESET</text>
        <rect x="104" y="7" width="83" height="76" rx="5" fill={ink} stroke={gray} strokeWidth="3" />
        <path data-jack="ac" d="M153 15h-29l-11 11v38l11 11h29Z" fill="none" stroke={steel} strokeWidth="2" />
        <path d="M129 45h-11M147 28h-11M147 62h-11" stroke={steel} strokeWidth="4" />
        <rect x="160" y="14" width="20" height="62" rx="2" fill={gray} />
      </> : <>
        <Outlet x={54} y={45} n={1} angle={180} fill={amber} size={74} />
        <Outlet x={146} y={45} n={2} angle={180} fill={amber} size={74} />
      </> : ip ? rear ? <>
        <Outlet x={72} y={41} n={1} fill={amber} angle={180} size={63} /><text x="72" y="81">CONTROLLED 1</text>
        <Port x={147} y={49} flip /><text x="147" y="27">NETWORK</text>
        <circle cx="183" cy="58" r="3" fill={ink} /><circle cx="216" cy="27" r="10" stroke={steel} strokeWidth="4" fill={ink} />
        <rect x="223" y="46" width="26" height="16" fill="#558958" /><text x="236" y="74">TRIGGER</text>
        <g data-jack="ups-link"><rect x="261" y="32" width="31" height="30" fill={ink} stroke={steel} strokeWidth="2" />
          <path d="M266 56h21" stroke={amber} strokeDasharray="2 1" strokeWidth="4" /></g><text x="277" y="74">UPS LINK</text>
      </> : <>
        <Inlet x={170} />
        {[83, 257].map((x,i) => <g key={x}>
          <Outlet x={x} y={40} n={i+2} angle={180} fill={amber} size={64} />
          <text x={x} y="81">CONTROLLED {i+2}</text><circle cx={x-30} cy="79" r="3" fill="#7bda55" />
        </g>)}
      </> : rear ? <>
        <Inlet x={89} /><circle cx="149" cy="33" r="4" fill="#74d168" /><circle cx="149" cy="60" r="4" fill="#74d168" />
        {[200, 266].map((x,i) => <Outlet key={x} x={x} y={43} angle={180} fill={amber} size={65} n={i+1} />)}
      </> : <>
        {[72, 138].map((x,i) => <Outlet key={x} x={x} y={43} angle={180} fill={amber} size={65} n={i+3} />)}
        {[221, 264].map(x => <circle key={x} data-jack="coax" cx={x} cy="25" r="10" fill={ink} stroke="#d2ab67" strokeWidth="7" />)}
        <Port x={227} y={62} flip /><Port x={258} y={62} flip />
        <text x="199" y="65">IN</text><text x="290" y="65">OUT</text>
      </>}
    </g>
  </svg>;
}

export function powerArt(device: ArtDevice, face: 'front' | 'rear') {
  const code = rackArtwork(device).artKey;
  const rear = face === 'rear';
  switch (code) {
    case 'ups-2u-us': return <RackUps rear={rear} />;
    case 'ups-tower-us': return <Tower rear={rear} />;
    case 'usp-pdu-pro': return <Distribution rear={rear} />;
    case 'or500lcdrm1u': return <CyberPower rear={rear} />;
    case 'wb-250-ipw-2':
    case 'wb-300-ip-3':
    case 'wb-200-ce-4': return <Compact code={code} rear={rear} />;
  }
}
