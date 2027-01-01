import type { ReactNode } from 'react';
import { isCore3, sonosProduct } from '@shared/rack-placement';
import type { ArtDevice } from './EquipmentArt';
import { Panel, Port } from './RackPanelArt';
import { sourceFront } from './SourceArt';
import { OvrCMark } from './PowerMarks';

const ink = '#090b0e';
const trim = '#474b52';
const body = '#26282c';
const silver = '#c7cacf';
const red = '#ed5149';
const white = '#e9ecef';

type Face = 'front' | 'rear';
type Position = { x: number; y: number };

function JoinGlyph({ x, y }: Position) {
  return <g transform={`translate(${x} ${y})`}>
    <circle r="15" fill={body} stroke={ink} strokeWidth="2" />
    <path d="M-1-2C-7-7-9 5-4 3C0 2 2-6 6-2C9 2 5 6 1 2"
      stroke={silver} strokeWidth="1.6" fill="none" />
  </g>;
}

function LineInputs({ x, y, multi = false }: Position & { multi?: boolean }) {
  return <g transform={`translate(${x} ${y})`} textAnchor="middle" fontSize="8">
    {[0, 43, 86].map(dx => <g key={dx} data-jack="rca">
      <circle cx={dx} r="14" stroke={trim} strokeWidth="1.5" fill={ink} />
      <circle cx={dx} r="6" fill={ink} stroke={multi ? silver : '#838892'} strokeWidth="3" />
    </g>)}
    <circle cy="-22" r="2.5" fill={white} />
    <circle cx="43" cy="-22" r="2.5" fill={red} />
    <text x="21.5" y="-19">In</text>
    <text x="86" y="-19">Sub</text>
  </g>;
}

function SpeakerPair({ x, label, multi = false }: { x: number; label: string; multi?: boolean }) {
  return <g data-speaker-pair={label} transform={`translate(${x} 90)`}>
    {!multi && <rect x="-14" y="-15" width="71" height="30" rx="14" fill={ink} />}
    <circle cy="-22" r="2.4" fill="none" stroke={silver} strokeWidth="1.4" />
    <circle cx="43" cy="-22" r="2.6" fill={red} />
    {[0, 43].map(dx => <g key={dx}>
      <circle cx={dx} r="14" fill={silver} stroke={ink} strokeWidth={multi ? 1.5 : 4} />
      {multi && <circle cx={dx} r="5" fill={ink} stroke="#9598a0" strokeWidth="2" />}
    </g>)}
    <text x="21.5" y={multi ? 24 : -19} fontSize={multi ? 9 : 7} textAnchor="middle">{label}</text>
  </g>;
}

// Straight-on view. The logo and circular vent are on the top of the single Amp.
function SonosAmp({ face }: { face: Face }) {
  return <svg aria-hidden="true" width="100%" height="100%" className="pointer-events-none block"
    viewBox="0 0 448 132" preserveAspectRatio="xMidYMax meet" fill={white} fontFamily="Arial, sans-serif">
    <rect x="1" y="1" width="446" height="125" fill={body} stroke={trim} strokeWidth="2" rx="7" />
    <path d="M56 129H392" stroke="#16181c" strokeWidth="6" />
    {face === 'front' ? <g data-front="sonos-amp">
      <path d="M224 1v14" stroke={white} strokeWidth="3" strokeLinecap="round" />
      {[109, 339].map(x => <g key={x} transform={`translate(${x} 63)`}>
        {[-3.5, 3.5].map(dx => <g key={dx}>
          <circle cx={dx} cy="-3.5" r="2.1" /><circle cx={dx} cy="3.5" r="2.1" />
        </g>)}
      </g>)}
      <path d="M217 58l5 5-5 5M226 57v12m5-12v12" fill="none" stroke={white} strokeWidth="2.1" />
      <path d="M179 124h90" stroke={ink} strokeWidth="4" />
    </g> : <g data-rear="sonos-amp">
      <path d="M20 125V44Q20 14 50 14H398Q428 14 428 44V125" fill="none" stroke={ink} strokeWidth="2" />
      <JoinGlyph x={51} y={44} />
      <g data-jack="ac">
        <circle cx="51" cy="90" r="19" fill={ink} stroke={trim} strokeWidth="2" />
        <path d="M51 86a8 8 0 1 0 0 8a8 8 0 1 0 0-8Z" fill={ink} stroke="#84878b" strokeWidth="2" />
        <circle cx="44" cy="90" r="2.4" /><circle cx="58" cy="90" r="2.4" />
      </g>
      <path data-jack="hdmi" d="M121 50V42l4-4h22l4 4v8Z" stroke="#9da1a7" strokeWidth="2" fill={ink} />
      <path d="M126 45h20" stroke="#d6b476" strokeDasharray="1 1" strokeWidth="2" />
      <Port x={179} y={44} flip /><Port x={222} y={44} flip />
      <LineInputs x={136} y={90} />
      <SpeakerPair x={267} label="RIGHT" /><SpeakerPair x={354} label="LEFT" />
    </g>}
  </svg>;
}

function SonosMark() {
  return <g data-mark="sonos" transform="translate(500 90)" stroke="#bbc0c6" fill="none" strokeWidth="3.4">
    {[-20, 20].map(x => <circle key={x} cx={x} r="7" />)}
    {[-38, 38].map(x => <path key={x} transform={`translate(${x} 0)`}
      d="M5-5Q1-9-4-6C-11 1 11-1 4 6Q0 9-5 5" />)}
    <path d="M-5 8V-5L5 5V-8" />
  </g>;
}

function AmpMulti({ face }: { face: Face }) {
  return <Panel tall wrap>
    <g data-mount="amp-multi-2u">
      <rect x="48" y="24" width="904" height="132" rx="3" fill={body} stroke={ink} strokeWidth="5" />
      {face === 'front' ? <g data-front="sonos-amp-multi">
        <SonosMark />
        <circle cx="500" cy="48" r="2.6" fill={white} />
      </g> : <g data-rear="sonos-amp-multi" transform="translate(48 27)">
        <path d="M12 128V22Q12 11 24 11H880Q892 11 892 22V128" fill="none" stroke={ink} strokeWidth="2" />
        <g data-jack="ac">
          <circle cx="66" cy="65" r="36" fill="#191b1d" stroke={ink} strokeWidth="2" />
          <path d="M41 48h50v23l-10 10H51L41 71Z" fill={ink} stroke={trim} strokeWidth="2" />
          <path d="M52 55v9m28-9v9" stroke={white} strokeWidth="4" />
        </g>
        <JoinGlyph x={194} y={40} />
        {[0, 1, 2, 3, 4].map(i => <path key={i} d={`M${i % 4 ? 225 : 230} ${30 + i * 5}h${i % 4 ? 25 : 15}`}
          stroke={ink} strokeDasharray="3 2" strokeWidth="3" />)}
        <LineInputs x={280} y={40} multi />
        <Port x={409} y={40} flip />
        <rect data-jack="usb-c" x="443" y="36" width="19" height="8" rx="4" fill={ink} stroke="#969ba4" strokeWidth="1.5" />
        <path d="M447 40h11" stroke={silver} strokeWidth="1.5" />
        {Array.from({ length: 8 }, (_, i) => <SpeakerPair key={i} x={194 + i * 86} label={String(i + 1)} multi />)}
      </g>}
    </g>
  </Panel>;
}

// The RackStackMount single has a blank left half. Viewing from behind reverses
// the position of the opening, never the device's printing or connections.
function SingleMount({ face, occupied = false }: { face: Face; occupied?: boolean }) {
  const x = face === 'front' ? 505 : 47;
  return <Panel tall wrap>
    <g data-mount="sonos-amp-2u">
      <path d="M500 2V178" stroke={ink} strokeWidth="3" />
      {[22, 978].map(cx => <g key={cx} fill={ink}>
        <circle cx={cx} cy="76" r="7" /><circle cx={cx} cy="104" r="7" />
      </g>)}
      <rect x={x - 3} y="21" width="454" height="138" rx="5" fill={ink} stroke={trim} strokeWidth="2" />
      {occupied && <svg x={x} y="24" width="448" height="132"><SonosAmp face={face} /></svg>}
    </g>
  </Panel>;
}

function CoreRear() {
  return <svg data-rear="core3" aria-hidden="true" width="100%" height="100%" className="pointer-events-none block"
    viewBox="0 0 454 90" preserveAspectRatio="xMidYMax meet" fill={white} fontFamily="Arial, sans-serif" fontSize="6" textAnchor="middle">
    <rect x="1" y="1" width="452" height="88" fill={body} stroke={trim} strokeWidth="2" rx="3" />
    <OvrCMark x={12} y={9} width={30} />
    <g data-jack="ac">
      <text x="54" y="44">100–240V</text>
      <rect x="34" y="49" width="40" height="31" rx="3" stroke={silver} strokeWidth="2" fill={ink} />
      <path d="M46 70Q38 66 47 61L51 55H57L63 61Q71 66 62 70Z" stroke={trim} strokeWidth="2" fill="none" />
      <circle cx="46" cy="66" r="2.4" /><circle cx="62" cy="66" r="2.4" /><circle cx="54" cy="59" r="2.4" />
    </g>
    <text x="95" y="39" fontSize="5">RELAY / IN</text>
    <rect x="81" y="43" width="27" height="36" fill="#659669" rx="1" />
    {[88, 101].map(x => <path key={x} d={`M${x} 46v32`} stroke={ink} strokeWidth="7" strokeDasharray="7 5" />)}
    <text x="140" y="28">IR OUT / SERIAL</text>
    {[42, 66].map(y => [119, 139, 159].map(x =>
      <circle data-jack="ir" key={x} cx={x} cy={y} r="6" fill={ink} stroke="#969fa8" strokeWidth="3" />))}
    {[182, 228].map((x, i) => <g key={x} data-jack="digital-coax">
      <text x={x} y="38">{i ? 'OUT' : 'IN'}</text>
      <circle cx={x} cy="59" r="10" fill={ink} stroke={silver} strokeWidth="3" />
      <circle cx={x} cy="59" r="5" fill={ink} stroke={trim} strokeWidth="2" />
    </g>)}
    <text x="205" y="28">AUDIO</text>
    {[42, 66].map(y => <circle key={y} data-jack="audio" cx="205" cy={y} r="6" fill={ink} stroke={silver} strokeWidth="3" />)}
    <text x="254" y="38">USB</text>
    <rect data-jack="usb" x="248" y="45" width="12" height="27" rx="1" stroke={silver} strokeWidth="2" fill={ink} />
    <path d="M252 49v18" stroke={silver} strokeWidth="2" />
    <text x="286" y="38">HDMI OUT</text>
    <circle cx="285" cy="49" r="5" fill={ink} stroke={trim} strokeWidth="2" />
    <path data-jack="hdmi" d="M270 61h32v6l-5 5h-22l-5-5Z" stroke={silver} strokeWidth="2" fill={ink} />
    <path d="M275 65h22" stroke="#d6b476" strokeDasharray="1 1" strokeWidth="2" />
    <text x="313" y="59">ID</text>
    <circle cx="313" cy="67" r="3" fill={ink} stroke={silver} />
    {[336, 427].map((x, i) => <g key={x}>
      <text x={x} y="45">{i ? 'ZIGBEE' : 'Z-WAVE'}</text>
      <circle cx={x} cy="59" r="8" fill="#b49149" stroke={ink} strokeWidth="2" />
      <circle cx={x} cy="59" r="3" fill={ink} />
    </g>)}
    <text x="364" y="38">ENET</text><text x="398" y="38">PoE+ IN</text>
    <Port x={364} y={59} /><Port x={398} y={59} />
  </svg>;
}

function Sfp({ x, y }: Position) {
  return <g data-jack="sfp+" transform={`translate(${x} ${y})`}>
    <rect x="-15" y="-11" width="30" height="22" fill={ink} stroke="#767e84" strokeWidth="3" />
    <path d="M-8 7H8" stroke={silver} strokeWidth="3" />
    <path d="M-2-17H2" stroke="#49b65b" strokeWidth="3" />
  </g>;
}

function Viewport({ x, y }: Position) {
  return <g transform={`translate(${x} ${y})`}>
    <path data-jack="hdmi" d="M-16-5H16V1L11 6H-11L-16 1Z" stroke={trim} strokeWidth="2" fill={ink} />
    <path d="M-10-1H10" stroke="#c4ab75" strokeDasharray="1 1" strokeWidth="2" />
    <text y="15" fontSize="6">Viewport</text>
  </g>;
}

function Drive({ x, y, bay, latch }: Position & { bay: number; latch: boolean }) {
  return <g data-bay={bay} transform={`translate(${x} ${y})`}>
    <rect width="223" height="58" fill="#23272a" rx="1" />
    <rect x="6" y="1" width="216" height="56" fill="#c8cacf" rx="1" />
    {latch && <path d="M184 1V57" stroke={trim} strokeWidth="2" />}
    <circle cx="202" cy="29" r="1.8" fill="#fff" />
    {!latch && <text x="111" y="67" textAnchor="middle">{bay}</text>}
  </g>;
}

function Recorder({ face, model }: { face: Face; model: 'unvr' | 'unvr-pro' | 'unvr-g2' }) {
  const g2 = model === 'unvr-g2';
  const pro = model === 'unvr-pro';
  return <Panel tall={pro} silver>
    {face === 'front' ? <g data-front={model} fill="#414751" fontSize="7">
      {pro ? <>
        <rect x="55" y="29" width="47" height="47" rx="6" fill="#0b1020" />
        <circle cx="79" cy="52" r="15" stroke="#518fee" strokeWidth="2" fill="none" />
        <circle cx="79" cy="52" r="5" fill="#c0d8ff" />
        <text x="60" y="85">NVR Pro</text>
        {[0, 1, 2].map(i => <Drive key={i} bay={i+1} x={119 + 223*i} y={22} latch={false} />)}
        <Port x={856} y={57} flip /><Sfp x={895} y={61} />
      </> : g2 ? <>
        <circle cx="63" cy="9" r="3" fill="#459fff" />
        <text x="72" y="12">NVR G2</text>
      </> : <>
        <path d="M55 9H102" stroke="#42d5ff" strokeWidth="4" />
        <text x="70" y="84">NVR</text>
      </>}
      <path d="M120 9H920" stroke={ink} strokeWidth="3" strokeDasharray={g2 ? '4 3' : '154 6'} />
      {g2 && <path d="M120 82H900" stroke={ink} strokeWidth="3" strokeDasharray="4 3" />}
      {pro && <path d="M120 172H910" stroke={ink} strokeWidth="3" strokeDasharray="154 6" />}
      {[0, 1, 2, 3].map(i => <Drive key={i} bay={i + (pro ? 4 : 1)} x={54 + 223*i} y={pro ? 99 : 17} latch={g2} />)}
      <circle cx="920" cy={pro ? 172 : 81} r="2" /><text x="924" y={pro ? 175 : 84}>RESET</text>
    </g> : <g data-rear={model} fill={ink} fontSize="7" textAnchor="middle">
      <g data-jack="usp" transform={pro ? 'translate(0 85)' : undefined}>
        <rect x="81" y="38" width="130" height="39" rx="4" fill="#34383e" />
        <rect x="86" y="42" width="120" height="31" rx="5" />
        <path d="M96 53h101M96 62h101" stroke="#b89c63" strokeWidth="3" strokeDasharray="3 5" />
        <text x="146" y="85">USP CONNECT</text>
      </g>
      {!pro && <>
        <text x="247" y="38">{g2 ? '2.5 GbE' : 'GbE'}</text><Port x={247} y={56} flip />
        <text x="289" y="36">10G</text><Sfp x={289} y={59} />
        {g2 && <Viewport x={331} y={60} />}
      </>}
      {(pro ? [313, 472] : g2 ? [451, 547, 643] : [355, 451, 547]).map(x =>
        <g key={x} transform={`translate(${x} ${pro ? 90 : 45}) scale(${pro ? 1.85 : 1})`}>
          <circle r="37" /><circle r="24" fill={silver} />
          {pro && <circle r="30" fill="none" stroke={silver} strokeWidth="2" />}
          <path d="M0-38V0L33 19M0 0L-33 19" stroke={silver} strokeWidth={pro ? 3 : 5} fill="none" />
        </g>)}
      <text x="739" y={pro ? 135 : 47} fontSize="10" fontWeight="bold">{model.toUpperCase()}</text>
      <g data-jack="ac" transform={pro ? 'translate(0 85)' : undefined}>
        <rect x="822" y="24" width="64" height="50" rx="2" fill={trim} />
        <path d="M830 65V44l10-12h28l10 12v21Z" />
        <path d="M842 53v8m12-21v8m12 5v8" stroke={silver} strokeWidth="3.5" />
        <text x="854" y="82">100–240V AC</text>
        {(pro || g2) && <rect x="892" y="40" width="8" height="18" fill={trim} />}
      </g>
    </g>}
  </Panel>;
}

// Compact equipment retains its own proportions. The mounting method, not the
// drawing, determines whether a particular job needs a shelf or adapter.
function CompactUnit({ face, id, width, height, children }: {
  face: Face; id: string; width: number; height: number; children: ReactNode;
}) {
  return <svg aria-hidden="true" className="pointer-events-none block" width="100%" height="100%"
    data-front={face === 'front' ? id : undefined} data-rear={face === 'rear' ? id : undefined}
    viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="xMidYMax meet" fontFamily="Arial, sans-serif"
    textAnchor="middle" fontSize="7" fill={trim}>
    <rect x="1" y="1" width={width-2} height={height-2} rx="10" fill="#eef1f4" stroke={silver} strokeWidth="2" />
    {children}
  </svg>;
}

function PortBank({ x, y, count, pitch, first = 1, lights = true }: Position & {
  count: number; pitch: number; first?: number; lights?: boolean;
}) {
  return Array.from({ length: count }, (_, i) => <g key={i} data-port={first+i} transform={`translate(${x + i*pitch} ${y})`}>
    <Port x={0} y={0} flip indicator={lights ? '#57da6e' : 'none'} />
    {lights && <>
      <path d="M-13-10h5" stroke="#f4b643" strokeWidth="3" />
      <text y="22">{i+first}</text>
    </>}
  </g>);
}

function DcIn({ x, y }: Position) {
  return <g data-jack="dc" transform={`translate(${x} ${y})`}>
    <circle r="8" fill={ink} stroke="#878c92" strokeWidth="1.5" />
    <circle r="2.2" fill={silver} />
  </g>;
}

function Ultra({ face, id }: { face: Face; id: string }) {
  return <CompactUnit face={face} id={id} width={420} height={68}>
    {face === 'front' ? <>
      <circle cx="34" cy="31" r="3.5" fill="#2c9aff" />
      <PortBank x={69} y={31} count={7} pitch={47} />
      <circle cx="377" cy="51" r="2.5" />
    </> : <>
      <DcIn x={52} y={31} /><text x="52" y="50">Input 54V DC</text>
      <PortBank x={366} y={30} count={1} pitch={0} first={8} />
      <text x="366" y="61">PoE++ IN</text>
    </>}
  </CompactUnit>;
}

function Flex({ face, multi }: { face: Face; multi: boolean }) {
  if (!multi) return <CompactUnit face={face} id="usw-flex" width={254} height={58}>
    {face === 'front' && <>
      <rect x="34" y="7" width="186" height="44" fill="#bcc3c9" />
      <rect x="39" y="11" width="176" height="36" fill={silver} stroke="#899098" />
      <PortBank x={61} y={29} count={5} pitch={33} lights={false} />
    </>}
  </CompactUnit>;
  return <CompactUnit face={face} id="usw-flex-2-5g-8-poe" width={440} height={69}>
    {face === 'front' && <>
      <circle cx="23" cy="31" r="2.5" fill="#2c9aff" />
      <PortBank x={51} y={31} count={8} pitch={30} />
      <g data-combo="9">
        <PortBank x={304} y={31} count={1} pitch={0} first={9} />
        <Sfp x={350} y={34} />
        <path d="M287 57H367" stroke={trim} strokeWidth="1.5" />
        <text x="304" y="13">PoE+++ IN</text><text x="350" y="54">10G</text>
      </g>
      <DcIn x={384} y={32} /><circle cx="405" cy="32" r="2" />
    </>}
  </CompactUnit>;
}

function Instant({ face }: { face: Face }) {
  return <CompactUnit face={face} id="unvr-instant" width={456} height={97}>
    <path d="M3 83H453L440 96H16Z" fill="#343a42" />
    {face === 'front' ? <>
      <rect x="202" y="25" width="52" height="31" rx="15" fill="#101935" />
      <path d="M216 34h22M209 40h13M216 48h12" stroke="#cedeef" strokeWidth="2.5" />
      <path d="M225 40h20" stroke="#42b978" strokeWidth="4" />
    </> : <>
      <PortBank x={55} y={33} count={6} pitch={31} />
      <PortBank x={253} y={33} count={1} pitch={0} first={7} />
      <Viewport x={296} y={27} />
      <g data-jack="ac">
        <rect x="347" y="22" width="38" height="20" rx="10" fill={ink} stroke="#858b93" strokeWidth="2" />
        <circle cx="358" cy="32" r="2.6" fill={silver} /><circle cx="374" cy="32" r="2.6" fill={silver} />
      </g>
      <circle cx="418" cy="31" r="2" />
    </>}
  </CompactUnit>;
}

// The USB-C, RJ45 and DC sockets are on the bottom edge of the upright UMR.
function MobileRouter({ face }: { face: Face }) {
  const front = face === 'front';
  return <svg aria-hidden="true" className="pointer-events-none block" width="100%" height="100%"
    data-front={front ? 'mobile-router' : undefined} data-rear={!front ? 'mobile-router' : undefined}
    viewBox="0 0 420 380" preserveAspectRatio="xMidYMax meet" fill="#f3f5f7" stroke={silver} strokeWidth="2">
    {[-1, 1].map(direction => <g key={direction} transform={`translate(210 0) scale(${direction} 1)`}>
      <path d="M0 183L178 5Q182 1 188 4L205 16Q211 21 205 27L47 186Z" />
      {!front && <path d="M28 177L191 14" stroke="#dce0e5" strokeWidth="13" />}
    </g>)}
    <rect x="156" y="179" width="108" height="42" rx="4" />
    <rect x="120" y="217" width="180" height="160" rx="18" />
    {front ? <>
      <path d="M203 192v8a7 7 0 0 0 14 0v-3" fill="none" strokeWidth="4" />
      <rect x="187" y="274" width="46" height="46" rx="4" fill="#0c1431" />
      <path d="M192 285v-3m4 3v-6m4 6v-9" stroke="#64c4ff" />
      <path d="M191 291h15" stroke="#42b978" strokeWidth="4" />
      <path d="M208 283h11m-28 15h35m-35 6h24m-24 8h38" strokeWidth="3" />
    </> : <>
      <rect x="196" y="188" width="28" height="15" rx="3" />
      <rect x="145" y="235" width="17" height="123" rx="8" />
      <rect x="258" y="235" width="17" height="123" rx="8" />
      <rect x="182" y="264" width="56" height="67" rx="5" fill="#e5e9ed" />
      <path d="M187 290h46M187 296h36M187 302h42M187 310h12" strokeWidth="3" />
    </>}
  </svg>;
}

function UltraFrame({ face }: { face: Face }) {
  const front = face === 'front';
  return <Panel silver wrap>
    <g data-front={front ? 'rack-mount-for-usw-ultra' : undefined} data-rear={front ? undefined : 'rack-mount-for-usw-ultra'}>
      <path d="M500 2v86" stroke="#808793" strokeWidth="3" />
      <rect x={front ? 62 : 518} y="11" width="420" height="68" rx="8" fill={ink} stroke="#929aa5" strokeWidth="2" />
      <path d={front ? 'M51 83H492' : 'M508 83H949'} stroke="#929aa5" strokeWidth="2" />
    </g>
  </Panel>;
}

export function MountedArt({ device, face, mounted }: { device: ArtDevice; face: Face; mounted?: boolean }) {
  switch (sonosProduct(device)) {
    case 'multiMount': return <Panel tall wrap>
      <rect data-mount="amp-multi-2u" x="48" y="24" width="904" height="132" rx="3" fill={ink} stroke={trim} strokeWidth="2" />
    </Panel>;
    case 'dualMount': return <Panel tall wrap>
      <g data-mount="sonos-amp-dual-2u">
        {[40, 540].map(x => <rect key={x} x={x} y="40" width="420" height="130" rx="4" fill={ink} />)}
      </g>
    </Panel>;
    case 'singleMount': return <SingleMount face={face} />;
    case 'multi': return <AmpMulti face={face} />;
    case 'amp': return mounted ? <SingleMount face={face} occupied /> : <SonosAmp face={face} />;
  }
  if (isCore3(device)) {
    const controller = face === 'front' ? sourceFront({ ...device, model: 'C4-CORE3' }) : <CoreRear />;
    if (mounted === false) return controller ?? null;
    return <Panel wrap>
      <svg data-mount="core3-ears" x="273" width="454" height="90">{controller}</svg>
    </Panel>;
  }
  // EquipmentArt has already resolved exact manufacturer/SKU aliases.
  if (device.manufacturer === 'UniFi') {
    switch (device.model) {
      case 'UNVR': return <Recorder face={face} model="unvr" />;
      case 'UNVR-G2': return <Recorder face={face} model="unvr-g2" />;
      case 'UNVR-Pro': return <Recorder face={face} model="unvr-pro" />;
      case 'UNVR-Instant': return <Instant face={face} />;
      case 'USW-Ultra':
      case 'USW-Ultra-60W':
      case 'USW-Ultra-210W': return <Ultra face={face} id={device.model.toLowerCase()} />;
      case 'Rack Mount for USW-Ultra': return <UltraFrame face={face} />;
      case 'USW-Flex': return <Flex face={face} multi={false} />;
      case 'USW-Flex-2.5G-8-PoE': return <Flex face={face} multi />;
      case 'Mobile Router': return <MobileRouter face={face} />;
    }
  }
  return null;
}
