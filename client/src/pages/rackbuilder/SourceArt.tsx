import type { ArtDevice } from './EquipmentArt';
import { DenonMark } from './DenonMark';
import { OvrCMark } from './PowerMarks';
import { Panel } from './RackPanelArt';

const chassis = '#20242a';
const edge = '#414751';
const ink = '#0e1115';
const legend = '#d3d7df';

export function sourceFront(device: ArtDevice) {
  const name = [device.manufacturer, device.model].join(' ');
  if (/\b(RMK|rack kit|wall mount|bracket|remote|cord|cable)\b/i.test(name)) return;
  const receiver = name.match(/\b(?:AVR[ -]?)?(X2800H|S970H|S980H)\b/i);
  if (receiver) return <Receiver model={receiver[1].toUpperCase()} />;
  const controller = name.match(/\b(?:C4-|Control\s*4\s+)?CORE[ -]?([135])\b/i);
  if (controller) return <Controller model={controller[1]} />;
  if (/\b(?:LUM-221-NVR-8CH|Luma.*221.*(?:recorder|NVR))\b/i.test(name)) return <Luma />;
  if (/\b(?:apple\s*tv|MN893LL\/A)\b/i.test(name)) {
    // The Apple logo is on top, out of sight in a straight-on elevation.
    return <svg aria-hidden="true" width="100%" height="100%" className="pointer-events-none block"
      data-front="apple-tv" viewBox="0 0 300 100" preserveAspectRatio="xMidYMax meet">
      <rect x="2" y="2" width="296" height="96" rx="11" fill={chassis} stroke={edge} strokeWidth="4" />
      <circle cx="261" cy="51" r="4" fill="#f5f6f8" />
    </svg>;
  }
}

function Control4Mark({ x, y, width }: { x: number; y: number; width: number }) {
  return <svg data-mark="control4" x={x} y={y} width={width} height={width * .22} viewBox="0 0 370 82" fill="none" stroke={legend} strokeWidth="5.5">
    <path d="M43 27A22 22 0 1 0 43 57M110 66V31M110 46Q110 33 124 33T137 46V66M160 20V56Q160 68 174 63M151 33H174M189 66V31M189 49Q190 33 207 33M268 16V66" />
    <ellipse cx="76" cy="48" rx="16.5" ry="15.5" />
    <ellipse cx="233" cy="48" rx="16.5" ry="15.5" />
    <path fill={legend} stroke="none" d="M367 33A40.5 40.5 0 1 0 340 80A38 38 0 1 1 367 33ZM331 14H342L320 45H346V69H337V52H310L308 46Z" />
  </svg>;
}

export function Controller({ model }: { model: string }) {
  const rack = model === '5';
  const compact = model === '1' || model === 'lite';
  const height = rack ? 90 : compact ? 148 : 200;
  const row = height / 2;
  const face = <g data-front={model === 'lite' ? 'core-lite' : 'core' + model}>
    {!rack && <rect x="2" y="2" width="996" height={height - 4} rx="7" stroke={edge} strokeWidth="4" fill={chassis} />}
    <Control4Mark x={rack ? 76 : compact ? 48 : 76} y={row - (rack ? 12 : compact ? 17 : 26)} width={rack ? 110 : compact ? 155 : 240} />
    <g transform={rack ? 'translate(787 45) scale(.68)' : 'translate(733 ' + row + ')'}>
      <circle cx="46" r="19" fill={ink} stroke="#626b79" strokeWidth="2.5" />
      <g stroke={legend} strokeWidth="2" fill="none" strokeLinecap="round">
        <path d="M-5-18Q-10-12-5-6M5-18Q10-12 5-6M-2-15Q-5-12-2-9M2-15Q5-12 2-9" />
        <path d="M92-19L99-6H85ZM92-14V-11" />
        <path d="M139-13L135-9A3 3 0 0 0 139-5L143-9M137-14L141-18A3 3 0 0 1 145-14L141-10" />
        <path d="M186-17A6 6 0 1 0 192-17M189-20V-13" />
      </g>
      {[0, 92, 140, 189].map(x => <circle key={x} cx={x} cy="9" r="5.5" fill="#80cfff" />)}
    </g>
    <text x={rack ? 922 : 930} y={height - (rack ? 9 : 20)} fontSize={rack ? 10 : 16} textAnchor="end">CORE {model} <tspan fontWeight="bold">Controller</tspan></text>
  </g>;
  if (rack) return <Panel>{face}</Panel>;
  return <svg aria-hidden="true" width="100%" height="100%" className="pointer-events-none block" viewBox={'0 0 1000 ' + height}
    preserveAspectRatio="xMidYMax meet" fill={legend} fontFamily="Arial, sans-serif">{face}</svg>;
}

function Usb({ x, y }: { x: number; y: number }) {
  return <g transform={'translate(' + x + ' ' + y + ')'}>
    <rect width="32" height="15" rx="2" fill={ink} stroke="#a3adba" strokeWidth="2" />
    <path d="M5 5H27" stroke="#a3adba" strokeWidth="3" />
  </g>;
}

function Luma() {
  return <Panel>
    <g data-front="lum-221">
      <path d="M45 45H955" stroke={ink} strokeWidth="2" />
      <g data-mark="luma" transform="translate(82 23)" fill="none" strokeWidth="3" strokeLinecap="round">
        <path d="M-3 9A10 10 0 1 1 9-3" stroke="#a579db" />
        <path d="M-4 4A7 7 0 1 0 4-4" stroke="#647ac9" />
        <path d="M-1 2A4 4 0 1 1 4-2" stroke="#40b3c3" strokeWidth="1.6" />
        <path d="M17-6V6H28M31-6V2C31 9 43 9 43 2V-6M49 6V-6L56 3L63-6V6M68 6L75-6L82 6M71 2H79" stroke={legend} strokeLinecap="butt" />
      </g>
      <OvrCMark x={72} y={53} width={54} />
      <Usb x={787} y={15} />
      {[866, 889, 912].map(x => <circle key={x} cx={x} cy="22" r="4" fill="#60adff" />)}
      <text x="920" y="74" textAnchor="end" fontSize="10">LUM-221-NVR-8CH</text>
    </g>
  </Panel>;
}

const xControls = ['− PRESET', 'PRESET +', 'ZONE2', 'SOURCE', 'DIMMER', 'STATUS', '1 CBL/SAT', '2 Blu-ray', '3 MEDIA', '4 ONLINE'];
const sControls = ['ZONE2', 'SOURCE', '− PRESET', 'PRESET +', '− TUNE', 'TUNE +', 'BAND', 'MODE', 'DIMMER', 'STATUS'];
const quickSelect = ['1 CBL/SAT', '2 Blu-ray', '3 GAME', '4 HEOS', 'MOVIE', 'MUSIC', 'GAME', 'PURE'];

function Receiver({ model }: { model: string }) {
  const xSeries = model === 'X2800H';
  const color = xSeries ? '#e2c99f' : legend;
  return <svg aria-hidden="true" width="100%" height="100%" className="pointer-events-none block"
    viewBox="0 0 1000 380" preserveAspectRatio="xMidYMax meet" fontFamily="Arial, sans-serif"
    data-front={'avr-' + model.toLowerCase()} fill={color} fontSize="9" textAnchor="middle">
    {[42, 818].map(x => <rect key={x} x={x} y="340" width="140" height="38" rx="3" fill={ink} stroke={edge} strokeWidth="3" />)}
    <rect x="2" y="2" width="996" height="338" rx="8" fill={chassis} stroke={edge} strokeWidth="4" />
    <DenonMark x={64} y={23} width={76} fill={color} />
    {[120, 880].map((x, i) => <g key={x}>
      <circle cx={x} cy="124" r={i ? 75 : 61} fill={ink} stroke={edge} strokeWidth="2" />
      <circle cx={x} cy="124" r={i ? 65 : 51} fill="#303640" stroke="#727d8a" strokeWidth="3" />
      <text x={x} y="217">{i ? 'MASTER VOLUME' : 'SOURCE SELECT'}</text>
    </g>)}
    <circle cx="120" cy="247" r="4" fill={xSeries ? '#f1f5f9' : '#9bd682'} />
    <path d="M117 259A6 6 0 1 0 123 259M120 255V265" fill="none" stroke={color} strokeWidth="1.8" />
    <circle cx="120" cy="294" r="16" fill={ink} stroke="#727d8a" strokeWidth="3" />
    <rect x="222" y="53" width="556" height="132" rx="3" fill="#080a0c" />
    <circle cx="253" cy="112" r="12" fill="#161b21" />
    <g fontFamily="monospace" fontSize="25" fill="#a6d9ee">
      <text x="415" y="119">Dolby Atmos</text>
      <text x="632" y="119">-40.0</text>
    </g>
    <path d="M222 189H778M222 328H778" stroke={edge} strokeWidth="3" />
    {(xSeries ? xControls : sControls).map((label, i) => <g key={label} transform={'translate(' + (225 + i * 55) + ' 0)'}>
      <rect y="167" width="53" height="15" rx="1" fill={edge} />
      <text x="26" y={xSeries ? 212 : 160}>{label}</text>
    </g>)}
    {xSeries ? <text x="666" y="160">QUICK SELECT</text> : <>
      <text x="334" y="207">QUICK SELECT</text>
      <text x="666" y="207">SOUND MODE</text>
      {quickSelect.map((label, i) => <g key={label} transform={'translate(' + (251 + i * 55 + (i >= 4 ? 112 : 0)) + ' 0)'}>
        <text y="223">{label}</text>
        <circle cy="241" r="11" fill={ink} stroke="#727d8a" strokeWidth="3" />
      </g>)}
    </>}
    <text x="280" y="273">PHONES</text>
    <text x="341" y="273">SETUP MIC</text>
    <circle cx="280" cy="294" r="12" fill={ink} stroke={color} strokeWidth="3" />
    <circle cx="341" cy="294" r="7" fill={ink} stroke="#929ba7" strokeWidth="3" />
    <Usb x={702} y={286} />
    <text x="718" y="317">5V/1A</text>
    {xSeries && <text x="881" y="287" fontSize="15">IN•Command</text>}
    <text x="881" y="316" fontSize="13">AVR-{model}</text>
  </svg>;
}
