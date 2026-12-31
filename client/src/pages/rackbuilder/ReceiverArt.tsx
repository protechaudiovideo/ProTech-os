// Flat elevations from the front/back images in rack-receiver-models. Controls,
// major connector banks and footprints are visual guides, not a cable schedule.
import { useId, type ReactNode } from 'react';
import { rackArtwork } from '@shared/rack-art';
import { DenonMark } from './DenonMark';
import type { ArtDevice } from './EquipmentArt';
import { Port } from './RackPanelArt';

const ink = '#090b0e', edge = '#4a505a', shell = '#22252b', silver = '#c6c7ca', gold = '#e1c18e';
const each = (count: number, fn: (i: number) => ReactNode) => Array.from({ length: count }, (_, i) => fn(i));

const receivers = {
  'avr-x3900h': { viewHeight: 385, inputs: 6, outputs: 3, terminals: 11 },
  'avr-x6800h': { viewHeight: 385, inputs: 7, outputs: 3, terminals: 13 },
  'cinema-50': { viewHeight: 374, inputs: 6, outputs: 3, terminals: 11 },
  'stereo-70s': { viewHeight: 247, inputs: 6, outputs: 1, terminals: 4 },
  'av-20': { viewHeight: 431, inputs: 7, outputs: 3, terminals: 0 },
  'av-30': { viewHeight: 431, inputs: 7, outputs: 3, terminals: 0 },
};
type Model = keyof typeof receivers;

export function receiverArt(device: ArtDevice, face: 'front' | 'rear') {
  const key = rackArtwork(device).artKey;
  if (!key) return;
  const rear = face === 'rear';
  const tag = rear ? { 'data-rear': key } : { 'data-front': key };
  const common = {
    ...tag, width: '100%', height: '100%', preserveAspectRatio: 'xMidYMax meet',
    fontFamily: 'Arial, sans-serif', fill: silver, 'aria-hidden': true, textAnchor: 'middle' as const,
  };
  if (key === 'g5s' || key === 'nuc13anhi5' || key === 'heos-link-hs2') {
    const width = device.width === 'full' ? 930 : 450;
    return <svg {...common} viewBox={[-width/2, -180, width, 180].join(' ')}>
      {key === 'heos-link-hs2' ? <Heos rear={rear} /> : <Mini rear={rear} nuc={key === 'nuc13anhi5'} />}
    </svg>;
  }
  if (!Object.hasOwn(receivers, key)) return;
  const model = key as Model;
  const body = receivers[model].viewHeight - 32;
  return <svg {...common} viewBox={'0 0 1000 ' + (body + 32)} fontSize="10">
    {[74, 792].map(x => <rect key={x} x={x} y={body} width="134" height="30" rx="6" fill="#15171b" stroke={edge} strokeWidth="2" />)}
    <rect x="2" y="2" width="996" height={body-3} rx="12" fill={shell} stroke={edge} strokeWidth="4" />
    {rear ? <Back model={model} h={body} /> : key.startsWith('avr-') ?
      <Denon large={key === 'avr-x6800h'} /> : <Marantz model={model} h={body} />}
  </svg>;
}

function Knob({ x, y, r }: { x: number; y: number; r: number }) {
  return <g transform={`translate(${x} ${y})`}>
    <circle r={r} fill={ink} stroke="#111317" strokeWidth="4" />
    <circle r={r * .87} fill="#32363e" stroke="#646971" strokeWidth="2" />
  </g>;
}

function Denon({ large }: { large: boolean }) {
  return <g fill={gold}>
    <DenonMark x={65} y={20} width={78} fill={gold} />
    <Knob x={120} y={121} r={61} /><Knob x={880} y={121} r={74} />
    <text x="120" y="218">SOURCE SELECT</text><text x="880" y="218">MASTER VOLUME</text>
    <circle cx="120" cy="247" r="4" fill="#dff6ff" />
    <Knob x={120} y={301} r={16} />
    <path d="M116 295a7 7 0 1 0 8 0M120 291v9" stroke={gold} strokeWidth="2" fill="none" />
    <rect x="228" y="55" width="544" height="129" fill={ink} rx="3" />
    <g fill="#a6d9ee" fontFamily="monospace" fontSize="23">
      <text x={large ? 500 : 393} y="124">Dolby Atmos</text>
      <text x={large ? 500 : 624} y={large ? 97 : 124}>Blu-ray</text>
    </g>
    <path d="M228 56V347H772V56M228 184H772" stroke={edge} strokeWidth="3" fill="none" />
    {!large && <>
      {each(10, i => <rect key={i} x={230+i*54} y="167" width="52" height="16" fill="#827969" />)}
      <text x="500" y="205" letterSpacing="2">ZONE 2　 SOURCE　 DIMMER　 STATUS　 QUICK SELECT 1　 2　 3　 4</text>
      <circle cx="282" cy="299" r="12" fill={ink} stroke={gold} strokeWidth="3" />
      <circle cx="339" cy="299" r="7" fill={ink} stroke={silver} strokeWidth="2" />
      <Usb x={719} y={299} />
      <text x="282" y="274">PHONES</text><text x="339" y="274">SETUP MIC</text>
    </>}
    <text x="880" y="307" fontSize="15">IN•Command</text>
    <text x="880" y="330">AVR-{large ? 'X6800H' : 'X3900H'}</text>
  </g>;
}

function Marantz({ model, h }: { model: Model; h: number }) {
  const pattern = useId();
  const slim = model === 'stereo-70s';
  const y = slim ? 91 : Math.round(h * .32);
  return <>
    <defs><pattern id={pattern} width="22" height="22" patternUnits="userSpaceOnUse">
      <path d="M11 0L22 11L11 22L0 11Z" stroke="#3a3e45" strokeWidth="2" fill="#17191d" />
    </pattern></defs>
    <rect x="4" y="4" width="992" height={h-8} rx="14" fill={`url(#${pattern})`} />
    <rect x="135" y="1" width="730" height={h-1} rx="4" fill="#202227" stroke={edge} strokeWidth="2" />
    <text x="500" y={slim ? 25 : 36} fill={gold} fontWeight="bold" fontFamily="Georgia, serif" fontSize="22" letterSpacing="2">marantz</text>
    <text x="190" y="27">{model.toUpperCase().replace('-', ' ')}</text>
    <text x="798" y="27">{receivers[model].terminals ? 'AV RECEIVER' : 'AV PRE TUNER'}</text>
    <Knob x={78} y={h/2} r={15} /><circle cx="922" cy={h/2} r="11" fill={ink} stroke={silver} strokeWidth="3" />
    <circle cx="500" cy={y} r="53" stroke="#868888" strokeWidth="4" fill={ink} />
    <text x="500" y={y+7} fill="#f5f5f0" fontSize="20" fontFamily="monospace">40.0</text>
    <Knob x={210} y={slim ? 158 : y} r={slim ? 36 : 56} />
    <Knob x={790} y={slim ? 158 : y} r={slim ? 36 : 56} />
    {slim ? [321, 410, 590, 679].map(x => <Knob x={x} y={160} r={22} key={x} />) :
      <path d={`M137 ${h*.54}h726`} stroke={ink} strokeWidth="4" />}
  </>;
}

function Hdmi({ x, y }: { x: number; y: number }) {
  return <g transform={`translate(${x} ${y})`} data-jack="hdmi">
    <path d="M-18 -8H18V3L13 9H-13L-18 3Z" fill={ink} stroke={silver} strokeWidth="2" />
    <path d="M-13 0h26" stroke={gold} strokeWidth="3" strokeDasharray="1 1" />
  </g>;
}

function Usb({ x, y }: { x: number; y: number }) {
  return <g transform={`translate(${x} ${y})`}>
    <rect x="-16" y="-7" width="32" height="14" fill={ink} stroke="#919aa4" strokeWidth="2" />
    <path d="M-13 2h26" stroke="#4575bb" strokeWidth="5" />
  </g>;
}

function Ring({ x, y, color = silver }: { x: number; y: number; color?: string }) {
  return <circle cx={x} cy={y} r="10" fill={ink} stroke={color} strokeWidth="5" />;
}

function Balanced({ x, y }: { x: number; y: number }) {
  return <g transform={`translate(${x} ${y})`}>
    <circle r="23" fill={ink} stroke={edge} strokeWidth="3" />
    <path d="M-10 -5h1M9 -5h1M0 10h1" stroke={gold} strokeWidth="6" strokeLinecap="round" />
  </g>;
}

function Back({ model, h }: { model: Model; h: number }) {
  const { inputs, outputs, terminals } = receivers[model];
  const copper = model === 'av-20', slim = model === 'stereo-70s', large = model === 'avr-x6800h';
  const preamp = !terminals;
  const left = slim ? 377 : large || preamp ? 269 : 350;
  const cols = slim ? 3 : large || copper || model === 'avr-x3900h' ? 6 : 5;
  const analogX = copper ? 280 : preamp || large ? 216 : 132;
  const bankY = preamp && !copper ? 128 : h * .5;
  const finish = copper ? '#bc7956' : '#a6acb1';
  return <>
    {[45, 955].map(x => <Ring key={x} x={x} y={28} color={gold} />)}
    <Port x={left-94} y={54} />
    <g transform={`translate(${left-46} 54) rotate(90)`}><Usb x={0} y={0} /></g>
    {[0,1].map(i => <Ring key={i} x={left < 300 ? 51+32*i : 100+32*i} y={54} color={i ? '#ca7539' : silver} />)}
    {(slim ? [1] : [0, 1]).map(i => <rect key={i} x={left-164+24*i} y="43" width="19" height="20" fill={ink} stroke={edge} strokeWidth="2" />)}
    {(large || preamp) && ['#dfc75d','#dfc75d','#79b389','#6d93cf','#bf574b'].map((color, i) =>
      <Ring key={i} x={807+i*30} y={54} color={color} />)}
    {each(inputs+outputs, i => <g key={i} transform={`translate(${left+i*53} 0)`}>
      <rect x="-26" y="19" width="52" height="55" fill={i === inputs ? '#dedfde' : ink} stroke={finish} />
      <text y="34" fill={i === inputs ? ink : silver}>{i < inputs ? 'HDMI ' + (i+1) : 'OUT ' + (i-inputs+1)}</text>
      <Hdmi x={0} y={55} />
    </g>)}
    <g transform={`translate(${slim ? 866 : 920} ${h*.48})`}>
      <rect x="-25" y="-34" width="50" height="68" rx="10" fill={ink} stroke={edge} strokeWidth="3" />
      <path d="M-6 -13H9M-6 13H9" stroke={silver} strokeWidth="5" />
      <text y="-41">AC IN</text>
    </g>
    {each(cols, i => <g key={i}>
      <Ring x={analogX+i*32} y={bankY} />
      <Ring x={analogX+i*32} y={bankY+32} color="#c3423c" />
    </g>)}
    <rect x="28" y={h*.42} width="55" height="69" rx="3" fill="#141517" stroke={finish} />
    <Ring x={55} y={h*.42+17} color={gold} />
    <path d={`M37 ${h*.42+49}h36`} stroke={edge} strokeWidth="22" strokeDasharray="16 4" />
    {each(slim ? 2 : copper ? 2 : large ? 9 : 8, i => <g key={i}>
      <Ring x={(slim ? 250 : copper ? 490 : 412)+i*35} y={h*.50} color={i < 2 ? '#8a8f98' : silver} />
      <Ring x={(slim ? 250 : copper ? 490 : 412)+i*35} y={h*.50+32} color={i < 2 ? '#8a8f98' : '#b03b33'} />
    </g>)}
    {!slim && <g transform={`translate(${preamp && !copper ? 209 : 211} ${preamp && !copper ? 250 : bankY-42})`}>
      <rect x="-107" y="-20" width="217" height="40" fill="#393b41" stroke={finish} />
      <path d="M-33 -12h66l-5 24h-56Z" fill={ink} stroke={silver} strokeWidth="2" />
      <path d="M-22 -5h44M-17 5h35" stroke={gold} strokeWidth="4" strokeDasharray="4 6" />
      {[-83,-53,54,84].map(x => <circle key={x} cx={x} r="8" fill={ink} stroke={silver} strokeWidth="2" />)}
    </g>}
    {terminals ? each(terminals, i => {
      const width = slim ? 88 : 962 / terminals;
      return <g key={i} transform={`translate(${(slim ? 454 : 19)+width*i} ${h-60})`} data-terminal={i+1}>
        <rect width={width-2} height="54" y="-28" fill={i%2 ? finish : '#858990'} />
        <rect width={width-2} height="9" y="-35" fill={['#f0e8e0','#b73d38','#39834f','#497bb4','#967ab6','#bda173'][Math.floor(i/2)] ?? silver} />
        <Ring x={width*.25} y={0} color="#b33636" /><Ring x={width*.75} y={0} color="#26272b" />
      </g>;
    }) : <>
      <rect x="65" y={h-93} width="870" height="83" fill={finish} />
      {each(15, i => <Balanced key={i} x={92+i*58} y={h-51} />)}
      {copper && <>
        {each(15, i => <Ring key={i} x={92+i*58} y={h-115} color={gold} />)}
        {each(4, i => <Ring key={i} x={609+i*54} y={bankY-46} color={gold} />)}
        <Balanced x={157} y={bankY} /><Balanced x={216} y={bankY} />
        {each(4, i => <Balanced key={i} x={609+i*54} y={h*.51} />)}
      </>}
    </>}
  </>;
}

function Heos({ rear }: { rear: boolean }) {
  return <g transform="translate(-159 -152)">
    <path d="M25 145h34M259 145h34" stroke="#333941" strokeWidth="13" />
    <rect x="1" y="1" width="316" height="142" rx="10" fill={shell} stroke={edge} strokeWidth="3" />
    {rear ? <>
      <rect x="22" y="15" width="274" height="112" rx="7" fill="#17191d" stroke={edge} />
      <rect x="33" y="82" width="48" height="22" rx="11" fill={ink} stroke={silver} strokeWidth="2" />
      <circle cx="45" cy="93" r="3" /><circle cx="68" cy="93" r="3" />
      {[78, 100].map(x => <circle key={x} cx={x} cy="45" r="7" fill={ink} stroke={edge} strokeWidth="3" />)}
      <Ring x={125} y={45} color="#ee873a" />
      {[157, 187].map(x => <rect key={x} x={x-11} y="34" width="22" height="22" fill={ink} stroke={edge} strokeWidth="2" />)}
      <g transform="translate(214 45) rotate(90)"><Usb x={0} y={0} /></g>
      <Port x={253} y={45} flip />
      {each(5, i => <Ring key={i} x={100+i*30} y={93} color={i === 2 ? '#787e8a' : i%3 ? silver : '#c73f41'} />)}
      <circle cx="250" cy="100" r="6" fill={ink} /><circle cx="277" cy="98" r="4" />
    </> : <>
      <path d="M3 49Q85 75 315 100V136Q315 142 305 142H13Q3 142 3 136Z" fill="#777b82" />
      <path d="M130 140h58" stroke="#6ec2ff" strokeWidth="5" />
    </>}
  </g>;
}

function Mini({ rear, nuc }: { rear: boolean; nuc: boolean }) {
  const w = nuc ? 240 : 150, h = nuc ? 110 : 92;
  return <g transform={`translate(${-w/2} ${-h})`}>
    <rect x="1" y="1" width={w-2} height={h-2} rx="6" fill={nuc ? '#30333a' : '#a4a8b3'} stroke={edge} strokeWidth="2" />
    <rect x="1" y="1" width={w-2} height={nuc ? 7 : 25} fill={shell} rx="3" />
    {rear ? <>
      <path d={nuc ? 'M35 22H211' : 'M16 14H134'} stroke={ink} strokeWidth="18" strokeDasharray={nuc ? '8 5' : '3 2'} />
      <Port x={nuc ? 112 : 81} y={nuc ? 53 : 69} flip />
      <Hdmi x={nuc ? 73 : 81} y={nuc ? 61 : 42} />
      <Hdmi x={nuc ? 194 : 127} y={nuc ? 61 : 42} />
      <Usb x={nuc ? 151 : 127} y={nuc ? 61 : 72} />
      {nuc && <>
        <Usb x={151} y={43} />
        <rect x="51" y="79" width="140" height="22" rx="10" fill={shell} stroke={ink} />
      </>}
      {(nuc ? [73,194] : [33]).map(x => <rect key={x} x={x-10} y="37" width="20" height="8" rx="4" fill={ink} stroke={silver} />)}
      <circle cx={nuc ? 35 : 33} cy={nuc ? 58 : 68} r="7" fill={ink} stroke={edge} strokeWidth="2" />
    </> : <>
      <Usb x={nuc ? 88 : 70} y={53} /><Usb x={nuc ? 128 : 114} y={53} />
      {nuc && <circle cx="162" cy="53" r="6" fill={ink} />}
      <g transform={nuc ? 'translate(196 52)' : 'translate(31 48)'}>
        <rect x="-11" y="-11" width="22" height="22" rx={nuc ? 2 : 11} fill={nuc ? shell : '#aff043'} stroke={edge} />
        <path d="M-3 -5a6 6 0 1 0 6 0M0 -7V0" fill="none" stroke="#f6f9fc" strokeWidth="2" />
      </g>
    </>}
  </g>;
}
