import type { ReactNode } from 'react';
import { rackArtwork } from '@shared/rack-art';
import type { ArtDevice } from './EquipmentArt';
import { OvrCMark } from './PowerMarks';
import { Panel, Port } from './RackPanelArt';

const dark = '#15181d';
const silver = '#c3c9d1';

function Compact({ box, children }: { box: string; children: ReactNode }) {
  return <svg aria-hidden="true" width="100%" height="100%" viewBox={box} preserveAspectRatio="xMidYMax meet"
    className="pointer-events-none block" fontFamily="Arial, sans-serif" fontSize="7" fill={silver} textAnchor="middle">{children}</svg>;
}

function TypeC({ x, y }: { x: number; y: number }) {
  return <g data-jack="usb-c" transform={'translate(' + x + ' ' + y + ')'}>
    <rect x="-10" y="-4" width="20" height="8" rx="4" stroke="#848b95" strokeWidth="1.5" fill="#090b0e" />
    <path d="M-6 0h12" stroke="#aab1bc" strokeWidth="2" />
  </g>;
}

function Cable({ x, y }: { x: number; y: number }) {
  return <g data-jack="coax" transform={'translate(' + x + ' ' + y + ')'}>
    <path d="M-13 0l7-11h12l7 11-7 11H-6Z" stroke="#5c6471" fill={silver} />
    <circle r="8" fill="#f6f5ed" stroke="#848c94" strokeWidth="3" />
    <circle r="2" fill={dark} />
  </g>;
}

// Manufacturer face diagrams at store.ui.com/us/en/products/uci and /uck-g2-ssd.
function Uci({ rear }: { rear: boolean }) {
  return <Panel silver>
    <path d="M78 5h840" stroke="#68717b" strokeWidth="3" strokeDasharray="162 6" />
    {rear ? <g data-rear="uci" fill="#555e69" fontSize="7">
      <text x="81" y="27">UniFi</text><text x="81" y="40">UCI</text>
      <path d="M81 53h58m-58 6h47" stroke="#89919b" strokeWidth="4" strokeDasharray="2 1 1 2" />
      <Cable x={500} y={52} />
      <g data-jack="power" transform="translate(858 48)">
        <rect x="-36" y="-26" width="72" height="52" rx="4" fill="#363c44" />
        <path d="M-29 19v-29l9-9h40l9 9v29Z" fill="#0c0e11" />
        <path d="M-15-3v13M0-11V2M15-3v13" stroke={silver} strokeWidth="5" />
      </g>
      <rect x="908" y="54" width="6" height="11" rx="2" fill={dark} />
    </g> : <g data-front="uci">
      <rect x="55" y="20" width="50" height="50" rx="10" fill={dark} />
      <path d="M69 35v13a11 11 0 0 0 22 0V35h-6v13a5 5 0 0 1-10 0v-8h-3v-5Z" fill="#fafcff" />
      <path d="M73 32v5m4-8v5m0 3v5" stroke="#6ab7ff" strokeWidth="2" />
      <Port x={854} y={56} flip />
      <text x="854" y="32" textAnchor="middle" fontSize="8" fill="#515967">2.5 GbE</text>
      <circle cx="924" cy="73" r="3" fill={dark} />
    </g>}
  </Panel>;
}

function CloudKey({ rear }: { rear: boolean }) {
  return <Compact box="0 0 310 62">
    <rect x="3" y="2" width="304" height="59" rx="15" fill="#191b1f" stroke={silver} strokeWidth="2" />
    {rear ? <g data-rear="uck-g2-ssd">
      <circle cx="21" cy="31" r="4" stroke="#858a95" fill="none" /><path d="M21 25v6" stroke={silver} />
      <circle cx="46" cy="12" r="2.5" fill="#020304" stroke="#737983" />
      <TypeC x={46} y={30} /><text x="46" y="44" fontSize="5">QC 2.0</text>
      <rect x="73" y="19" width="22" height="3" rx="1" fill="#030405" stroke="#565d68" />
      <text x="84" y="14" fontSize="5">SD</text><Port x={84} y={41} flip />
      <TypeC x={278} y={30} /><text x="278" y="44" fontSize="5">USB</text>
    </g> : <g data-front="uck-g2-ssd">
      <rect x="213" y="10" width="84" height="35" rx="4" fill="#0c1014" />
      <text x="220" y="25" textAnchor="start" fill="white">UniFi Protect</text>
      <circle cx="285" cy="20" r="5" stroke="white" strokeWidth="2" fill="none" />
      <path d="M218 37h13l3-6 4 8 3-5 4 3h30" fill="none" stroke="#91a6ba" />
      <text x="255" y="55" fontSize="6">Cloud Key Plus</text>
    </g>}
  </Compact>;
}

// https://prod.eero.com/support/articles/how-do-i-set-up-my-eero-poe-gateway
function Eero({ rear }: { rear: boolean }) {
  return <Compact box="0 0 550 96">
    <rect x="1" y="1" width="548" height="94" rx="19" fill="#24272d" stroke="#454951" strokeWidth="2" />
    {rear ? <g data-rear="poe-gateway">
      {/* eero confirms a second USB-C connection, but its position isn't established. */}
      <text x="275" y="54" fontSize="16" data-art-fallback="rear">eero PoE Gateway · USB-C</text>
    </g> : <g data-front="poe-gateway">
      <path d="M166 2q-25 46 0 92H20Q2 94 2 76V20Q2 2 20 2Z" fill={dark} />
      <text x="76" y="58" fontSize="47" letterSpacing="-3" fill="#646972">eero</text>
      <rect x="72" y="81" width="8" height="3" rx="1.5" fill="white" />
      {Array.from({ length: 8 }, (_, i) => <g key={i}>
        <Port x={230 + 32 * Math.floor(i / 2)} y={i % 2 ? 57 : 29} flip={i % 2 === 0} indicator="#716856" />
        <text x={223 + 32 * Math.floor(i / 2) + 14 * (i % 2)} y="84">{i + 1}</text>
      </g>)}
      <path d="M356 47v-5h30m27 0h31v5" fill="none" stroke={silver} /><text x="400" y="44">10 GbE</text>
      <Port x={373} y={61} flip /><Port x={423} y={61} flip />
      <text x="373" y="86">9</text><text x="423" y="86">10</text><TypeC x={474} y={69} />
    </g>}
  </Compact>;
}

function Arris({ rear }: { rear: boolean }) {
  return <Compact box="0 0 110 330">
    <rect x="2" y="2" width="106" height="326" rx="14" fill="#e9ecf1" stroke="#bac0c8" strokeWidth="2" />
    {rear ? <g data-rear="s33" fill="#3c4551" fontSize="9">
      <text x="55" y="26">S33</text>
      <text x="55" y="59">2.5 GE</text>
      <rect x="39" y="64" width="32" height="38" rx="2" fill="#d2aa46" />
      <g transform="translate(55 83) rotate(90)"><Port x={0} y={0} /></g>
      <g transform="translate(55 137) rotate(90)"><Port x={0} y={0} /></g>
      <text x="55" y="169">1 GE</text>
      <path d="M3 205q52-26 104 0v111q0 11-13 11H16Q3 327 3 316Z" fill="#cdd2d9" />
      <text x="55" y="220">CABLE</text><Cable x={55} y={252} />
      <rect x="40" y="284" width="30" height="24" rx="2" fill={dark} />
      <circle cx="55" cy="296" r="8" stroke="#717a86" fill="#040507" data-jack="power" />
      <circle cx="55" cy="296" r="3" fill={silver} />
      <text x="55" y="320">DC</text>
    </g> : <g data-front="s33">
      <path d="M3 232q52 56 104 0v84q0 11-13 11H16Q3 327 3 316Z" fill="#cdd2d9" />
      <path d="M33 22l46 6-17 2Z" fill="#374966" /><path d="M69 24l10-5-6 5Z" fill="#e6ae39" />
      <text x="55" y="43" fill="#50545c" fontSize="11" letterSpacing="3">ARRIS</text>
      <text x="55" y="272" fill="#666e78" fontSize="10">SURFboard</text>
      <path d="M19 275q36 14 72 0" stroke="#53caff" strokeWidth="8" fill="none" />
    </g>}
  </Compact>;
}

// Snap One OVRC-300-PRO_QSG_180703-1700, p. 2. Side-mounted in its horizontal orientation.
function Hub({ rear }: { rear: boolean }) {
  return <Compact box="0 0 490 90">
    <g transform={rear ? 'translate(490 0) scale(-1 1)' : undefined}>
      <rect x="1" y="1" width="49" height="88" rx="2" fill="#24282e" stroke="#454b54" />
      {[15, 75].map(y => <g key={y}><rect x="7" y={y - 9} width="32" height="18" rx="7" fill="#0a0b0c" />
        <circle cx="22" cy={y} r="7" fill="#858e99" /><path d={'M17 ' + y + 'h10'} stroke={dark} strokeWidth="3" /></g>)}
      <rect x="46" y="1" width="210" height="88" rx="2" fill="#22242a" stroke="#454951" strokeWidth="2" />
    </g>
    {rear ? <g data-rear="ovrc-300-pro">
      {[31, 53].map(y => <rect key={y} x="254" y={y} width="32" height="15" stroke="#aab0b9" fill="#0c0d0e" data-jack="usb-a" />)}
      <Port x={311} y={55} /><text x="311" y="35">Network</text>
      <path data-jack="hdmi" d="M341 51h40v10l-5 6h-30l-5-6Z" fill="#101215" stroke="#c4c8ce" strokeWidth="2" />
      <circle data-jack="power" cx="411" cy="57" r="12" fill="#060609" stroke="#79808a" strokeWidth="2" />
      <circle cx="411" cy="57" r="3" /><text x="411" y="35">+5VDC</text>
    </g> : <g data-front="ovrc-300-pro">
      <OvrCMark x={63} y={21} width={67} /><text x="96" y="63" letterSpacing="5" fontSize="10">HUB</text>
      <path d="M155 22h84m-84 46h84" stroke="#0d0f12" strokeWidth="17" strokeDasharray="5 6" />
    </g>}
  </Compact>;
}

export function modemArt(device: ArtDevice, face: 'front' | 'rear') {
  const rear = face === 'rear';
  switch (rackArtwork(device).artKey) {
    case 'uci': return <Uci rear={rear} />;
    case 'uck-g2-ssd': return <CloudKey rear={rear} />;
    case 'poe-gateway': return <Eero rear={rear} />;
    case 's33': return <Arris rear={rear} />;
    case 'ovrc-300-pro': return <Hub rear={rear} />;
  }
}
