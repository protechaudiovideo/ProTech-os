import type { ArtDevice } from './EquipmentArt';
import { Panel, Port } from './RackPanelArt';

const black = '#0b0c0e';
const shell = '#222326';
const trim = '#54565a';
const silver = '#c1c3c6';
const many = (n: number, f: (i: number) => React.ReactNode) => Array.from({ length: n }, (_, i) => f(i));

function Vent({ x, y, width, height }: { x: number; y: number; width: number; height: number }) {
  return <g transform={'translate(' + x + ' ' + y + ')'}>
    <rect width={width} height={height} rx="3" fill="#323438" />
    {many(Math.floor(height / 6), i => <path key={i} d={'M' + (i%2 ? 4 : 2) + ' ' + (4+6*i) + 'h' + (width-6)}
      stroke={black} strokeWidth="4" strokeDasharray="4 1.5" />)}
  </g>;
}

function Socket({ x, y, kind }: { x: number; y: number; kind: 'xlr' | 'link' | 'power' | 'speaker' }) {
  const pin = kind === 'xlr' || kind === 'link';
  return <g transform={'translate(' + x + ' ' + y + ')'} data-jack={kind}>
    <rect x="-24" y="-24" width="48" height="48" rx="4" fill="#242629" stroke={trim} />
    <circle r="20" fill={pin ? '#1d1f22' : black} stroke={kind === 'power' ? '#82868b' : trim} strokeWidth="2" />
    {pin ? [[-8,-4],[8,-4],[0,8]].map(([cx,cy],i) => <circle key={i} cx={cx} cy={cy} r="4" fill={kind === 'xlr' ? black : silver} />)
      : <path d="M-12-7v14h4M12-7v14h-4M-3-17h6v6h-6Z" stroke={silver} strokeWidth="3" fill="none" />}
  </g>;
}

function Terminal({ x, y, pins }: { x: number; y: number; pins: number }) {
  return <g transform={'translate(' + x + ' ' + y + ')'} data-jack="euroblock">
    <rect width={pins*12} height="21" fill="#457956" stroke="#659d72" />
    {many(pins, i => <rect key={i} x={i*12+2} y="4" width="8" height="12" fill="#111c17" />)}
  </g>;
}

function Digital({ x, y }: { x: number; y: number }) {
  return <g transform={'translate(' + x + ' ' + y + ')'}>
    <Port x={15} y={14} />
    {many(4, i => <g key={i} data-jack="usb" transform={'translate(' + (36+Math.floor(i/2)*32) + ' ' + (i%2)*16 + ')'}>
      <rect width="28" height="13" fill="#090a0c" stroke={silver} strokeWidth="2" />
      <path d="M4 4h20" stroke={silver} strokeWidth="3" />
    </g>)}
  </g>;
}

// KA02 I and KA04 have the same face. The small unit uses external DC,
// the larger one has an internal mains supply. The empty space is above the unit.
function Small({ dc, rear }: { dc: boolean; rear: boolean }) {
  const tag = rear ? { 'data-rear': dc ? 'ka02-i' : 'ka04' } : { 'data-front': dc ? 'ka02-i' : 'ka04' };
  return <svg {...tag} aria-hidden className="pointer-events-none block" width="100%" height="100%" viewBox="0 0 440 92"
    preserveAspectRatio="xMidYMax meet" fill={silver} fontFamily="Arial, sans-serif">
    <rect x="2" y="2" width="436" height="88" rx="4" fill={shell} stroke={trim} strokeWidth="3" />
    {rear ? <>
      <Digital x={12} y={42} />
      <circle cx="337" cy="50" r="4" fill={black} stroke={trim} />
      {dc && <rect x="363" y="39" width="15" height="23" fill={black} stroke={trim} />}
      <path d="M126 51v19h17V51Z" fill={black} stroke={trim} />
      <circle cx="135" cy="34" r="7" fill={black} stroke={silver} strokeWidth="2" />
      {many(4, i => <Terminal key={i} x={155+(i%2)*40} y={25+Math.floor(i/2)*27} pins={3} />)}
      <Terminal x={251} y={25} pins={4} /><Terminal x={251} y={52} pins={4} />
      {dc ? <g data-jack="power"><circle cx="403" cy="49" r="12" fill={black} stroke={silver} strokeWidth="3" />
        <circle cx="403" cy="49" r="3" /><text x="385" y="25" fontSize="9">24 V DC</text></g>
        : <Socket x={393} y={47} kind="power" />}
    </> : <>
      <text x="337" y="50" fontSize="16" letterSpacing="-1" fontWeight="bold">K-array</text>
      <circle cx="225" cy="47" r="3.5" fill="#798198" />
      <text x="218" y="84" fontSize="6" textAnchor="middle" letterSpacing="2">KOMMANDER</text>
    </>}
  </svg>;
}

function ModernRear({ four }: { four: boolean }) {
  return <>
    <Digital x={82} y={120} />
    <text x="82" y="31" fontSize="15">K-array</text>
    {many(8, i => <Socket key={i} x={272+64*(i%4)} y={55+66*Math.floor(i/4)} kind={four && i>=4 ? 'link' : 'xlr'} />)}
    {many(four ? 2 : 4, i => <Terminal key={i} x={529+65*(i%2)} y={four ? 97 : 50+59*Math.floor(i/2)} pins={4} />)}
    <Vent x={690} y={21} width={106} height={138} />
    <Socket x={849} y={70} kind="power" /><Socket x={907} y={70} kind="power" />
    <text x="840" y="111" fontSize="10">AC IN   LINK</text>
  </>;
}

function LegacyRear() {
  return <>
    <rect x="79" y="66" width="63" height="49" fill={black} stroke={trim} strokeWidth="3" data-jack="power" />
    <path d="M95 83v17M110 75v16M125 83v17" stroke={silver} strokeWidth="5" />
    <circle cx="153" cy="92" r="4" fill="#629477" />
    <Socket x={228} y={88} kind="xlr" /><Socket x={301} y={88} kind="xlr" />
    {[228,301].map(x => <circle key={x} cx={x} cy="132" r="5" fill={black} stroke={trim} />)}
    {many(8, i => <g key={i} transform={'translate(' + (390+39*(i%4)) + ' ' + (67+46*Math.floor(i/4)) + ')'} data-jack="rca">
      <circle r="13" fill={black} stroke={i < 4 ? silver : '#c2413d'} strokeWidth="6" />
    </g>)}
    <text x="505" y="145" textAnchor="middle" fontSize="9">OUT</text>
    <Socket x={628} y={90} kind="speaker" /><Socket x={711} y={90} kind="speaker" />
    <rect x="809" y="73" width="32" height="30" rx="4" fill={black} stroke={silver} data-jack="usb" />
    <text x="815" y="121" fontSize="10">USB</text>
    <Terminal x={870} y={78} pins={4} />
    <text x="880" y="121" fontSize="10">RS485</text>
  </>;
}

function Front({ legacy, model }: { legacy: boolean; model: string }) {
  return <>
    {[53,734].map(x => <Vent key={x} x={x} y={5} width={213} height={168} />)}
    <rect x="268" y="4" width="464" height="172" rx="3" fill="#1c1d20" />
    {legacy ? <>
      <rect x="446" y="48" width="108" height="84" rx="4" stroke={trim} fill={black} />
      <text x="500" y="96" fontSize="16" textAnchor="middle">K-array</text>
    </> : <>
      <text x="500" y="104" textAnchor="middle" fontWeight="bold" letterSpacing="-3" fontSize="40" fill="#a4a5a9">K-array</text>
      {many(6,i => <circle key={i} cx={457+17*i} cy="144" r="3" fill={i ? '#66696d' : '#6fc098'} />)}
    </>}
    <text x="500" y="168" fontSize="9" letterSpacing="2" textAnchor="middle">{model}</text>
  </>;
}

function Crown({ rear }: { rear: boolean }) {
  return rear ? <>
    <rect x="74" y="73" width="63" height="49" fill={black} stroke={trim} strokeWidth="3" data-jack="power" />
    <path d="M91 90v17M106 82v16M121 90v17" stroke={silver} strokeWidth="5" />
    <Terminal x={179} y={50} pins={3} />
    {many(4,i => <circle key={i} cx={312+(i%2)*44} cy={65+51*Math.floor(i/2)} r="17"
      fill={black} stroke={i===0 || i===3 ? '#da3a34' : trim} strokeWidth="6" />)}
    <Socket x={252} y={92} kind="speaker" /><Socket x={415} y={92} kind="speaker" />
    <Vent x={468} y={11} width={151} height={156} />
    {[0,1].map(i => <g key={i}>
      <circle cx={695} cy={56+63*i} r="14" stroke={silver} fill={black} strokeWidth="5" />
      <Socket x={784} y={56+i*63} kind="xlr" />
      <circle cx={892} cy={56+i*63} r="12" stroke={i ? '#dd423c' : silver} fill={black} strokeWidth="4" />
    </g>)}
  </> : <>
    <Vent x={47} y={6} width={906} height={168} />
    <rect x="252" y="5" width="496" height="132" rx="10" fill="#17191d" stroke={trim} />
    <text x="500" y="30" fontSize="25" fontWeight="bold" textAnchor="middle">crown</text>
    <rect x="422" y="40" width="156" height="63" rx="4" fill="#38596c" stroke="#8d9eaa" strokeWidth="2" />
    <text x="500" y="79" textAnchor="middle" fill="#b0d8eb" fontSize="18">XLS 1502</text>
    {many(3, i => <rect key={i} x={441+41*i} y="113" width="33" height="10" rx="4" fill={trim} />)}
    {[325,675].map(x => <g key={x}>
      <circle cx={x} cy="83" r="34" fill="#292c31" stroke={trim} strokeWidth="4" />
      <path d={'M' + x + ' 53v15'} stroke={silver} strokeWidth="4" />
      {many(6, i => <rect key={i} x={x-39+i*14} y="24" width="9" height="9" fill={i<4 ? '#698faa' : '#634343'} />)}
    </g>)}
    <rect x="770" y="13" width="73" height="36" fill={black} />
    <text x="806" y="37" textAnchor="middle" fontSize="13">XLS 1502</text>
    <circle cx="902" cy="129" r="19" fill={black} stroke="#88a7ce" strokeWidth="4" />
  </>;
}

export function kommanderArt(device: ArtDevice, face: 'front' | 'rear') {
  const model = device.model.toUpperCase().replace(/^KOMMANDER-/, '');
  const rear = face === 'rear';
  const key = model.toLowerCase().replace(' ', '-');
  const tag = rear ? { 'data-rear': key } : { 'data-front': key };
  if (model === 'KA02 I' || model === 'KA04') return <Small rear={rear} dc={model === 'KA02 I'} />;
  if (model === 'XLS 1502') return <Panel tall><g {...tag}><Crown rear={rear} /></g></Panel>;
  if (!/^KA(?:14|18|28|34|68)$/.test(model)) return;
  const legacy = model === 'KA14';
  return <Panel tall><g {...tag}>
    {rear ? legacy ? <LegacyRear /> : <ModernRear four={model === 'KA34'} /> : <Front legacy={legacy} model={model} />}
  </g></Panel>;
}
