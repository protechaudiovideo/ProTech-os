// Physical faces from the model-specific galleries in rack-audio-models.
// The lamps illustrate the layout, not the amplifier's current state.
import type { ReactNode } from 'react';
import { rackArtwork } from '@shared/rack-art';
import type { ArtDevice } from './EquipmentArt';
import { Panel, Port } from './RackPanelArt';

const each = (n: number, draw: (index: number) => ReactNode) => Array.from({ length: n }, (_, i) => draw(i));
const blue = '#518cff';

export function audioArt(device: ArtDevice, face: 'front' | 'rear') {
  const key = rackArtwork(device).artKey;
  if (!key) return;
  // Unreviewed connection faces fall through to the named backplate.
  if (face === 'rear') {
    const rear = (body: ReactNode, tall = false) => <Panel tall={tall}>
      <g data-rear={key} fontSize="8" textAnchor="middle">{body}</g>
    </Panel>;
    switch (key) {
      case 'ea-rsp-2d-200': return rear(<ResponseStereoRear />);
      case 'ea-rsp-8d-100': return rear(<ResponseRear zones={4} />, true);
      case 'ea-rsp-12d-100': return rear(<ResponseRear zones={6} />, true);
      case 'ea-rsp-16d-100': return rear(<ResponseRear zones={8} />, true);
      case 'ts-pamp4-125-v2': return rear(<TriadAmpRear zones={4} />);
      case 'ts-pamp8-125-v2': return rear(<TriadAmpRear zones={8} />);
      case 'ts-ams8-v2': return rear(<MatrixRear />);
      case 'ts-ams16': return rear(<MatrixRear large />, true);
      default: return;
    }
  }
  const rack = (body: ReactNode, tall = false) => <Panel tall={tall}><g data-front={key}>{body}</g></Panel>;
  const shelf = (body: ReactNode, tall = false) => {
    const half = device.width === 'half';
    return <svg aria-hidden="true" className="pointer-events-none block" width="100%" height="100%"
      viewBox={(half ? '0 0 450 ' : '-240 0 930 ') + (tall ? 180 : 90)} preserveAspectRatio="xMidYMax meet"
      fontFamily="Arial, sans-serif" fill="#d3d7df" data-front={key}>{body}</svg>;
  };
  switch (key) {
    case 'ea-rsp-2d-200': return rack(<Response channels={2} />);
    case 'ea-rsp-8d-100': return rack(<Response channels={8} />, true);
    case 'ea-rsp-12d-100': return rack(<Response channels={12} />, true);
    case 'ea-rsp-16d-100': return rack(<Response channels={16} />, true);
    case 'ea-amp-hyb-2d-1000': return rack(<Hybrid />);
    case 'ea-com-dsp-8-4': return rack(<>
      <Episode pro />
      <text x="940" y="81" textAnchor="end" fontSize="8">EA-COM-DSP-8-4</text>
    </>);
    case 'ea-mini-5-1d-200': return shelf(<MiniReceiver />);
    case 'ea-300-lynk': return shelf(<Lynk />);
    case 'ts-pamp4-125-v2': return rack(<TriadAmp zones={4} />);
    case 'ts-pamp8-125-v2': return rack(<TriadAmp zones={8} />);
    case 'ts-ams8-v2': return rack(<TriadMatrix />);
    case 'ts-ams16': return rack(<TriadMatrix large />, true);
    case 'ts-sa1-200': return shelf(<Ryff />, true);
    case 'dsp-2-750-mkiii': return rack(<Sonance />, true);
    case 'au-m3': return rack(<Autonomic model="M3" />);
    case 'ma4': return rack(<Autonomic model="MA4" />, true);
    case 'au-amb-1': return shelf(<Autonomic model="AMB" />);
    case 'au-mms-1e': return shelf(<MusicStreamer />);
  }
}

function Power({ x, y, light = false }: { x: number; y: number; light?: boolean }) {
  return <g transform={`translate(${x} ${y})`}>
    <circle r="11" fill={light ? '#c5cbd2' : '#0a0b0f'} stroke="#52565c" strokeWidth="2" />
    <path d="M-3 -5a6 6 0 1 0 6 0M0 -7V0" stroke={light ? '#3174c3' : blue} strokeWidth="2" fill="none" />
  </g>;
}

function Episode({ transform = 'translate(69 24)', pro = false }: { transform?: string; pro?: boolean }) {
  return <g data-mark="episode" transform={transform}>
    <path d="M0 1Q6-15 13 0T26-1" fill="none" stroke="#ef4549" strokeWidth="3" />
    <text x="34" y="4" fontSize="13" letterSpacing="1.8">episode</text>
    {pro && <text x="92" y="14" fontSize="7" textAnchor="end">PRO AUDIO</text>}
    <path d="M0 25h91" stroke={blue} strokeWidth="4" />
  </g>;
}

function Response({ channels }: { channels: number }) {
  const small = channels === 2;
  return <>
    <rect x="46" y="3" width="908" height={small ? 84 : 174} fill="#0d1015" />
    <Episode transform={small ? 'translate(79 24)' : 'translate(66 47)'} />
    {each(channels, i => <g key={i} data-channel={i + 1}
      transform={`translate(${828 - (channels - 1 - i) * (small ? 43 : 22)} ${small ? 25 : 47})`}>
      <circle r="3.6" fill={blue} />
      <text textAnchor="middle" fontSize="8" y="13">{i + 1}</text>
    </g>)}
    <Power x={890} y={small ? 45 : 90} />
    <text fontSize="9" textAnchor="middle" x="890" y={small ? 76 : 151}>EA-RSP-{channels}D-{small ? 200 : 100}</text>
  </>;
}

function Hybrid() {
  return <>
    <Episode />
    <rect x="392" y="32" width="127" height="27" rx="2" fill="#273eb0" stroke="#181a22" strokeWidth="3" />
    <path d="M400 40h46M462 40h34M400 50h27M445 50h64" stroke="#809bf1" strokeWidth="3" strokeDasharray="5 2" />
    {[362, 548].map(x => <g key={x} transform={`translate(${x} 19)`}>
      {each(5, i => <circle key={i} cy={i * 13} r="3" fill={i < 2 ? '#414959' : blue} />)}
    </g>)}
    {['CH.SEL', 'MENU', 'BACK'].map((s, i) => <g key={s} transform={`translate(612 ${19 + i * 25})`}>
      <rect x="-13" y="-6" rx="4" width="26" height="12" fill="#07080b" stroke="#62666c" />
      <text textAnchor="middle" y="2.5" fontSize="6">{s}</text>
    </g>)}
    <circle cx="676" cy="45" r="23" fill="#121418" stroke="#080a0c" strokeWidth="4" />
    <Power x={893} y={45} />
    <text x="893" y="77" textAnchor="middle" fontSize="8">EA-AMP-HYB-2D-1000</text>
  </>;
}

function MiniReceiver() {
  return <g transform="translate(-50 15)">
    <rect x="1" y="1" width="548" height="73" rx="3" fill="#101216" stroke="#444850" strokeWidth="3" />
    <Episode transform="translate(20 19) scale(.97)" />
    {['FL', 'FR', 'C', 'SUR', 'SUB', 'DOLBY', 'DTS'].map((s, i) => <g key={s} transform={`translate(${262 + 26 * i} 25)`}>
      <circle r="3.5" fill={blue} /><text textAnchor="middle" y="11" fontSize="7">{s}</text>
      <circle cy="21" r="3.5" fill={blue} />
      <text textAnchor="middle" y="32" fontSize="6">{['AUX', 'OPTICAL', 'HDMI 1', 'HDMI 2', 'HDMI 3', 'ARC', 'BT'][i]}</text>
    </g>)}
    <Power x={476} y={34} />
    <text x="476" y="65" fontSize="8" textAnchor="middle">EA-MINI-5.1D-200</text>
  </g>;
}

function Lynk() {
  return <g transform="translate(128 28)">
    <rect x="2" y="2" width="190" height="56" rx="4" fill="#0c1013" stroke="#42464d" strokeWidth="3" />
    <Episode transform="translate(15 16) scale(.58)" />
    <circle cx="145" cy="30" r="11" fill="#1a1d22" stroke="#4a5057" strokeWidth="2" />
    <path d="M139 30h12M145 24v12" stroke="#ecf1f6" strokeWidth="2" />
    <text fontSize="6" x="145" y="51" textAnchor="middle">EA-300-LYNK</text>
  </g>;
}

function Triad({ symbol = false }: { symbol?: boolean }) {
  return <g data-mark="triad" fill="#969aa8">
    {!symbol && <text x="-90" y="20" fontSize="23" letterSpacing="4">TRIAD</text>}
    <path fillRule="evenodd" d="M0 22L13 0L26 22ZM7 11h12l-6 10Z" />
  </g>;
}

function TriadAmp({ zones }: { zones: number }) {
  return <>
    <rect x="45" y="2" width="910" height="86" fill="#101015" />
    <path d="M45 2h173l49 86H45Z" fill="#45424b" />
    <g transform="translate(166 34)"><Triad /></g>
    <text x="294" y="49" fontSize="11">PAMP{zones}-125 <tspan fontWeight="bold">AMPLIFIER</tspan></text>
    {each(zones + 1, i => <g key={i} transform={`translate(${i === zones ? 912 : 853 - (zones - 1 - i) * 21} 44)`}>
      <path d="M0-9V0" stroke={blue} strokeWidth="4" />
      <text y="15" fontSize="8" textAnchor="middle">{i === zones ? 'PWR' : i + 1}</text>
    </g>)}
  </>;
}

function TriadMatrix({ large = false }: { large?: boolean }) {
  return <>
    <rect x="45" y="2" width="910" height={large ? 176 : 86} fill="#101015" />
    <g transform="translate(166 34)"><Triad /></g>
    <text x="911" y={large ? 165 : 76} fontSize="11" textAnchor="end" fill="#a1a4ae">
      AMS{large ? '16' : '8-V2'} AUDIO MATRIX
    </text>
  </>;
}

function Ryff() {
  return <g transform="translate(23 37)">
    <rect x="2" y="2" rx="10" width="400" height="137" fill="#2b2d31" stroke="#141517" strokeWidth="4" />
    <g transform="translate(32 62)"><Triad symbol /></g>
    <circle cx="264" cy="70" r="12" stroke={blue} strokeWidth="2" fill="#141518" />
    <path d="M259 66l6 4-6 4ZM267 66v8M270 66v8" fill={blue} stroke={blue} />
    <circle cx="332" cy="70" r="35" fill="#1f2126" stroke="#090c0e" strokeWidth="4" />
  </g>;
}

function Sonance() {
  return <>
    <rect x="45" y="2" width="910" height="176" fill="#353231" />
    {[89, 187, 311, 607, 707, 829].map((x, i) => {
      const width = i === 1 || i === 4 ? 106 : 82;
      return <g key={x} transform={`translate(${x} 19)`}>
        <rect width={width} height="142" rx="6" stroke="#0b0d10" strokeWidth="2" fill="#161719" />
        {each(13, j => <path key={j} d={`M6 ${11 + j * 10}h${width - 12}`} stroke="#292a2d" strokeWidth="4" strokeDasharray="3 4" />)}
      </g>;
    })}
    <g data-mark="sonance" transform="translate(500 89)">
      <rect x="-20" y="-18" width="40" height="36" rx="7" fill="#0d1014" />
      <path d="M-12 13 0-11 12 13" fill="none" stroke="#e4efff" strokeWidth="4" strokeLinejoin="round" />
      <text fontSize="9" y="32" textAnchor="middle">DSP 2-750 MKIII</text>
      {[-43, 43].map(x => <circle key={x} cx={x} r="3" fill="#e4ba7e" />)}
    </g>
  </>;
}

function Autonomic({ model }: { model: 'M3' | 'MA4' | 'AMB' }) {
  const bridge = model === 'AMB';
  const tall = model === 'MA4';
  return <>
    {bridge && <rect x="84" y="2" rx="6" width="282" height="86" fill="#15191d" stroke="#41454d" strokeWidth="2" />}
    <g transform={bridge ? 'translate(130 38)' : `translate(125 ${tall ? 90 : 45}) scale(1.7)`}>
      <Power x={0} y={0} light />
    </g>
    <g data-mark="autonomic" transform={`translate(${bridge ? 340 : 925} ${tall ? 74 : 27})`} textAnchor="end">
      <circle cx="-103" cy="-5" r="7" fill="none" stroke="#c2c6ce" strokeWidth="2" />
      <path d="M-108-5l3-3 4 6 3-3" stroke="#c2c6ce" fill="none" />
      <text fontSize="14" fontWeight="bold">AUTONOMIC</text>
      <text y="13" fontSize="11" letterSpacing="2">{model}</text>
      <text y="39" fontSize="6" letterSpacing=".9">
        {bridge ? 'ADVANCED MUSIC BRIDGE' : tall ? 'STREAMING AMPLIFIER' : 'DIGITAL MUSIC SERVER'}
      </text>
    </g>
  </>;
}

function MusicStreamer() {
  return <g transform="translate(70 19)">
    <rect x="1" y="1" width="308" height="68" rx="4" fill="#303238" stroke="#15181c" strokeWidth="2" />
    <path d="M2 9h306" stroke="#101115" strokeWidth="13" />
    <text data-mark="autonomic" x="14" y="34" fontSize="13" fontWeight="bold">AUTONOMIC</text>
    <circle cx="51" cy="49" r="2" fill="#08090d" />
    <circle cx="271" cy="38" r="2" fill="#08090d" />
    <text x="296" y="58" fontSize="14" textAnchor="end">MMS-1e</text>
  </g>;
}

function Inlet({ x, y, vertical = false }: { x: number; y: number; vertical?: boolean }) {
  return <g transform={`translate(${x} ${y}) rotate(${vertical ? 90 : 0})`}>
    <rect x="-33" y="-24" width="66" height="48" fill="#131518" stroke="#505459" strokeWidth="2" rx="3" />
    <path d="M-25 17V-7L-15-17H15L25-7V17Z" fill="#050609" stroke="#35373d" strokeWidth="2" />
    <path d="M-13 -2v12M13 -2v12M0 -11v12" stroke="#aeb1b8" strokeWidth="4" />
  </g>;
}

function Rca({ x, y, color }: { x: number; y: number; color: string }) {
  return <g data-jack="rca" transform={`translate(${x} ${y})`}>
    <circle r="10" fill={color} stroke="#c5a878" strokeWidth="2.5" />
    <circle r="5" fill="#0b0d0f" />
  </g>;
}

function Stereo({ x, y }: { x: number; y: number }) {
  return <>
    <Rca x={x} y={y} color="#e2e5e9" />
    <Rca x={x} y={y + 29} color="#d54241" />
  </>;
}

function SpeakerBlock({ x, y }: { x: number; y: number }) {
  return <g data-speaker-block="" transform={`translate(${x} ${y})`}>
    <rect width="38" height="24" rx="2" fill="#111317" stroke="#656970" />
    {each(4, i => <g key={i} transform={`translate(${5.5 + i * 9} 7)`}>
      <circle r="3" fill="#a0a4ab" />
      <path d="M-2 -2l4 4" stroke="#151519" />
      <rect x="-3" y="6" width="6" height="9" fill="#030407" stroke="#43484f" />
    </g>)}
  </g>;
}

function ResponseControl({ compact = false }: { compact?: boolean }) {
  return <g transform={compact ? 'translate(632 7)' : 'translate(724 17)'}>
    <circle cx="0" cy="13" r="4" fill="#c8c779" />
    <rect x="-5" y="34" width="10" height="18" fill="#0b0d10" stroke="#575a60" />
    {['IR', 'TRIG'].map((label, i) => <g key={label} transform={`translate(${35 + 36 * i} 0)`}>
      <circle cy="15" r="7" fill="#090b0d" stroke={i ? '#4b5054' : '#dbf987'} strokeWidth="4" />
      <circle cy="49" r="7" fill="#090b0d" stroke={i ? '#4b5054' : '#80cef5'} strokeWidth="4" />
      <text y="34">{label}</text>
    </g>)}
    <circle cx="113" cy="14" r="6" fill="#0b0c0e" stroke="#63666c" />
    <Port x={113} y={49} />
    <text x="113" y="73">NETWORK</text>
  </g>;
}

function ResponseStereoRear() {
  return <>
    <g transform="translate(228 0)">
      <Stereo x={0} y={28} /><Stereo x={35} y={28} />
      <Rca x={70} y={57} color="#22252a" />
      <text y="79">IN</text><text x="35" y="79">OUT</text><text x="70" y="79">SUB OUT</text>
      {['L+', 'L−', 'R−', 'R+'].map((s, i) => <g key={s} transform={`translate(${115 + i * 48} 0)`}>
        <circle cy="52" r="19" fill={i === 0 || i === 3 ? '#ba3230' : '#111214'} stroke="#050608" strokeWidth="2" />
        <circle cy="52" r="8" fill="#0d0c09" stroke="#caab76" strokeWidth="5" />
        <text y="81">{s}</text>
      </g>)}
      <text x="187" y="25">BRIDGE</text>
    </g>
    <ResponseControl compact />
    <rect x="783" y="10" width="58" height="21" rx="4" fill="#101115" stroke="#505359" />
    <text x="812" y="23">O　 I</text>
    <g transform="translate(812 58) scale(.86)"><Inlet x={0} y={0} /></g>
  </>;
}

function ResponseRear({ zones }: { zones: 4 | 6 | 8 }) {
  const left = zones === 6 ? 202 : 73;
  return <>
    <text x={73 + 31 * zones} y="20">SOURCE INPUTS</text>
    {each(zones * 2, i => <g key={i} transform={`translate(${88 + 31 * i} 0)`}>
      <Stereo x={0} y={38} />
      <text y="86">{i % 2 ? 'OUT' : 'IN'} {1 + Math.floor(i / 2)}</text>
    </g>)}
    <text x={569 + zones * 8} y="20">SUBWOOFER OUTPUTS</text>
    {each(zones, i => <Rca key={i} x={585 + 32 * Math.floor(i / 2)} y={38 + 29 * (i % 2)} color="#151515" />)}
    <path d={`M${left} 99h${zones * 97}`} stroke="#afb4ba" strokeWidth="5" />
    {each(zones, i => <g key={i} transform={`translate(${left + 48 + i * 97} 0)`}>
      <text y="117">OUTPUT {i + 1}</text>
      <g transform="translate(-24 127) scale(1.25)"><SpeakerBlock x={0} y={0} /></g>
    </g>)}
    <ResponseControl />
    <rect x="876" y="19" width="58" height="25" rx="4" fill="#101115" stroke="#55595e" />
    <text x="905" y="35">O　 I</text>
    <circle cx="905" cy="70" r="14" fill="#323538" stroke="#08090d" strokeWidth="3" />
    <path d="M896 70h18" stroke="#0c0f13" strokeWidth="3" />
    <Inlet x={905} y={132} />
  </>;
}

function TriadAmpRear({ zones }: { zones: 4 | 8 }) {
  const columns = zones / 2;
  return <>
    <Inlet x={112} y={45} />
    <rect x="152" y="21" width="30" height="48" rx="3" fill="#08090b" stroke="#696b70" />
    <text x="167" y="36">I</text><text x="167" y="59">O</text>
    {[28, 59].map(y => <circle key={y} cx="227" cy={y} r="7" fill="#08090c" stroke="#616367" strokeWidth="2" />)}
    <text x="227" y="47">12V</text>
    {each(zones + 1, i => <g key={i} transform={`translate(${268 + i * 46} 0)`}>
      <Stereo x={0} y={31} />
      <text y="15">{i ? i : 'GLOBAL OUT'}</text>
      {i > 0 && <circle cx="-21" cy="48" r="6" fill="#08090d" stroke="#aeafb2" strokeWidth="2" />}
    </g>)}
    {[25, 63].map(y => <path key={y} d={`M675 ${y}h${zones * 5}`} stroke="#d6d7da" strokeDasharray="3 2" strokeWidth="13" />)}
    <rect x="719" y="35" width="25" height="18" fill="#0a0c0e" stroke="#a5a9ae" />
    <text x={760 + columns * 22} y="13">ZONE OUTPUTS</text>
    {each(zones, i => <SpeakerBlock key={i} x={763 + (i % columns) * 44}
      y={i < columns ? 20 : 52} />)}
  </>;
}

function MatrixRear({ large = false }: { large?: boolean }) {
  const zones = large ? 16 : 8;
  const left = large ? 241 : 322;
  const digital = large ? 707 : 564;
  const outputs = large ? 475 : 705;
  return <>
    <Inlet x={110} y={large ? 84 : 51} vertical={large} />
    <Port x={large ? 173 : 219} y={large ? 133 : 49} />
    <g transform={large ? 'translate(174 49)' : 'translate(267 30)'}>
      {each(large ? 3 : 2, i => <circle key={i} cy={i * 24} r="6" fill="#08090c" stroke="#6d7279" strokeWidth="2" />)}
    </g>
    {each(zones, i => <g key={i}>
      <Stereo x={left + 29 * i} y={31} />
      <Stereo x={outputs + 29 * i} y={large ? 123 : 31} />
    </g>)}
    {each(zones / 2, i => <g key={i} transform={`translate(${digital + (large ? 30 : 35) * i} 0)`}>
      <Rca x={0} y={29} color="#cc742d" />
      <rect x="-9" y="48" width="18" height="20" fill="#8c8e90" stroke="#0d1013" strokeWidth="3" />
    </g>)}
    <text x={left + (zones - 1) * 14.5} y="82">ANALOG INPUTS</text>
    <text x={digital + (large ? 104 : 52)} y="82">DIGITAL INPUTS</text>
    <text x={outputs + (zones - 1) * 14.5} y={large ? 173 : 82}>ANALOG OUTPUTS</text>
  </>;
}
