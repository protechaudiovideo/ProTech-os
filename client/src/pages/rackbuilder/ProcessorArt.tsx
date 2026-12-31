// Faceplates and terminal groups from the linked manufacturer galleries in
// rack-processor-models.ts. Coordinates use the same 1000 × 90 rail as Panel.
import { useId, type ReactNode } from 'react';
import { rackArtwork } from '@shared/rack-art';
import type { ArtDevice } from './EquipmentArt';
import { Panel, Port } from './RackPanelArt';
import { QscMark } from './BrandMarks';
import { Controller } from './SourceArt';

const ink = '#0e1115';
const metal = '#c5c9cc';
const edge = '#414751';
const blue = '#62c9ff';
const green = '#80b275';
const orange = '#dc8948';
const repeat = (n: number, render: (i: number) => ReactNode) => Array.from({ length: n }, (_, i) => render(i));

export function processorArt(device: ArtDevice, face: 'front' | 'rear') {
  const key = rackArtwork(device).artKey;
  const rear = face === 'rear';
  switch (key) {
    case 'core-lite': return rear ? <LiteRear /> : <Controller model="lite" />;
    case 'c4-core1-rmk': return <CoreRack rear={rear} />;
    case 'nvr-eg08poe-1u4k1':
    case 'nvr-mx08poe-1u16mp1-10tb': return <Recorder id={key} rear={rear} />;
    case 'esp-880a': return <Bose rear={rear} />;
    case 'cs168':
    case 'lea-connect-168d':
    case 'lea-connect-354': return <Lea id={key} rear={rear} />;
    case 'mp-m80': return <Mixer rear={rear} />;
    case 'core-8-flex':
    case 'spa-qf-60x4':
    case 'qio-gp8x8':
    case 'qio-ml2x2': {
      const qio = key.startsWith('qio');
      const w = qio ? 228 : 455;
      const unit = <g data-front={rear ? undefined : key} data-rear={rear ? key : undefined} fontSize="6" fontWeight="bold">
        <rect width={w} height="88" y="1" rx="3" fill="#30353b" stroke={ink} strokeWidth="2" />
        {qio ? <Peripheral gpio={key === 'qio-gp8x8'} rear={rear} />
          : rear ? <FlexRear amp={key === 'spa-qf-60x4'} /> : <FlexFront amp={key === 'spa-qf-60x4'} />}
      </g>;
      if (device.width === 'half') return <svg width="100%" height="100%" aria-hidden="true" fill={metal}
        fontFamily="Arial, sans-serif" viewBox="0 0 455 90" preserveAspectRatio="xMidYMax meet">{unit}</svg>;
      return <Panel><g transform={'translate(' + (rear ? 955 - w : 45) + ' 0)'}>{unit}</g></Panel>;
    }
  }
}

function Inlet({ x, y }: { x: number; y: number }) {
  return <g transform={'translate(' + x + ' ' + y + ')'}>
    <rect width="56" height="42" rx="6" fill={edge} stroke={ink} />
    <path d="M5 6H51V28L45 36H11L5 28Z" fill={ink} />
    <path d="M15 13v8M41 13v8M28 20v8" stroke="#dbc7a4" strokeWidth="3" />
  </g>;
}

function Usb({ x, y }: { x: number; y: number }) {
  return <g transform={'translate(' + x + ' ' + y + ')'}>
    <rect width="29" height="12" rx="1" stroke={metal} strokeWidth="2" fill={ink} />
    <path d="M3 4h23" stroke="#779aca" strokeWidth="3" />
  </g>;
}

// AmpLink and the mixer wall controls use an 8P8C connector but are not LAN ports.
function ControlJack({ x, y, label }: { x: number; y: number; label: string }) {
  return <g data-jack={label} transform={'translate(' + x + ' ' + y + ')'}>
    <rect x="-15" y="-13" width="30" height="26" fill={metal} />
    <path fill={ink} d="M-12-9H12V8H6V11H-6V8H-12Z" />
    <path d="M-8-6H9" stroke="#d8b770" strokeWidth="4" strokeDasharray="1 1" />
  </g>;
}

function Block({ x, y, n, pitch = 8, color = edge }: { x: number; y: number; n: number; pitch?: number; color?: string }) {
  return <g transform={'translate(' + x + ' ' + y + ')'} data-pins={n}>
    <rect width={pitch*n} height="16" fill={color} stroke={ink} strokeWidth="2" />
    {repeat(n, i => <g key={i} transform={'translate(' + (i+.5)*pitch + ' 8)'}>
      <rect x={1-pitch/2} y="-5" width={pitch-2} height="11" fill={ink} fillOpacity={color === edge ? 1 : .66} rx="1" />
      <circle cy="2" r="1.15" fill="#ead4ab" />
    </g>)}
  </g>;
}

function Mesh({ x, y, cols, rows, square }: { x: number; y: number; cols: number; rows: number; square?: boolean }) {
  const id = useId();
  return <>
    <defs><pattern id={id} width="9.25" height="9.25" x={x} y={y} patternUnits="userSpaceOnUse">
      {square ? <rect x="1" y="1" width="7" height="7" fill={ink} /> : <circle cx="4.6" cy="4.6" r="3.6" fill={ink} />}
    </pattern></defs>
    <rect x={x} y={y} width={cols*9.25} height={rows*9.25} fill={'url(#' + id + ')'} />
  </>;
}

function FlexFront({ amp }: { amp: boolean }) {
  return <>
    {amp ? <>
      <text x="14" y="31" fontSize="13" fontWeight="900" letterSpacing=".7">Q-SYS</text>
      <text x="14" y="40">SPA-Qf 60x4</text><text x="14" y="46" fontSize="4.5">4 CH FLEX AMPLIFIER</text>
      <text x="14" y="52" fontSize="4.5">LO-Z / HI-Z</text>
      <rect x="296" y="17" width="143" height="47" rx="8" fill={ink} stroke={edge} />
      <text x="306" y="31" fontSize="5">LIMIT / PROT</text><text x="329" y="42" fontSize="5">SIG</text>
      <circle cx="314" cy="49" r="8" fill={edge} /><text x="324" y="55" fontSize="5">ID</text>
      {repeat(4, i => <g key={i} transform={'translate(' + (345+i*16) + ' 27)'}>
        <rect width="7" height="4" fill={edge} /><rect y="11" width="7" height="4" fill={edge} />
        <text x="1" y="23">{'ABCD'[i]}</text>
      </g>)}
      <text x="409" y="34" fontSize="5">POWER</text><rect x="415" y="37" width="8" height="5" fill={blue} />
      <text x="409" y="49" fontSize="5">FAULT</text><rect x="415" y="52" width="8" height="5" fill={edge} />
    </> : <>
      <QscMark x={13} y={18} width={61} />
      <text x="13" y="39" fontSize="8">Q-SYS</text><text x="13" y="46" fontSize="7">CORE 8 FLEX</text>
      <text x="13" y="52" fontSize="5">USB / FLEX CHANNELS</text>
      <rect x="379" y="17" width="60" height="55" rx="7" stroke={ink} fill={edge} />
      <rect x="387" y="25" width="11" height="6" fill={blue} /><text x="400" y="30">POWER</text>
      <text x="400" y="40">ID</text><path d="M408 38h5v6" stroke={metal} fill="none" />
      <circle cx="413" cy="53" r="10" stroke={ink} fill="#292c30" />
    </>}
    <rect x="86" y="16" width={amp ? 196 : 278} height={amp ? 47 : 56} rx="7" fill={edge} stroke={ink} strokeWidth="2" />
    <Mesh x={91} y={21} cols={amp ? 20 : 29} rows={amp ? 4 : 5} />
  </>;
}

function FlexRear({ amp }: { amp: boolean }) {
  if (amp) return <>
    <text x="14" y="12">OUTPUT A / B</text><Block x={10} y={17} n={4} pitch={15} color={green} />
    <text x="14" y="53">OUTPUT C / D</text><Block x={10} y={58} n={4} pitch={15} color={green} />
    <Mesh x={83} y={16} cols={3} rows={5} /><Mesh x={83} y={62} cols={27} rows={1} />
    <text x="137" y="13">GPIO</text><Block x={122} y={17} n={6} />
    <text x="193" y="13">FLEX CHANNELS</text><Block x={195} y={17} n={6} color={blue} />
    <text x="279" y="13">LAN</text><Port x={286} y={31} />
    <Mesh x={318} y={16} cols={3} rows={5} /><Inlet x={366} y={26} />
  </>;
  return <>
    {[20,63].map((y,i) => <g key={y}>
      <Block x={16} y={y} n={12} pitch={7.5} color={blue} />
      <Block x={118} y={y} n={10} pitch={7.5} /><Block x={207} y={47+i*17} n={3} />
    </g>)}
    <text x="26" y="15">FLEX CHANNELS</text><text x="135" y="15">GPIO INPUTS</text>
    <text x="21" y="47">CH 1  CH 2  CH 3  CH 4</text><text x="21" y="56">CH 5  CH 6  CH 7  CH 8</text>
    <text x="132" y="86">GPIO OUTPUTS</text><text x="207" y="43">RS232</text>
    <Mesh x={247} y={12} cols={6} rows={3} square />
    <rect x="245" y="68" width="19" height="7" rx="4" fill={ink} stroke={metal} />
    <path d="M276 72V56L280 51H290L294 56V72Z" stroke={metal} fill="#305678" />
    <text x="245" y="85">USB C</text><text x="275" y="85">USB B</text>
    {[325,374].map((x,i) => <g key={x}><text x={x-10} y="13">LAN {'AB'[i]}</text>
      <Port x={x} y={29} flip /><Usb x={x-15} y={47} /><Usb x={x-15} y={64} />
    </g>)}
    <g transform="translate(402 76) rotate(-90)"><Inlet x={0} y={0} /></g>
  </>;
}

function Peripheral({ gpio, rear }: { gpio: boolean; rear: boolean }) {
  if (!rear) return <>
    <rect x="14" y="11" width="201" height="39" rx="8" fill={edge} stroke={ink} />
    <QscMark x={19} y={16} width={54} /><text x="19" y="34">Q-SYS</text>
    <text x="19" y="40">{gpio ? 'QIO-GP8x8' : 'QIO-ML2x2'}</text><text x="19" y="46">PERIPHERAL</text>
    <text x="136" y="26">POWER</text><text x="151" y="37">ID</text>
    <rect x="166" y="22" width="11" height="6" fill="#53f3fa" />
    <circle cx="194" cy="32" r="8" fill="#6b737d" stroke={ink} />
    <Mesh x={12} y={55} cols={22} rows={3} />
  </>;
  return <>
    <Mesh x={5} y={8} cols={2} rows={7} square /><Mesh x={215} y={8} cols={1} rows={7} square />
    {gpio ? <>
      <Block x={27} y={17} n={10} /><Block x={27} y={60} n={10} />
      <text x="46" y="13">GPIO INPUTS</text><text x="46" y="84">GPIO OUTPUTS</text>
      <text x="33" y="47">+  1  2  3  4  5  6  7  8</text>
    </> : <>
      <Mesh x={24} y={8} cols={9} rows={3} square />
      <text x="28" y="46">MIC/LINE IN  LINE OUT</text>
      <Block x={27} y={59} n={6} color={orange} /><Block x={75} y={59} n={6} color={green} />
    </>}
    <text x="151" y="15">THRU</text><Port x={163} y={31} flip /><Port x={163} y={62} />
    <text x="155" y="84">PoE</text><Block x={194} y={17} n={2} /><Block x={194} y={60} n={2} />
    <text x="195" y="48">24V</text>
  </>;
}

function Mixer({ rear }: { rear: boolean }) {
  if (!rear) return <Panel><g data-front="mp-m80" fontSize="6" fontWeight="bold">
    <QscMark x={67} y={20} width={60} /><text x="67" y="39" fontSize="8">MP-M80</text>
    <text x="67" y="46">16 INPUT / 8 OUTPUT</text><text x="67" y="53">ZONE MIXER</text>
    <rect x="648" y="19" width="284" height="38" rx="9" fill={ink} stroke={edge} />
    <circle cx="679" cy="36" r="7" fill={ink} stroke={metal} strokeWidth="2" />
    <text x="692" y="38">CUE</text><text x="751" y="38">USB</text><Usb x={770} y={32} />
    {[860,901].map((x,i) => <g key={x}><text x={x} y="35" textAnchor="middle">{i ? 'POWER' : 'STATUS'}</text>
      <rect x={x-3} y="40" width="6" height="4" fill={blue} /></g>)}
  </g></Panel>;
  return <Panel><g data-rear="mp-m80" fontSize="7" textAnchor="middle">
    <text x="148" y="12">INPUTS (MIC/LINE)</text><text x="355" y="12">INPUTS (MONO SUMMING)</text>
    <text x="532" y="12">OUTPUTS (LINE LEVEL)</text>
    {[18,60].map((y,i) => <g key={y}>
      {[99,158].map(x => <Block key={x} x={x} y={y} n={6} color={orange} />)}
      {repeat(8,j => <circle key={j} cx={230+30*j} cy={y+8} r="9" fill={i ? '#a62b36' : '#fff'} stroke={metal} strokeWidth="2" />)}
      {[477,536].map(x => <Block key={x} x={x} y={y} n={6} color={green} />)}
    </g>)}
    <Block x={610} y={18} n={3} color={green} /><text x="622" y="49">MOH</text>
    <Usb x={665} y={18} /><Port x={680} y={53} /><text x="680" y="79">ETHERNET</text>
    <Block x={715} y={18} n={4} /><text x="731" y="49">GPIO</text>
    <text x="786" y="12">MFC</text><ControlJack x={786} y={29} label="mfc" /><ControlJack x={786} y={59} label="mfc" />
    <Inlet x={884} y={29} />
  </g></Panel>;
}

function Lea({ id, rear }: { id: string; rear: boolean }) {
  const four = id === 'lea-connect-354';
  const dante = id === 'lea-connect-168d';
  const count = four ? 4 : 8;
  const tint = four ? '#00baf3' : '#225cfc';
  const slats = useId();
  if (!rear) return <Panel><g data-front={id}>
    <rect x="45" width="910" y="2" height="86" rx="5" fill={four ? metal : '#817f80'} />
    <rect x="71" width="858" y="15" height="60" rx="4" fill={ink} />
    <defs><pattern id={slats} patternUnits="userSpaceOnUse" width="10" height="10">
      <path d="M0 0L10 10" stroke="#393f47" strokeWidth="2.5" />
    </pattern></defs>
    {['','translate(1000 0) scale(-1 1)'].map(t => <rect key={t} transform={t} x="75" y="19" width="315" height="52" fill={'url(#' + slats + ')'} />)}
    <g data-mark="lea" transform="translate(420 45)">
      <circle r="15" stroke={tint} strokeWidth="5" fill="none" />
      <path d="M-12 10Q-2 5-5-9Q9-5 12 9L6 12Q4 3-1 0Q0 7-6 12Z" fill={tint} />
    </g>
    <rect x="449" y="31" width="49" height="28" fill="#242c37" />
    <text x="452" y="40" fill={blue} fontSize="5">LEA Professional</text>
    <text x="452" y="49" fill={blue} fontSize="6">CS{four ? '354' : dante ? '168D' : '168'}</text>
    <path d="M452 54h27" stroke={blue} strokeDasharray="2 1" />
    {['FAULT','THERMAL','CLIP','SIGNAL','READY'].map((label,row) => <g key={label} transform={'translate(517 ' + (23 + row*9) + ')'}>
      {repeat(count,i => <rect key={i} x={i*8} width="5" height="5" fill={row > 2 ? '#2db86b' : '#626970'} />)}
      <text x="68" y="4" fontSize="4.5">{label}</text>
    </g>)}
  </g></Panel>;
  return <Panel><g data-rear={id} fontSize="6">
    {repeat(46,i => (four || i < 4 || i > 15) && <rect key={i} x={186+i*16} y="8" width="11" height="21" fill={ink} />)}
    <Inlet x={82} y={20} /><text x="71" y="79" fontSize="9">Connect Series {four ? '354' : dante ? '168D' : '168'}</text>
    <circle cx="191" cy="61" r="6" fill={ink} stroke={edge} /><text x="188" y="49">⏻</text>
    <Block x={212} y={55} n={3} color="#227bc1" pitch={12} /><text x="223" y="80">I/O</text>
    {repeat(count,i => {
      const x = four ? 267+i*48 : 455+i*34;
      const a = four ? 490+i*68 : 259+i%4*47;
      const y = !four && i < 4 ? 11 : 55;
      return <g key={i}>
        <text x={x} y="45">CH {i+1}</text><Block x={x} y={53} n={2} pitch={four ? 16 : 13} color="#227bc1" />
        {four && <circle cx={a-14} cy="60" r="6" fill={ink} stroke={edge} />}
        <Block x={a} y={y} n={3} pitch={12} color="#227bc1" /><text x={a+11} y={y+24}>IN {i+1}</text>
      </g>;
    })}
    <Port x={814} y={58} /><text x="807" y="83">LAN</text>
    {dante && <><Port x={863} y={58} /><Port x={912} y={58} />
      <text x="878" y="40">Dante</text><text x="852" y="82">Primary</text><text x="896" y="82">Secondary</text></>}
  </g></Panel>;
}

function Bose({ rear }: { rear: boolean }) {
  if (!rear) return <Panel><g data-front="esp-880a">
    <g data-mark="bose" transform="translate(88 22) skewX(-29)" fill={metal}>
      <text fontSize="14" fontWeight="900" textLength="58" lengthAdjust="spacingAndGlyphs">BOSE</text>
      <path d="M-14 0H43M15-10H70" stroke={metal} strokeWidth="1.4" />
    </g>
    <text x="76" y="69" fontSize="11" fontWeight="bold">ControlSpace</text>
    <text x="76" y="79" fontSize="8">ESP-880A Engineered Sound Processor</text>
    {['POWER','SIGNAL','ETHERNET','SERIAL'].map((label,i) => <g key={label} transform={'translate(401 ' + (23+i*14) + ')'}>
      <text x="-6" y="2" fontSize="6" textAnchor="end">{label}</text><circle r="2.4" fill="#81e946" />
    </g>)}
  </g></Panel>;
  return <Panel><g data-rear="esp-880a" fontSize="7" textAnchor="middle">
    {[88,151,269,332].map((x,i) => <g key={x}><text x={x+25} y="17">{i<2 ? 'INPUT' : 'OUTPUT'}</text>
      {[23,56].map(y => <Block key={y} x={x} y={y} n={6} pitch={8.5} color={i<2 ? green : orange} />)}
      <text x={x+25} y="48">{i%2 ? '3  4' : '1  2'}</text><text x={x+25} y="81">{i%2 ? '7  8' : '5  6'}</text>
    </g>)}
    <text x="443" y="28">AmpLink</text><text x="443" y="36">OUT</text><ControlJack x={443} y={57} label="amplink" />
    <Block x={484} y={23} n={6} color={green} /><Block x={484} y={56} n={6} color={orange} />
    <text x="509" y="16">CONTROL IN</text><text x="509" y="81">CONTROL OUT</text>
    <path d="M555 16H593L589 33H559Z" stroke={metal} strokeWidth="2" fill={ink} />
    <path d="M562 21h26M565 28h20" stroke="#e3c894" strokeWidth="2.5" strokeDasharray="2 4" />
    <text x="575" y="43">RS-232</text><Block x={581} y={56} n={3} color={green} /><text x="593" y="52">CC-16</text>
    <text x="703" y="37">NETWORK</text><Port x={703} y={57} /><Inlet x={840} y={17} />
  </g></Panel>;
}

// IC Realtime publishes the MX terminal drawing on page 4 of its datasheet;
// https://icr-eb-bucket.s3.amazonaws.com/storage/docs/datasheet/Dat_NVR-MX08POE-1U16MP1_D1.05.pdf#page=4
// The EG uses external DC and has neither the fan nor the MX alarm block.
function Recorder({ id, rear }: { id: string; rear: boolean }) {
  const mx = id.includes('mx08');
  const w = mx ? 777 : 539;
  const h = mx ? 99 : 84;
  const offset = mx ? 254 : 116;
  return <Panel shelf tall>
    <rect x="45" y="170" width="910" height="9" fill={edge} />
    <g transform={'translate(' + (1000-w)/2 + ' ' + (164-h) + ')'}>
      {[48,w-81].map(x => <rect key={x} x={x} y={h} width="33" height="6" fill={edge} />)}
      <rect width={w} height={h} rx={mx ? 2 : 6} fill={rear ? metal : '#222427'} stroke={edge} strokeWidth="2" />
      {!rear ? <g data-front={id}>
        {!mx && <><rect x="5" y="5" width={w-10} height={h-10} rx="5" fill="#3c3e41" stroke={ink} />
          {['HDD','NET','POWER'].map((label,i) => <g key={i} transform={'translate('+(418+i*42)+' 15)'}>
            <text y="1" fontSize="7" textAnchor="middle">{label}</text><rect x="-6" y="5" width="12" height="5" fill="#8e9eb0" />
          </g>)}</>}
        <g data-mark="ic-realtime" transform={'translate(' + (w/2) + ' ' + (h/2) + ') scale(' + (mx ? 1 : .65) + ')'}>
          <path d="M-52-17V17M-12-10A15 15 0 1 0-12 10" stroke={mx ? metal : '#d55e58'} strokeWidth="7" fill="none" />
          <text x="-24" y="5" fontSize="14" fontWeight="bold">REALTIME</text>
        </g>
        <Usb x={w-47} y={h-21} />
      </g> : <g data-rear={id} fill={ink} fontSize="7">
        {mx ? <>
          <g transform="translate(29 79) rotate(-90)"><Inlet x={0} y={0} /></g>
          <rect x="77" y="32" width="17" height="38" rx="3" />
          <circle cx="148" cy="49" r="40" fill={edge} stroke={ink} /><Mesh x={121} y={22} cols={6} rows={6} />
          <Block x={622} y={25} n={10} /><text x="629" y="19">ALARM IN / OUT</text>
        </> : <circle cx="98" cy="58" r="10" stroke={edge} strokeWidth="3" />}
        <g transform={'translate(' + offset + ' ' + (h-76) + ')'}>
          {repeat(8,i => <Port key={i} x={16+i%4*32} y={i<4 ? 20 : 50} flip={i<4} />)}
          <text x="55" y="4">PoE</text><Port x={149} y={50} flip /><text x="141" y="30">LAN</text>
          <path d="M186 44H221L218 60H189Z" fill="#4368a5" stroke={edge} strokeWidth="2" />
          <text x="197" y="37">VGA</text>
          {[21,51].map(y => <circle key={y} cx="252" cy={y} r="9" fill="#b63139" stroke={ink} strokeWidth="3" />)}
          <path d="M275 47H305V54L301 59H279L275 54Z" /><text x="280" y="41">HDMI</text><Usb x={318} y={47} />
        </g>
      </g>}
    </g>
  </Panel>;
}

// The CORE 1 kit ships with an opening and a removable blank. Do not show
// an installed controller for the accessory itself (installation guide, p. 1).
// https://docs.control4.com/docs/product/core-1-rack-mount-kit/dealer-installation-guide/english/latest/core-1-rack-mount-kit-installation-guide-rev-a.pdf
function CoreRack({ rear }: { rear: boolean }) {
  return <Panel shelf><g data-front={rear ? undefined : 'c4-core1-rmk'} data-rear={rear ? 'c4-core1-rmk' : undefined}>
    {rear ? <>
      <path d="M45 9H955M45 84H955" stroke={edge} strokeWidth="8" />
      <path d="M500 10V55" stroke={edge} strokeWidth="10" />
      {repeat(14,i => <rect key={i} x={72+i*63} y="72" width="34" height="9" rx="3" fill="none" stroke={edge} strokeWidth="4" />)}
    </> : <>
      <rect x="45" y="1" width="910" height="88" fill="#292e35" />
      <rect x="87" y="14" width="403" height="62" rx="1" fill={ink} stroke={edge} strokeWidth="2" />
      <rect x="515" y="14" width="403" height="62" rx="1" fill="#20242a" stroke={ink} strokeWidth="2" />
    </>}
  </g></Panel>;
}

// Rear placement follows the Control4 Controller Selection Guide, rev J.
// https://docs.control4.com/docs/product/ea-1/dealer-performance-comparison/english/latest/ca-1-automation-controller-performance-comparison-rev-j.pdf
function LiteRear() {
  return <svg width="100%" height="100%" viewBox="0 0 400 61" preserveAspectRatio="xMidYMax meet"
    aria-hidden="true" fontFamily="Arial, sans-serif" fill={metal} fontSize="6" data-rear="core-lite">
    <rect x="1" y="1" width="398" height="59" fill="#20242a" stroke={edge} rx="3" />
    <path d="M55 22a11 11 0 1 0 0 16a11 11 0 1 0 0-16Z" fill={ink} stroke={edge} strokeWidth="2" />
    {[46,64].map(x => <circle key={x} cx={x} cy="30" r="2" />)}
    <text x="109" y="16">IR OUT</text>
    {[106,126,146].map(x => <circle key={x} cx={x} cy="30" r="8" fill={ink} stroke={metal} />)}
    <g transform="translate(180 44) rotate(-90)"><Usb x={0} y={0} /></g>
    <path d="M230 32H262V39L258 44H234L230 39Z" fill={ink} stroke={metal} />
    <text x="236" y="53">HDMI</text><circle cx="278" cy="37" r="4" fill={ink} stroke={edge} />
    <text x="275" y="27">ID</text><Port x={346} y={33} flip />
  </svg>;
}
