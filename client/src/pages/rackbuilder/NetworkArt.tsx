// Port sides, ear widths and indicator groups follow the manufacturer drawings.
// The physical jacks shown here are independent of the assigned Wiring labels.
import { AraknisMark } from './BrandMarks';
import { OvrCMark } from './PowerMarks';
import type { ArtDevice } from './EquipmentArt';
import { Panel, Port } from './RackPanelArt';

const each = (n: number, draw: (i: number) => React.ReactNode) => Array.from({ length: n }, (_, i) => draw(i));
const dark = '#0f1217';
const led = '#649dff';

function Inlet({ x }: { x: number }) {
  return <g transform={'translate(' + x + ' 45)'} data-jack="power">
    <path d="M-29-21H29L34-14V14L24 22H-24L-34 14V-14Z" fill="#08090b" stroke="#858992" strokeWidth="2" />
    <path d="M-17-4v14M0-13V1M17-4v14" strokeWidth="5" stroke="#bebec1" />
  </g>;
}

function Fiber({ x, y = 45 }: { x: number; y?: number }) {
  return <g transform={'translate(' + x + ' ' + y + ')'} data-jack="sfp">
    <rect x="-16" y="-12" width="32" height="24" stroke="#aaaeb5" strokeWidth="2" fill="#080a0d" />
    <path d="M-11 7h22" stroke="#b9a170" strokeWidth="3" strokeDasharray="2 1" />
  </g>;
}

function Mark({ x }: { x: number }) {
  return <>
    <AraknisMark x={x} y={10} width={77} />
    <path d={'M' + x + ' 44h93'} stroke={led} strokeWidth="4" />
    <OvrCMark x={x} y={56} width={41} />
  </>;
}

// Snap One 520 Series Quick Start Guide, Connections and LED behaviors.
function Router({ rear }: { rear: boolean }) {
  return <Panel>
    <svg x={rear ? 522 : 48} width="430" height="90" viewBox="0 0 430 90" fontSize="7.5" textAnchor="middle">
      <rect x="1" y="1" width="428" height="88" rx="3" stroke="#454952" fill="#191d22" strokeWidth="2" />
      {rear ? <>
        <Inlet x={53} />
        <circle cx="118" cy="47" r="5" stroke="#7d8189" fill={dark} />
        <text x="118" y="26">RESET</text>
        <rect x="162" y="40" width="25" height="12" rx="4" fill={dark} stroke="#c7cacf" strokeWidth="2" />
        <text x="175" y="26">USB</text>
        <rect x="204" y="31" width="93" height="32" fill="#363c46" />
        <Fiber x={226} /><Port x={272} y={46} />
        <text x="249" y="26">WAN/LAN Combo</text>
        <Port x={338} y={46} /><Port x={394} y={46} />
        <text x="338" y="26">LAN</text><text x="394" y="26">WAN</text>
        <path d="M322 68h88" stroke={led} strokeWidth="2" />
        <text x="364" y="79">2.5 Gbps</text>
      </> : <>
        <AraknisMark x={10} y={10} width={75} /><OvrCMark x={12} y={62} width={37} />
        <path d="M130 41a5 5 0 1 0 7 0M133.5 37v8" stroke="#dddfe2" fill="none" strokeWidth="1.4" />
        <circle cx="133" cy="60" r="3" fill={led} />
        <text x="215" y="17">WAN/LAN Combo</text>
        {['SFP', 'RJ45', 'LAN', 'WAN'].map((label, i) => <g key={label} transform={'translate(' + (196+i*38) + ' 0)'}>
          <text y="32">{label}</text>
          <circle cy="45" r="3" fill="#969aa0" /><circle cy="60" r="3" fill="#969aa0" />
        </g>)}
        <text x="356" y="47">– 2.5 Gbps</text><text x="356" y="62">– Link/Act</text>
        <text x="418" y="81" textAnchor="end">AN-520-RT</text>
      </>}
    </svg>
  </Panel>;
}

// The 210 compact has its eight paired jacks and two SFP cages together,
// with AC on the opposite edge. No rack ears on the bare chassis.
function Compact({ rear }: { rear: boolean }) {
  return <svg aria-hidden className="pointer-events-none block" width="100%" height="100%"
    viewBox="0 0 1000 90" preserveAspectRatio="none" fontFamily="Arial, sans-serif" fill="#dddfe3">
    <rect x="167" y="10" width="666" height="78" rx="5" fill="#22262c" stroke="#4e535b" strokeWidth="2" />
    {rear ? <Inlet x={247} /> : <>
      <Mark x={192} />
      <text x="345" y="37" textAnchor="middle" fontSize="9">RESET</text>
      <circle cx="345" cy="53" r="5" stroke="#777" fill={dark} />
      {each(8, i => <Port key={i} x={473 + 34 * Math.floor(i / 2)} y={i % 2 ? 65 : 35} flip={i % 2 === 0} />)}
      <Fiber x={660} y={50} /><Fiber x={697} y={50} />
      <text x="679" y="31" textAnchor="middle" fontSize="10">9 SFP    10 SFP</text>
      <circle cx="784" cy="44" r="4" fill={led} />
    </>}
  </svg>;
}

function EightPort({ model, rear }: { model: string; rear: boolean }) {
  const plain = model === 'AN-110-SW-R-8';
  const wide = model === 'AN-620-SW-R-8-POE';
  const frontPorts = model === 'AN-220-SW-F-8-POE';
  const left = wide ? 45 : plain ? 282 : 158;
  const right = 1000 - left;
  return <Panel>
    <rect x={left} y="1" width={right-left} height="88" fill="#1a1e24" stroke="#494e53" strokeWidth="2" />
    {!rear && <Mark x={left + 15} />}
    {rear && <Inlet x={left + 62} />}
    {rear !== frontPorts ? <>
      {each(8, i => <Port key={i} x={right-(plain ? 256-32*i : 231-34*Math.floor(i/2))}
        y={plain ? 47 : (i%2 ? 61 : 29)} flip={!plain && i%2===0} />)}
      {!plain && <><Fiber x={right-71} /><Fiber x={right-34} /></>}
    </> : !rear ? <>
      <circle cx={left+147} cy="46" r="4" fill={led} />
      {each(plain ? 8 : 10, i => <g key={i} transform={'translate(' + (left + (wide ? 333 : 182) + (plain ? 20 : 26)*i) + ' 0)'}>
        <text y="29" fontSize="9" textAnchor="middle">{i+1}</text>
        <circle cy="46" r="4" fill={led} /><circle cy="61" r="4" fill={led} />
      </g>)}
      <text x={right-12} y="79" fontSize="10" textAnchor="end">{model}</text>
    </> : null}
  </Panel>;
}

// Luxul AMS-1816P Quick Install Guide, p. 5. The console is distinct
// from the sixteen PoE connections and two copper/fiber combos.
function Luxul({ rear }: { rear: boolean }) {
  return <Panel>
    <rect x="46" width="908" height="90" fill="#15181c" />
    {rear ? <>
      <rect x="62" y="31" width="35" height="29" fill="#08090b" stroke="#eee" strokeWidth="2" />
      <text x="79" y="22" textAnchor="middle" fontSize="9">Console</text>
      {each(18, i => <Port key={i} x={145 + 35*Math.floor(i/2) + (i >= 16 ? 25 : 0)} y={i%2 ? 61 : 30} flip={i%2===0} />)}
      <Fiber x={502} y={33} /><Fiber x={502} y={60} />
      <rect x="739" y="26" width="26" height="38" stroke="#848a97" fill={dark} />
      <text x="752" y="51" textAnchor="middle" fontSize="18">I</text>
      <Inlet x={829} />
    </> : <>
      <text x="65" y="38" fontSize="21" fontWeight="bold" letterSpacing="1">LUXUL</text>
      <text x="143" y="38" fontSize="13">AMS-1816P</text>
      <circle cx="74" cy="61" r="4" fill={dark} stroke="#888" />
      {each(18, i => <g key={i} transform={'translate(' + (411+19*Math.floor(i/2)) + ' ' + (i%2 ? 59 : 31) + ')'}>
        <circle r="4.2" fill={led} /><text x="6" y="2" fontSize="7">{i+1}</text>
      </g>)}
      <text x="931" y="58" textAnchor="end" fontSize="14">18-Port Gigabit Managed PoE+ Switch</text>
    </>}
  </Panel>;
}

export function networkArt(device: ArtDevice, face: 'front' | 'rear') {
  const model = device.model.toUpperCase();
  const rear = face === 'rear';
  if (model === 'TL-SG105') return <svg width="100%" height="100%" viewBox="0 0 220 52" preserveAspectRatio="xMidYMax meet"
    className="pointer-events-none block" aria-hidden fontFamily="Arial, sans-serif" fontSize="7" fill="#cdd3d8">
    <rect x="1" y="1" width="218" height="50" rx="2" fill="#202328" stroke="#4a5359" strokeWidth="2" />
    {rear ? <g data-rear="tl-sg105">
      <rect x="25" y="19" width="10" height="5" rx="2" fill={dark} stroke="#7f878d" />
      <text x="148" y="28">5V DC</text><circle cx="187" cy="26" r="8" stroke="#888" fill={dark} />
    </g> : <g data-front="tl-sg105">
      <circle cx="16" cy="24" r="2.5" fill="#6ac97e" /><text x="6" y="40">PWR</text>
      {each(5, i => <g key={i}><Port x={48 + 37*i} y={22} flip />
        <text x={48 + 37*i} y="45" textAnchor="middle">{i+1}</text></g>)}
    </g>}
  </svg>;
  if (model === 'AN-520-RT') return <Router rear={rear} />;
  if (model === 'AMS-1816P') return <Luxul rear={rear} />;
  if (model === 'AN-210-SW-C-8-POE') return <Compact rear={rear} />;
  if (/^AN-(?:110-SW-R-8|220-SW-[RF]-8-POE|620-SW-R-8-POE)$/.test(model)) return <EightPort model={model} rear={rear} />;
}
