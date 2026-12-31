import { rackArtwork } from '@shared/rack-art';
import type { ArtDevice } from './EquipmentArt';
import { Panel, Port } from './RackPanelArt';

export function interfaceArt(device: ArtDevice, face: 'front' | 'rear') {
  const key = rackArtwork(device).artKey;
  const rear = face === 'rear';
  const tag = rear ? { 'data-rear': key } : { 'data-front': key };
  if (key === 'rb-ul4') return <Panel wrap><g {...tag}><Converter rear={rear} /></g></Panel>;
  if (key !== 'mrx-5' && key !== 'mc-rx1' && key !== 'mc-tx1') return;
  const tx = key === 'mc-tx1';
  return <svg {...tag} aria-hidden="true" width="100%" height="100%"
    viewBox={key === 'mrx-5' ? '0 0 390 77' : '0 0 402 60'}
    preserveAspectRatio="xMidYMax meet" fontFamily="Arial, sans-serif" fill="#ecedef"
    className="pointer-events-none block">
    {key === 'mrx-5' ? <Controller rear={rear} /> : <MaxColor tx={tx} rear={rear} />}
  </svg>;
}

function Dc({ x, y }: { x: number; y: number }) {
  return <g data-jack="dc" transform={'translate(' + x + ' ' + y + ')'}>
    <rect x="-9" y="-11" width="18" height="23" rx="1" fill="#36393c" stroke="#0a0b0d" />
    <circle r="6.5" fill="#05070a" /><circle r="1.7" fill="#dad4c4" />
  </g>;
}

// Sonifex Redbox Handbook 3, figures 3-1 and 3-3. All sixteen audio jacks are on the back.
function Converter({ rear }: { rear: boolean }) {
  return <g fill="#f8d771">
    <rect x="1" y="1" width="998" height="88" rx="2" fill="#a7252c" stroke="#c13438" />
    {rear ? <>
      {[0, 1, 2, 3].map(i => <g key={i} transform={'translate(' + (83 + 183 * i) + ' 0)'} fontSize="7" fontWeight="bold" textAnchor="middle">
        <text y="12">INPUT {i + 1}</text>
        <text x="105" y="12">L · OUTPUT {i + 1} · R</text>
        {[0, 1].map(j => <g key={j}>
          <g data-jack="rca" transform={'translate(0 ' + (25 + 29 * j) + ')'}>
            <text x="-16" y="3">{j ? 'R' : 'L'}</text>
            <circle r="11" fill="#101015" /><circle r="8" fill={j ? '#bf3930' : '#f3f1eb'} />
            <circle r="4" fill="#08090c" stroke="#c5bdb4" />
          </g>
          <g data-jack="xlr-out" transform={'translate(' + (80 + j * 52) + ' 42)'}>
            <circle r="24" fill="#2d2023" stroke="#0a090c" strokeWidth="2" /><circle r="19" fill="#0c0e10" />
            <path d="M-7 0h1M6 0h1M0 9h1" stroke="#dbbd76" strokeWidth="3" strokeLinecap="round" />
            <circle cx="-22" cy="-21" r="4" fill="#5e191e" /><circle cx="22" cy="21" r="4" fill="#5e191e" />
          </g>
          <circle cx={32 + j * 13} cy="49" r="3.5" stroke="#2d1518" />
        </g>)}
        <text x="38" y="40">LEVEL</text><path d="M31 32V23H48M44 55V74H132V69" fill="none" stroke="#f8d771" />
      </g>)}
      <text x="801" y="13" fontSize="7">RB-UL4 · QUAD UNBAL - BAL CONVERTER</text>
      <text x="799" y="28" fontSize="7">230V 100mA</text><text x="799" y="37" fontSize="7">115V 200mA</text>
      <circle cx="811" cy="60" r="10" fill="#29252a" stroke="#111" />
      <path d="M806 64l10 -8M832 58h21" stroke="#0b0b0f" strokeWidth="4" />
      <g data-jack="iec"><rect x="865" y="19" width="65" height="45" rx="6" fill="#20161a" />
        <path d="M871 25h53v25l-8 7h-37l-8 -7Z" fill="#06080b" />
        <path d="M882 33v8M911 33v8M897 39v9" stroke="#b9b3aa" strokeWidth="3" />
      </g>
    </> : <>
      <path d="M46 56h904M46 67h904" stroke="#811923" strokeWidth="2" />
      {[90, 577].map(x => <g key={x} fill="#641921" stroke="#d75152"><circle cx={x} cy="12" r="5" /><circle cx={x} cy="77" r="5" /></g>)}
      <text x="47" y="41" fontSize="18" fontWeight="bold" fontStyle="italic">RB-UL4</text>
      <text x="47" y="51" fontSize="6.5">QUAD UNBAL TO BAL CONVERTER</text>
      <rect x="139" y="13" width="155" height="29" rx="15" fill="#dfa342" />
      <ellipse cx="251" cy="41" rx="83" ry="12" fill="#ecb948" />
      <text x="151" y="36" fontSize="21" fontWeight="900" letterSpacing="3" fill="#05527c">SONIFEX</text>
      <text x="192" y="49" fontSize="16" textLength="127" lengthAdjust="spacingAndGlyphs" fontWeight="bold" fontStyle="italic" fill="#981822">Redbox</text>
      <circle cx="157" cy="61" r="5" fill="#e6453c" stroke="#391418" strokeWidth="2" />
    </>}
  </g>;
}

// URC's two orthographic MRX-5 product photographs.
function Controller({ rear }: { rear: boolean }) {
  return <g transform="translate(31 0)">
    <path d="M21 61h20l-4 14H25ZM287 61h20l-4 14h-12Z" fill="#222429" />
    <rect x="1" y="2" width="326" height="66" rx="3" fill="#111317" stroke="#46494e" />
    <path d="M2 4h324" stroke="#8f959d" strokeWidth="3" />
    <path d="M1 57h326M1 62h326M1 67h326" stroke="#484c51" />
    {rear ? <g fontSize="5.5" textAnchor="middle">
      <rect x="30" y="7" width="268" height="48" fill="#2b2e32" />
      <Dc x={48} y={33} /><text x="48" y="52">DC12V</text>
      <text x="109" y="24">IR OUTPUTS</text>
      {[0, 1, 2, 3].map(i => <g key={i} data-jack="ir-out">
        <circle cx={79 + 30 * i} cy="40" r="6" fill="#05070b" stroke="#999ea3" />
        <text x={79 + 30 * i} y="53">{i + 1}</text>
      </g>)}
      <circle cx="169" cy="21" r="9" fill="#0e0e10" stroke="#f8f8fc" strokeWidth="2" />
      <path d="M164 15l10 12" stroke="#88898c" strokeWidth="2" />
      <circle data-jack="rs232" cx="201" cy="40" r="6" fill="#080a0c" stroke="#bce4d3" strokeWidth="2" />
      <text x="201" y="28">RS-232</text>
      <rect data-jack="usb" x="220" y="12" width="14" height="32" fill="#050709" stroke="#9ba0a5" />
      <path d="M224 15v26" stroke="#dedfe0" strokeWidth="5" />
      <text x="211" y="16">USB</text>
      <text x="268" y="13">LAN (10/100)</text><Port x={268} y={30} flip />
    </g> : <>
      <text x="16" y="18" fontSize="9">MRX-5</text>
      <text x="15" y="48" fontSize="5.5">POWER</text><text x="48" y="48" fontSize="5.5">NETWORK</text>
      <circle cx="281" cy="15" r="4.5" fill="none" stroke="#e3eaee" strokeWidth="1.5" />
      <path d="M278 12l6 6M278 18l6 -6" stroke="#e3eaee" strokeWidth="2" />
      <text x="286" y="20" fontSize="13" fontWeight="900" fontStyle="italic">URC</text>
    </>}
  </g>;
}

// Just Add Power MC-TX1 (Jan 2026) and MC-RX1 (Mar 2026), spec sheets page 3.
function MaxColor({ tx, rear }: { tx: boolean; rear: boolean }) {
  const w = tx ? 342 : 314;
  const name = <><tspan fill="#2189c6">MC-</tspan>{tx ? 'TX1' : 'RX1'}</>;
  return <g transform={'translate(' + (402 - w) / 2 + ' 0)'}>
    <rect x="24" y="1" width={w - 48} height="57" rx="2" fill="#111519" stroke="#41474d" />
    <rect y="58" width={w} height="2" fill="#585c62" />
    {rear ? <g transform={'translate(' + (w - 314) + ' 0)'} fontSize="5">
      <text x="243" y="15" fontSize="10" fontWeight="bold">{name}</text>
      {tx && <><Dc x={34} y={31} /><text x="19" y="53">DC 5V–18V</text></>}
      <Port x={68} y={29} /><text x="56" y="53">NETWORK</text>
      <circle cx="120" cy="15" r="4" fill="#36383a" stroke="#bdad96" />
      <path data-jack={tx ? 'hdmi-in' : 'hdmi-out'} d="M105 30h30v8l-4 4h-22l-4 -4Z" fill="#080a0c" stroke="#898b8e" />
      <path d="M110 35h20" stroke="#aba397" /><text x="120" y="53" textAnchor="middle">HDMI {tx ? 'IN' : 'OUT'}</text>
      <g data-jack="terminal">
        <rect x="175" y="29" width="74" height="14" fill="#497655" stroke="#83a882" />
        <path d="M180 36h66" stroke="#101815" strokeWidth="10" strokeDasharray="6 2" />
        <text x="176" y="25" fontSize="4.5" textLength="72" lengthAdjust="spacingAndGlyphs">{tx ? 'R L G' : 'L R G'} | V IR G | TX RX G</text>
        <text x="177" y="53">STEREO</text><text x="205" y="53">IR OUT</text><text x="229" y="53">RS232</text>
      </g>
    </g> : <>
      <text x="37" y="23" fontSize="15" fontWeight="bold">{name}</text>
      <text x="37" y="38" fontSize="10">{tx ? 'Encoder' : 'Decoder'}</text>
      <g transform={'translate(' + (w - 79) + ' 31)'}>
        <circle r="3" fill="#498553" /><circle cx="16" r="3" fill="#498553" />
        <text x="-6" y="12" fontSize="5">DATA</text><circle cx="16" cy="10" r="2.3" fill="none" stroke="#e6e8ed" />
        <path d="M16 6v4" stroke="#e6e8ed" />
      </g>
    </>}
  </g>;
}
