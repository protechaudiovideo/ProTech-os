import { rackArtwork } from '@shared/rack-art';
import type { ArtDevice } from './EquipmentArt';
import { Port } from './RackPanelArt';

// One drawing unit represents about half a millimeter. Reserve the full shelf bay
// in the viewBox even for a narrow player to avoid stretching it to the rails.
export function playerArt(device: ArtDevice, face: 'front' | 'rear') {
  const key = rackArtwork(device).artKey;
  const bay = key === 'dp-ub820-k' || key === 'ubpx700u' ? '0 0 900 180'
    : key === 'fios-tv-one' ? '0 0 900 90' : key === 'fios-tv-one-mini' ? '0 0 450 90' : null;
  if (!bay) return;
  const rear = face === 'rear';
  return <svg aria-hidden="true" viewBox={bay} width="100%" height="100%" preserveAspectRatio="xMidYMax meet"
    className="pointer-events-none block" fontFamily="Arial, sans-serif" fill="#e8e9ec"
    {...(rear ? { 'data-rear': key } : { 'data-front': key })}>
    {key === 'dp-ub820-k' && <Panasonic rear={rear} />}
    {key === 'ubpx700u' && <Sony rear={rear} />}
    {(key === 'fios-tv-one' || key === 'fios-tv-one-mini') && <Fios rear={rear} mini={key === 'fios-tv-one-mini'} />}
  </svg>;
}

function Hdmi({ x, y }: { x: number; y: number }) {
  return <g transform={'translate(' + x + ' ' + y + ')'} data-jack="hdmi-out">
    <path d="M-15 -6h30v8l-4 4h-22l-4-4Z" fill="#090a0b" stroke="#c2c4c8" strokeWidth="2" />
    <path d="M-11 -1h22" stroke="#bda276" strokeWidth="2" />
  </g>;
}

function Dc({ x, y }: { x: number; y: number }) {
  return <g data-jack="dc"><circle cx={x} cy={y} r="9" fill="#090d10" stroke="#9ea2a7" strokeWidth="2" />
    <circle cx={x} cy={y} r="2" fill="#e2ded3" /></g>;
}

function Rca({ x, y, color }: { x: number; y: number; color: string }) {
  return <g data-jack="rca"><circle cx={x} cy={y} r="11" fill={color} stroke="#c0bfbf" strokeWidth="2" />
    <circle cx={x} cy={y} r="5" fill="#080b0d" /></g>;
}

function Optical({ x, y }: { x: number; y: number }) {
  return <g transform={'translate(' + x + ' ' + y + ')'} data-jack="optical">
    <rect x="-12" y="-11" width="24" height="22" fill="#0d1114" stroke="#94999e" />
    <path d="M-7 7V-3l4-4h6l4 4V7Z" fill="#363b40" /></g>;
}

function Usb({ x, y, portrait = false }: { x: number; y: number; portrait?: boolean }) {
  return <g transform={'translate(' + x + ' ' + y + ')' + (portrait ? ' rotate(90)' : '')} data-jack="usb">
    <rect x="-14" y="-6" width="28" height="12" fill="#101319" stroke="#c6c9ce" strokeWidth="2" />
    <rect x="-12" y="-4" width="24" height="4" fill="#4991cc" /></g>;
}

// Panasonic DP-UB820 owner’s manual pp. 9 and 42. The front USB is behind the flap.
function Panasonic({ rear }: { rear: boolean }) {
  return <g transform="translate(20 56)">
    <path d="M49 119h61M752 119h61" stroke="#393c43" strokeWidth="10" />
    <rect x="1" y="1" width="858" height="114" rx="4" fill={rear ? '#444950' : '#1a1d22'} stroke="#555a61" strokeWidth="2" />
    {rear ? <>
      <rect x="32" y="59" width="43" height="24" rx="9" fill="#101417" stroke="#abaeb1" />
      {[45, 62].map(x => <circle key={x} cx={x} cy="71" r="3" />)}
      <circle cx="171" cy="57" r="47" fill="#111419" stroke="#85898d" strokeWidth="3" />
      {[16, 24, 32, 40].map(r => <circle key={r} cx="171" cy="57" r={r} fill="none" stroke="#70767d" strokeWidth="3" />)}
      <path d="M124 57h94M171 10v94" stroke="#70767d" strokeWidth="3" />
      <path d="M280 28h107v60H280zM403 21h201v74H403Z" fill="#33393f" stroke="#83888e" />
      <Hdmi x={309} y={49} /><Hdmi x={359} y={49} /><Port x={436} y={50} />
      <Usb x={480} y={50} portrait /><Optical x={533} y={50} />
      <rect x="615" y="12" width="188" height="89" fill="#373c43" stroke="#979ba1" />
      {[634, 674, 710, 746, 782].map((x, i) => <g key={x}>
        <Rca x={x} y={37} color={i === 4 ? '#60a871' : '#f3f0e7'} />
        <Rca x={x} y={76} color={i === 4 ? '#55556d' : '#ba4035'} />
      </g>)}
      <g fontSize="8" textAnchor="middle"><text x="309" y="72">AUDIO</text><text x="359" y="72">VIDEO</text>
        <text x="437" y="80">LAN</text><text x="533" y="80">OPTICAL</text><text x="708" y="59">7.1ch AUDIO OUT</text></g>
    </> : <>
      <path d="M3 13H857M3 102H857" stroke="#333840" strokeWidth="2" />
      <path d="M344 46h172v28H344Z" fill="#111418" />
      <text x="20" y="65" fontSize="23" fontWeight="900" letterSpacing="-1">Panasonic</text>
      <text x="659" y="60" fontSize="12" fontWeight="700" fontStyle="italic">ULTRA HD Blu-ray</text>
      <text x="762" y="60" fontSize="10">4K</text>
      <path d="M713 3h37M773 3h37" stroke="#a1a6aa" strokeWidth="4" />
    </>}
  </g>;
}

// Sony UBP-X700/U operating instructions p. 8, arrangement viewed from the rear.
function Sony({ rear }: { rear: boolean }) {
  return <g transform="translate(130 90)">
    <rect x="1" y="1" width="638" height="86" rx="4" fill="#1e2227" stroke="#525962" strokeWidth="2" />
    {rear ? <>
      <path d="M15 9h608v68H15Z" stroke="#505861" fill="#2c3036" />
      <Rca x={307} y={43} color="#da8e45" /><Hdmi x={390} y={47} /><Hdmi x={440} y={47} />
      <Port x={511} y={44} /><Dc x={578} y={43} />
      <g fontSize="8" textAnchor="middle"><text x="307" y="22">COAXIAL</text><text x="390" y="27">2 · AUDIO</text>
        <text x="440" y="27">1 · VIDEO</text><text x="511" y="22">LAN</text><text x="578" y="22">DC IN 12V</text></g>
    </> : <>
      <path d="M5 4h517v78H5Z" fill="#16191e" /><path d="M523 2v83" stroke="#080b10" strokeWidth="3" />
      <text x="18" y="30" fontSize="22" fontFamily="Georgia, serif" fontWeight="900" letterSpacing="1">SONY</text>
      <text x="391" y="51" fontSize="13" fontWeight="700" fontStyle="italic">ULTRA HD Blu-ray</text>
      <path d="M524 42h113M576 2v40" stroke="#101217" strokeWidth="2" />
      <path d="M545 23h12l-6-7ZM545 27h12" stroke="#ccc" /><circle cx="607" cy="22" r="7" stroke="#bbb" fill="none" />
      <circle cx="542" cy="61" r="3" fill="#78ca8c" /><rect x="593" y="54" width="28" height="12" fill="#080b0e" stroke="#a5a8ac" />
      <path d="M595 57h24" stroke="#c6c8ca" strokeWidth="3" />
    </>}
  </g>;
}

// Verizon’s Fios TV One setup guide pp. 3–4, ARRIS VMS4100 FCC rear photo p. 18,
// and IPC4100 Installation and Operation Guide p. 10. Mini A/V uses a breakout jack.
function Fios({ rear, mini }: { rear: boolean; mini: boolean }) {
  const w = mini ? 380 : 490;
  const h = mini ? 49 : 79;
  const y = h / 2;
  return <g transform={mini ? 'translate(35 39)' : 'translate(205 9)'}>
    <rect x="1" y="1" width={w - 2} height={h - 2} rx="9" fill="#202329" stroke="#52575f" strokeWidth="2" />
    {rear ? <>
      <circle cx="36" cy={y} r="11" fill="#a9adb2" stroke="#d3d5db" strokeWidth="2" />
      <circle cx="36" cy={y} r="6" fill="#ede8db" /><circle cx="36" cy={y} r="2" fill="#29292b" />
      {mini ? <circle cx="86" cy={y} r="7" fill="#090a0c" stroke="#e3da76" strokeWidth="3" /> : <>
        <Rca x={83} y={y} color="#ecc448" /><Rca x={116} y={y} color="#efefed" />
        <Rca x={149} y={y} color="#cb3c38" /><Optical x={201} y={y} />
      </>}
      <Hdmi x={mini ? 144 : 253} y={y} /><Usb x={mini ? 199 : 302} y={y} portrait />
      <Port x={mini ? 250 : 353} y={y} /><circle cx={w - 82} cy={y} r="6" fill="#090a0c" stroke="#9da1a6" />
      <Dc x={w - 38} y={y} /><circle cx={w - 16} cy={y} r="2.5" fill="#79c77a" />
    </> : <>
      <path d={'M7 7h' + (w - 14)} stroke="#363b42" />
      {[26, 40].map(x => <rect key={x} x={x} y={y} width="8" height="5" rx="2" fill="#e0e4e6" />)}
      <path d={'M' + (w - 52) + ' ' + (y - 1) + 'l6 7 11-17'} stroke="#e34c48" strokeWidth="4" fill="none" />
    </>}
  </g>;
}
