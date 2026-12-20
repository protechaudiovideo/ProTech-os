// Scalable metalwork and socket patterns. The technician's numbered map lives in Wiring.
import { useId, type ReactNode } from 'react';
import { ProTechPanel } from './ProTechPanel';
import { AraknisMark, QscMark } from './BrandMarks';
import { DenonMark } from './DenonMark';
import { OvrCMark, WattBoxMark } from './PowerMarks';
import { BatteryBackup, WattBoxDisplay } from './PowerFront';
import type { ArtDevice } from './EquipmentArt';

export function Panel({ children, tall = false, silver = false, shelf = false, wrap = false, rowHeight = 90 }: {
  children?: ReactNode; tall?: boolean; silver?: boolean; shelf?: boolean; wrap?: boolean; rowHeight?: number;
}) {
  const height = tall ? rowHeight * 2 : rowHeight;
  const plate = silver ? '#d0d5db' : '#20242a';
  return <svg aria-hidden="true" width="100%" height="100%" className="pointer-events-none block"
    viewBox={'0 0 1000 ' + height} preserveAspectRatio="none" fontFamily="Arial, sans-serif" fill="#d3d7df">
    <rect x="1" y="1" width="998" height={height-2} rx="3" fill={shelf ? '#0e1115' : plate}
      stroke={silver ? '#9da5b0' : '#414751'} strokeWidth="2" />
    {children}
    {[0, 955].map(x => <g key={x} transform={'translate(' + x + ',0)'}>
      {!wrap && <rect x="1" y="2" width="43" height={height-4} fill={plate} stroke={silver ? '#a6adb5' : '#11151a'} strokeWidth="2" />}
      {[17, height - 17].map(y => <g key={y} transform={'translate(22,' + y + ')'}>
        <rect x="-16" y="-11" rx="10" width="32" height="22" fill="#0e1115" />
        <circle r="8" fill="#7c848f" />
        <path d="M-5 -3L5 3M3 -5L-3 5" stroke="#070808" strokeWidth="3" />
      </g>)}
    </g>)}
  </svg>;
}

function Vent({ rows }: { rows: number }) {
  const slots = useId();
  return <Panel tall={rows > 1}>
    <defs>
      <pattern id={slots} patternUnits="userSpaceOnUse" width="25" height="90">
        <rect x="6" y="10" width="13" height="68" rx="6" fill="#090c10" />
      </pattern>
    </defs>
    <rect x="75" width="850" height={90 * rows} fill={'url(#' + slots + ')'} />
  </Panel>;
}

function Shelf({ tall }: { tall: boolean }) {
  const h = tall ? 180 : 90;
  return <Panel tall={tall} shelf>
    <rect x="44" y={h-9} width="912" height="8" fill="#313740" stroke="#505966" strokeWidth="1.5" />
  </Panel>;
}

function Port({ x, y, flip = false, indicator = '#abe76a' }: { x: number; y: number; flip?: boolean; indicator?: string }) {
  return <g data-jack="ethernet" transform={'translate(' + x + ',' + y + ')' + (flip ? ' rotate(180)' : '')}>
    <rect x="-15" y="-13" width="30" height="26" fill="#8a8987" stroke="#d2d4d7" />
    <path d="M-13 -10H-6V-12H6V-10H13V8H6V11H-6V8H-13Z" fill="#07080a" />
    <path d="M-8 -7H9" stroke="#d9b574" strokeWidth="5" strokeDasharray="1.3 1" />
    <path d="M-14 10H-10M10 10H14" stroke={indicator} strokeWidth="2" />
  </g>;
}

const each = (n: number, render: (i: number) => ReactNode) => Array.from({ length: n }, (_, i) => render(i));

type PowerLayout = 'wb12' | 'wb6' | 'wb8';
type SocketState = { selected: number; assigned: number[]; reserved: number[] };

// The layout is in physical left-to-right order, including the reversed WB-100.
// On narrow screens enlarge the outlets and keep the controls on the correct end.
function powerGrid(layout: PowerLayout, compact: boolean) {
  const strip = layout === 'wb8';
  const pair = layout === 'wb12';
  const columns = strip ? 8 : 6;
  const height = compact ? 125 : 90;
  const width = strip ? (compact ? 100 : 81) : (compact ? 113 : 80);
  const left = strip ? (compact ? 50 : 66.5) : pair ? 50 : 948 - columns * width;
  const cells = Array.from({ length: pair ? 12 : columns }, (_, i) => ({
    number: strip ? 8 - i : i + 1,
    x: left + (i % columns + .5) * width,
    y: (Math.floor(i / columns) + .5) * height,
  }));
  return { cells, columns, width, height, left };
}

// Percentages of the SVG. Button centers and bounds derive from the same grid as the artwork.
export function wattBoxTargets(layout: PowerLayout, compact = false) {
  const { cells, width, height } = powerGrid(layout, compact);
  const panelHeight = layout === 'wb12' ? height * 2 : height;
  const targets = cells.map(cell => ({
    number: cell.number, x: cell.x / 10, y: 100 * cell.y / panelHeight,
    width: width / 10, height: 100 * height / panelHeight,
  }));
  return { height: panelHeight, targets };
}

export function WattBoxDiagram({ layout, compact, ...state }: SocketState & { layout: PowerLayout; compact?: boolean }) {
  return <WattBox layout={layout} compact={compact} wiring={state} />;
}

function Receptacle({ layout, number }: { layout: PowerLayout; number: number }) {
  if (layout === 'wb8') return <>
    <rect x="-30" y="-30" width="60" height="60" rx="4" fill="#333439" stroke="#62636b" strokeWidth="2" />
    <path d="M0 -14h15M0 14h15M-20 0h11" stroke="#040404" strokeWidth="6" />
  </>;
  const angle = layout === 'wb12' ? [180, -90, 90, 0][Math.floor((number - 1) / 3)] : number <= 3 ? 0 : -90;
  return <g transform={'rotate(' + angle + ')'}>
    <rect x="-29" y="-29" width="58" height="58" rx="4" stroke="#080808" strokeWidth="3" fill="#ffb41f" />
    <path d="M-15 -18h5V-3h-5zM10 -16h5V-3h-5zM-5 15V10a5 5 0 0 1 10 0v5z" fill="#15110e" />
  </g>;
}

function WattBox({ layout, compact = false, wiring }: { layout: PowerLayout; compact?: boolean; wiring?: SocketState }) {
  const pair = layout === 'wb12';
  const strip = layout === 'wb8';
  const { cells, width, height, left, columns } = powerGrid(layout, compact);
  return <Panel tall={pair} rowHeight={height}>
    {wiring ? <rect x={left} width={columns * width} height={pair ? height * 2 : height} fill="#11151b" />
      : strip ? <rect x="66" y="9" width="651" height="72" fill="#17171a" stroke="#6b6a68" strokeWidth="1.5" />
      : <rect x={pair ? 49 : 467} y="5" width="484" height={pair ? 170 : 80} rx="3" fill="#151515" stroke="#898b8e" />}
    {cells.map(({ number, x, y }) => (
      <g key={number} transform={`translate(${x} ${y})`} data-outlet={number}>
        {wiring ? <g transform={`scale(${height / 90})`}>
          {wiring.selected === number && <rect x={compact && strip ? -33 : -37} y="-42" width={compact && strip ? 66 : 74} height="84" rx="9"
            fill="#164ea3" stroke="#68afff" strokeWidth="4" />}
          <g transform="translate(0 -14) scale(.8)"><Receptacle layout={layout} number={number} /></g>
          <circle cx="-18" cy="25" r="5.5" fill={wiring.reserved.includes(number) ? '#ffd064'
            : wiring.assigned.includes(number) ? '#59e5b3' : '#97a1b1'} />
          <text x="7" y="35" fontWeight="bold" fontSize="26" fill="#fff" textAnchor="middle">{number}</text>
        </g> : <g transform={strip ? undefined : 'translate(0 -6)'}>
          <Receptacle layout={layout} number={number} />
          {strip ? <text x="34" y="28" fontSize="10">{number}</text> : <>
            <text y="41" fontSize="8" textAnchor="middle">CONTROLLED {number}</text>
            <circle cx="33" cy="27" r="2.5" fill="#b4f89a" />
          </>}
        </g>}
      </g>
    ))}
    {strip ? <circle cx={compact ? 903 : 890} cy={compact ? 62 : 44} r="19" stroke="#505152" strokeWidth="6" fill="#070809" />
      : <WattBoxControls pair={pair} compact={compact} />}
  </Panel>;
}

function WattBoxControls({ pair, compact }: { pair: boolean; compact: boolean }) {
  const origin = pair ? (compact ? 'translate(740 16)' : 'translate(585 19)') : (compact ? 'translate(120 14)' : 'translate(148 12)');
  const inlet = pair ? (compact ? 'translate(910 193)' : 'translate(900 138)') : (compact ? 'translate(81 48)' : 'translate(89 43)');
  return <>
    <g transform={origin}>
      <WattBoxMark x={0} y={0} width={116} color />
      <text y="34" fontSize="9" letterSpacing="1.5">800 SERIES</text>
      <OvrCMark x={pair ? 138 : compact ? -58 : 0} y={pair ? 0 : compact ? 73 : 40} width={44} />
      {pair && <g transform={compact ? 'translate(-140 23)' : undefined}>
        {['INTERNET', 'SYSTEM', 'SAFE VOLTAGE', 'OUTLETS ON', 'GROUNDED'].map((label, i) =>
          <text key={label} x="240" y={33+i*17} fontSize="7" textAnchor="end">{label}</text>)}
      </g>}
      <g transform={compact ? pair ? 'translate(-12 54)' : 'translate(-158 36)' : undefined}>
        {pair && <>
          {['UPS LINK', 'ACC', 'NETWORK'].map((label, i) =>
            <text key={label} x={25+i*45} y="149" fontSize="7" textAnchor="middle">{label}</text>)}
          <circle cx="32" cy="83" r="4" fill="#0e1115" /><text x="42" y="86" fontSize="7">RESET</text>
        </>}
        {each(3, i => <Port key={i} x={(pair ? 25 : 173) + i*45} y={pair ? 124 : 45} />)}
      </g>
      <g transform={compact ? pair ? 'translate(-140 23)' : 'translate(-158 33)' : undefined}>
        {each(5, i => <circle key={i} cx={pair ? 252 : 168+i*22} cy={pair ? 30+i*17 : 15} r="4.4" fill="#89e5aa" />)}
      </g>
    </g>
    <g transform={inlet}>
      <rect x="-26" y="-20" width="52" height="40" rx="7" fill="#030303" stroke="#515254" strokeWidth="2" />
      <path d="M-13 -6v13M13 -6v13M0 -12v12" stroke="#c0bfbb" strokeWidth="4" />
    </g>
    {pair && <g transform={compact ? 'translate(10 34)' : undefined}>
      <circle cx="900" cy="38" r="19" fill="#0a0b0c" stroke="#3d3d3f" strokeWidth="4" />
      <circle cx="900" cy="85" r="11" fill="#e7c37b" stroke="#75562e" strokeWidth="3" />
    </g>}
  </>;
}

// The wiring view expands the jack bank, keeping the inlet, reset and optics
// on the same sides as the rack drawing. One grid drives both SVG and hit areas.
export interface AraknisLayout {
  front: boolean;
  sfp: number;
  multiGig: boolean;
}

export function araknisGrid(count: number, { sfp, multiGig, front }: AraknisLayout, compact: boolean) {
  // AN-620-SW-R-8 uses a single row of two four-port blocks.
  const rows = multiGig && count === 8 ? 1 : 2;
  const columns = count / rows;
  const height = (compact ? 130 : 94) * rows;
  const dense = count >= 24;
  const left = columns === 4 ? (compact ? 292 : 476)
    : dense ? (compact ? 132 : 202) : (compact ? 180 : 308);
  const right = sfp ? (dense ? 838 : 808) : 950;
  const gap = compact ? 12 : 10;
  const width = (right - left - (columns / 4 - 1) * gap) / columns;
  const fiberWidth = sfp ? (952 - right) / sfp : 0;
  const cells = Array.from({ length: count + sfp }, (_, i) => {
    const fiber = i >= count;
    const col = Math.floor(i / rows);
    return {
      number: i + 1, fiber, width: fiber ? fiberWidth : width,
      x: fiber ? right + (i - count + .5) * fiberWidth : left + (col + .5) * width + gap * Math.floor(col / 4),
      y: height * (rows === 1 ? .5 : fiber || i % 2 ? .75 : .25),
    };
  });
  const targets = cells.map(c => ({
    number: c.number, x: c.x / 10, y: 100 * c.y / height, width: c.width / 10, height: 100 / rows,
  }));
  return { height, rowHeight: height / rows, cells, left, right, targets, front, multiGig };
}

function SwitchInlet() {
  return <>
    <rect x="-30" y="-20" width="60" height="40" fill="#040506" rx="8" stroke="#878990" strokeWidth="2" />
    <path d="M-13 -6v13M13 -6v13M0 -12v12" stroke="#b5b8be" strokeWidth="4" />
    <circle cx="-45" r="6" fill="#08090a" stroke="#82868b" /><circle cx="45" r="6" fill="#08090a" stroke="#82868b" />
  </>;
}

export function AraknisDiagram({ grid, ...state }: SocketState & {
  grid: ReturnType<typeof araknisGrid>;
}) {
  const { height, rowHeight, cells, left, right, front, multiGig } = grid;
  const center = (45 + left) / 2;
  const logo = Math.min(left - 58, 132);
  const font = rowHeight * .26;
  return <Panel rowHeight={height}>
    {front ? <>
      <AraknisMark x={center - logo / 2} y={height * .22} width={logo} />
      <path d={`M${center - logo / 2} ${height * .22 + logo * .39}h${logo}`} stroke="#518cff" strokeWidth="4" />
    </> : <g transform={`translate(${center} ${height * .40}) scale(${Math.min(1.4, logo / 105)})`}>
      <SwitchInlet />
    </g>}
    <circle cx={center} cy={height * .84} r="6" fill="#07090d" stroke="#81858b" strokeWidth="2" />
    <text x={center} y={height * .84 - 10} fontSize="13" textAnchor="middle">RESET</text>
    <rect x={left} width={right - left} height={height} fill="#11151b" />
    {cells.map(({ number, x, y, width, fiber }) => {
      const active = state.selected === number;
      const color = fiber || state.reserved.includes(number) ? '#ffd064'
        : state.assigned.includes(number) ? '#59e5b3' : '#97a1b1';
      const top = height === rowHeight || number % 2 === 1;
      const scale = Math.min(width / (fiber ? 42 : 35), rowHeight / 55);
      const h = rowHeight - 8;
      return <g key={number} transform={`translate(${x} ${y})`} data-port={number}>
        {active && <rect x={3 - width / 2} y={-h / 2} width={width - 6} height={h} rx="9"
          fill="#164ea3" stroke="#68afff" strokeWidth="4" />}
        {fiber ? <>
          <g transform={`translate(0 ${-rowHeight * .16}) scale(${scale})`}>
            <rect x="-15" y="-11" width="30" height="22" fill="#080b0e" stroke="#a5a9ae" strokeWidth="2" />
            <path d="M-10 6h20" stroke="#a99261" strokeWidth="2" strokeDasharray="1.4 1" />
          </g>
          <text y={rowHeight * .41} fontSize={font * .5} textAnchor="middle">{multiGig ? 'SFP+' : 'SFP'}</text>
          <text y={rowHeight * .245} fontSize={font * .78} textAnchor="middle" fontWeight="bold" fill={color}>{number}</text>
        </> : <>
          <g transform={`translate(0 ${(top ? 1 : -1) * rowHeight * .148}) scale(${scale})`}>
            <Port x={0} y={0} flip={top} indicator={color} />
          </g>
          <text y={(top ? -1 : 1) * rowHeight * .27 + font * .35} fontSize={font} fontWeight="bold"
            textAnchor="middle" fill={active ? '#fff' : color}>{number}</text>
        </>}
      </g>;
    })}
  </Panel>;
}

function Switch({ count, leds, silver, name }: { count: number; leds: boolean; silver: boolean; name: string }) {
  const pairs = !silver || count > 24 || !/MAX/i.test(name);
  const sfp = !/^AN-110-/i.test(name);
  const frontPorts = !silver && !leds && /-SW-F-/i.test(name);
  const columns = pairs ? Math.ceil(count / 2) : count;
  return <Panel silver={silver}>
    {silver ? <Display /> : leds ? <>
      <AraknisMark x={62} y={11} width={72} />
      <path d="M60 50h100" stroke="#518cff" strokeWidth="4" />
      <OvrCMark x={60} y={61} width={42} />
      <text x="939" y="77" textAnchor="end" fontSize="13">{name}</text>
    </> : null}
    {leds ? each(count + (sfp ? 2 : 0), i => <g key={i} transform={'translate(' + (500 + (i - (count + 1)/2) * Math.min(14, 500 / (count+2))) + ',0)'}>
      <text y="31" fontSize="8" textAnchor="middle">{i+1}</text>
      {[43,61].map(y => <g key={y}><circle cy={y} r="4.2" fill="#659fff" /></g>)}
    </g>) : <>
      {frontPorts && <AraknisMark x={56} y={13} width={count > 24 ? 45 : 72} />}
      {!silver && !frontPorts && count <= 24 && <g transform="translate(158,46)">
        <SwitchInlet />
      </g>}
      {each(count, i => <Port key={i} x={840 - 31 * (columns - 1 - (pairs ? Math.floor(i/2) : i))} y={pairs ? (i%2 ? 60 : 30) : 53} flip={pairs && i%2 === 0} />)}
      {sfp && each(2, i => <rect key={i} x={silver && pairs ? 897 : 870+i*35} y={silver && pairs ? 19+i*28 : 37}
        width="30" height="23" stroke="#9297a0" fill="#191919" strokeWidth="3" />)}
    </>}
  </Panel>;
}

function Display() {
  return <g>
    <rect x="52" y="19" width="46" height="49" rx="6" fill="#16171a" />
    <circle cx="75" cy="44" r="13" stroke="#3255d1" strokeWidth="5" fill="#0b235f" />
    <circle cx="75" cy="44" r="6" fill="#b9e3ff" />
    <path d="M120 8H915" stroke="#72787f" strokeDasharray="122 6" strokeWidth="2" />
  </g>;
}

function Gateway() {
  return <Panel silver>
    <Display />
    <rect x="435" y="16" width="219" height="58" fill="#eae9e7" stroke="#aaadb3" strokeWidth="3" />
    <circle cx="638" cy="44" r="2" fill="#93969b" />
    {each(8, i => <Port key={i} x={704 + 32 * (i%4)} y={i<4 ? 30 : 60} flip={i<4} />)}
    <Port x={866} y={60} />
    <rect x="895" y="18" width="30" height="53" stroke="#838790" strokeWidth="3" fill="#222328" />
    <path d="M895 45h30" stroke="#838790" strokeWidth="3" />
  </Panel>;
}

function Amplifier({ name, channels, episode }: { name: string; channels: number; episode: boolean }) {
  return <Panel tall>
    {episode && <path d="M65 49Q76 23 84 47T101 48" fill="none" stroke="#ed484a" strokeWidth="5" />}
    <text x={episode ? 110 : 80} y="54" fontSize="26" letterSpacing="2">{episode ? 'episode' : name}</text>
    <path d="M66 92h105" stroke="#467fff" strokeWidth="5" />
    {each(channels, i => <g key={i} transform={'translate(' + (842-(channels-1-i)*24) + ',0)'}>
      <circle cy="47" r="5" fill="#679aff" />
      <text y="63" textAnchor="middle" fontSize="9">{i+1}</text>
    </g>)}
    <circle cx="884" cy="94" r="16" stroke="#52565b" strokeWidth="2" fill="#060709" />
    <path d="M880 87a8 8 0 1 0 8 0M884 83V94" stroke="#5178ff" strokeWidth="3" fill="none" />
  </Panel>;
}

function Inlet({ x, y }: { x: number; y: number }) {
  return <g transform={'translate(' + x + ',' + y + ')'}>
    <rect x="-30" y="-20" width="60" height="40" fill="#040506" rx="8" stroke="#878990" strokeWidth="2" />
    <path d="M-13 -6v13M13 -6v13M0 -12v12" stroke="#b5b8be" strokeWidth="4" />
  </g>;
}

function EpisodeRear({ zones }: { zones: number }) {
  return <Panel tall>
    <Inlet x={95} y={103} />
    <rect x="73" y="32" width="44" height="29" fill="black" stroke="#535459" />
    {each(6, i => <g key={i}>
      <circle cx={149+i*26} cy="31" r="9" fill="#151519" stroke="#e6e8ea" strokeWidth="5" />
      <circle cx={149+i*26} cy="61" r="9" fill="#151519" stroke="#c8403c" strokeWidth="5" />
    </g>)}
    {each(zones, i => <g key={i} transform={'translate(' + (zones === 8 ? 324 + 82*i : 345 + 103*i) + ',0)'}>
      <circle cx="6" cy="31" r="9" stroke="#e6e8ea" strokeWidth="5" />
      <circle cx="6" cy="61" r="9" fill="#151519" stroke="#c8403c" strokeWidth="5" />
      <circle cx="36" cy="61" r="9" fill="#151519" stroke="#929495" strokeWidth="5" />
      <text x="25" y="28" fontSize="10">ZONE {i+1}</text>
      <rect x="1" y="94" width="36" height="14" stroke="#73777e" fill="black" />
      <rect x="-7" y="129" width="61" height="32" rx="4" fill="#437654" />
      <path d="M1 145H50" stroke="#122719" strokeWidth="19" strokeDasharray="7 7" />
    </g>)}
  </Panel>;
}

function ReceiverRear({ name }: { name: string }) {
  const xSeries = /X2800H/i.test(name);
  return <svg viewBox="0 0 1000 370" width="100%" height="100%" aria-hidden preserveAspectRatio="none">
    <rect width="1000" height="332" fill="#242529" stroke="#494a4f" strokeWidth="4" rx="9" />
    <path d="M45 350H166M837 350H958" stroke="#151617" strokeWidth="35" />
    <DenonMark x={847} y={74} width={116} />
    {[55,943].map(x => <circle key={x} cx={x} cy="34" r="11" stroke="#dad2b8" strokeWidth="4" fill="#ad864b" />)}
    <Port x={346} y={66} />
    {each(8, i => <g key={i} transform={'translate(' + (402+i*55) + ',0)'}>
      <rect x="-25" y="31" width="52" height="66" fill={i === 6 ? '#ecece7' : '#151518'} stroke="#484858" />
      <path d="M-19 59H19V71L14 76H-14L-19 71Z" stroke="#b8bbbe" strokeWidth="3" fill="#07070a" />
    </g>)}
    <rect x="109" y="154" width="203" height="74" fill="#363739" />
    {each(6, i => <g key={i}>
      <circle cx={126+34*i} cy="175" r="10" stroke="#f5f6f6" strokeWidth="6" />
      <circle cx={126+34*i} cy="209" r="10" stroke="#d24142" strokeWidth="6" />
    </g>)}
    {each(14, i => <g key={i} transform={'translate(' + (133+43*i) + ',276)'}>
      <rect x="-21" y="-46" width="43" height="89" fill={i<10 ? '#101113' : '#88898e'} />
      <rect x="-21" y="-46" width="43" height="8" fill={['#c64037','#e4e4df','#4c9f61','#698aaf','#5695c9','#b48c63','#b48c63'][Math.floor(i/2)]} />
      <circle r="18" stroke="#393839" strokeWidth="2" fill={i%2 ? '#1e1e1f' : '#c12a24'} />
      <circle r="7" stroke="#b99b67" strokeWidth="4" fill="#141515" />
    </g>)}
    {xSeries ? <Inlet x={908} y={189} /> : <circle cx="890" cy="36" r="12" fill="#0a0a0c" stroke="#434448" strokeWidth="6" />}
  </svg>;
}

function Router({ half }: { half: boolean }) {
  const face = <svg data-front="an-220-rt" viewBox="0 0 450 78" width="100%" height="100%"
    preserveAspectRatio="none" className="block" aria-hidden fill="#d3d7df" fontFamily="Arial, sans-serif" fontSize="8">
    <rect x="1" y="1" width="448" height="76" rx="3" fill="#181c21" stroke="#414751" strokeWidth="2" />
    <AraknisMark x={14} y={7} width={90} />
    <OvrCMark x={18} y={54} width={36} />
    <path d="M163 33a4 4 0 1 0 6 0M166 29v7" fill="none" stroke="#dce0e5" strokeWidth="1.6" />
    <circle cx="166" cy="53" r="3.3" fill="#64baff" />
    {['LAN','WAN'].map((label, i) => <g key={label} transform={`translate(${219+i*30} 0)`}>
      <text y="28" textAnchor="middle">{label}</text>
      <circle cy="40" r="2.8" fill="#a2aab5" /><circle cy="53" r="2.8" fill="#a2aab5" />
    </g>)}
    <text x="258" y="42">– 2.5 Gbps</text><text x="258" y="56">– Link/Act</text>
    <text x="440" y="70" textAnchor="end">AN-220-RT</text>
  </svg>;
  if (half) return face;
  return <Panel><svg x="51" y="12" width="360" height="66">{face}</svg></Panel>;
}

export function RackPanelArt({ device, face }: { device: ArtDevice; face: 'front' | 'rear' }) {
  const name = [device.manufacturer, device.model].filter(Boolean).join(' ');
  const text = name + ' ' + (device.category ?? '');
  const tall = (device.ru ?? 1) > 1;
  if (/protech/i.test(text) && /panel|blank/i.test(text)) return <Panel wrap={face === 'front'}>
    {face === 'front' && <ProTechPanel />}
  </Panel>;
  if (/\bvent(?:ed)?\b/i.test(text)) return <Vent rows={tall ? 2 : 1} />;
  if (/\bshel(?:f|ves)\b/i.test(text)) return <Shelf tall={tall} />;
  if (/\bblank|filler/i.test(text)) return <Panel tall={tall} />;
  const accessory = /\b(RMK|rack kit|wall mount|bracket|remote|cord|cable)\b/i.test(name);
  if (face === 'front' && !accessory) {
    if (/\bAN-220-RT\b/i.test(name)) return <Router half={device.width === 'half'} />;
    if (/\bWB-800-FP\b|WattBox.*(?:faceplate|rack display)/i.test(name)) return <Panel><WattBoxDisplay /></Panel>;
    if (/\bWB-OVRC-UPS-(?:1100|1500)-1\b|WattBox.*(?:UPS|battery).*1,?[15]00/i.test(name)) return <Panel tall><BatteryBackup /></Panel>;
  }
  if (/WB-100-RSW-8/i.test(name)) return <WattBox layout="wb8" />;
  const wb = name.match(/\bWB-800-IPVM-(12|6)\b/i);
  if (wb) return <WattBox layout={wb[1] === '12' ? 'wb12' : 'wb6'} />;
  const araknis = name.match(/\bAN-\d+-SW-([FR])-(8|16|24|48)\b/i);
  if (araknis) return <Switch count={Number(araknis[2])} leds={(face === 'front') === (araknis[1]!.toUpperCase() === 'R')} name={device.model} silver={false} />;
  if (face === 'rear') {
    if (/\b(?:apple\s*tv|MN893LL\/A)\b/i.test(name) && !/mount|remote/i.test(name)) {
      const ethernet = /MN893LL\/A|ethernet|128 ?GB/i.test(name) || (device.networkPorts ?? 0) > 0;
      return <svg viewBox="0 0 202 68" width="100%" height="100%" className="block" aria-hidden>
        <rect x="1" y="1" width="200" height="65" rx="9" stroke="#525155" strokeWidth="2" fill="#191a1c" />
        <rect x="32" y="23" width="35" height="21" rx="10" fill="#353539" />
        {[41,58].map(x => <circle key={x} cx={x} cy="33" r="4" fill="#111" stroke="#aaa7a0" strokeWidth="2.5" />)}
        {ethernet && <Port x={101} y={33} flip />}
        <path d="M136 27h31v9l-4 4h-23l-4 -4Z" stroke="#626468" strokeWidth="2" fill="#08080b" />
      </svg>;
    }
    if (/\bAVR[- ]?(?:X2800H|S9[78]0H)\b/i.test(name)) return <ReceiverRear name={name} />;
    if (/\bWB-800-FP\b/i.test(name)) return <Panel>
      <Inlet x={136} y={51} />
      <rect x="613" y="19" width="138" height="52" rx="5" fill="#39805c" />
      <rect x="758" y="19" width="93" height="52" rx="5" fill="#75777b" />
      {each(5, i => <Port key={i} x={637 + i*45 + (i>2 ? 10 : 0)} y={45} />)}
      <path d="M875 31v28M904 31v28" stroke="#a7a7a8" strokeWidth="14" />
      <path d="M875 33v24M904 33v24" stroke="#151517" strokeWidth="8" />
    </Panel>;
    if (/WB-OVRC-UPS-(?:1100|1500)-1/i.test(name)) return <Panel tall>
      <Inlet x={130} y={130} />
      <circle cx="130" cy="53" r="18" stroke="#8f9297" strokeWidth="4" fill="#08090a" />
      {each(12, i => <path key={i} d={'M' + (231+i*14) + ' 16v150'} stroke="#010102" strokeWidth="10" strokeDasharray="9 4" />)}
      <rect x="582" y="52" width="67" height="106" stroke="#646569" fill="#24262a" />
      <Port x={518} y={118} />
      <rect x="507" y="40" width="22" height="22" fill="#040407" stroke="#959899" strokeWidth="3" />
      <rect x="691" y="57" width="59" height="59" fill="#373738" stroke="#98999c" strokeWidth="2" />
      <path d="M707 68v17M734 68v16M720 94v11" stroke="#090909" strokeWidth="7" />
    </Panel>;
    const episode = name.match(/EA-DYN-(8|12|16)D/i);
    if (episode) return <EpisodeRear zones={Number(episode[1]) / 2} />;
    if (/\bAN-220-RT\b/i.test(name)) return <Panel>
      <rect x="591" y="9" width="361" height="72" rx="6" fill="#202123" stroke="#040506" strokeWidth="4" />
      <circle cx="616" cy="46" r="11" fill="#060708" stroke="#b0b5b9" strokeWidth="3" />
      <text x="740" y="23" fontSize="10">LAN</text><text x="804" y="23" fontSize="10">WAN</text>
      <Port x={750} y={46} /><Port x={816} y={46} />
      <rect x="871" y="48" width="20" height="9" rx="3" fill="#070707" stroke="#9da0a4" strokeWidth="2" />
      <circle cx="918" cy="49" r="5" fill="#040405" stroke="#999" strokeWidth="1.5" />
    </Panel>;
    if (/\bCORE[- ]?3\b/i.test(name)) return <svg viewBox="0 0 535 90" width="100%" height="100%" aria-hidden>
      <rect width="535" height="90" fill="#28292e" stroke="#59595b" strokeWidth="3" rx="5" />
      <path d="M46 47h35v26H37V56Z" stroke="#858685" strokeWidth="2" fill="#09090b" />
      <rect x="95" y="35" width="32" height="40" fill="#74a465" />
      <path d="M100 38v35m10 -35v35m10 -35v35" stroke="#101512" strokeWidth="6" strokeDasharray="6 6" />
      {each(6, i => <circle key={i} cx={141+i*20} cy="38" r="7" fill="#151516" stroke="#909495" strokeWidth="3" />)}
      {each(6, i => <circle key={i} cx={143+i*26} cy="63" r="9" fill={i%2 ? '#b43031' : '#17181a'} stroke="#d2d2d4" strokeWidth="3" />)}
      <path d="M293 43v29m28 -11h31" stroke="#acaead" strokeWidth="10" />
      <circle cx="394" cy="62" r="6" fill="#06070b" stroke="#b8b8bd" />
      <Port x={432} y={59} /><Port x={470} y={59} />
      <circle cx="512" cy="58" r="7" fill="#c8ad69" />
    </svg>;
    if (/LUM-221-NVR-8CH/i.test(name)) return <Panel>
      <path d="M70 14h243M70 32h237M70 50h220M70 68h241" stroke="#090a0b" strokeWidth="12" strokeDasharray="7 5" />
      <rect x="373" y="19" width="108" height="53" rx="3" fill="#6fa563" />
      <path d="M376 31h100M376 58h100" stroke="#0c1b11" strokeWidth="16" strokeDasharray="9 6" />
      {each(8, i => <Port key={i} x={508 + 32 * (i%4)} y={i<4 ? 30 : 60} flip={i<4} />)}
      <circle cx="649" cy="30" r="10" fill="#922c27" stroke="#dadada" strokeWidth="4" />
      <circle cx="649" cy="60" r="10" fill="#0b0c0d" stroke="#dadada" strokeWidth="4" />
      <rect x="681" y="23" width="83" height="18" rx="4" stroke="#999" strokeWidth="4" fill="#131314" />
      <rect x="712" y="55" width="50" height="13" rx="3" fill="#316aa5" />
      <rect x="812" y="38" width="36" height="29" fill="#010203" stroke="#999" strokeWidth="3" />
      <Port x={891} y={54} />
    </Panel>;
    return <Panel tall={tall}>
      {each(2, i => <path key={i} d={'M' + (i ? 802 : 78) + ' ' + (tall ? 90 : 45) + 'h120'} stroke="#060709" strokeWidth={tall ? 115 : 56} strokeDasharray="7 6" />)}
      <rect x="229" y={tall ? 54 : 19} width="543" height={tall ? 72 : 52} fill="#34373a" stroke="#55585e" />
      <text x="500" y={tall ? 98 : 53} textAnchor="middle" fontSize={name.length > 33 ? 16 : 22}>{name.slice(0,56)}</text>
    </Panel>;
  }
  if (/\bCORE[- ]?110f\b/i.test(name)) return <Panel>
    <QscMark x={121} y={15} width={83} />
    <text x="121" y="49" fontSize="10" fontWeight="bold" letterSpacing="2">Q-SYS</text>
    <text x="121" y="65" fontSize="15" fontWeight="bold">CORE 110f</text>
    <rect x="867" y="25" width="26" height="12" fill="#6ed3ff" />
    <circle cx="900" cy="56" r="11" stroke="#55565a" strokeWidth="3" fill="#202022" />
  </Panel>;
  if (/\bUDM\b|Dream Machine/i.test(name)) return <Gateway />;
  const unifi = name.match(/\bUSW(?:-PRO)?(?:-MAX)?-(8|16|24|48)\b/i);
  if (unifi) return <Switch count={Number(unifi[1])} leds={false} name={device.model} silver />;
  if (/\bSonos[- ](?:Amp|Port)\b/i.test(name)) return <svg width="100%" height="100%" viewBox="0 0 360 100" aria-hidden>
    <rect x="2" y="2" width="356" height="96" rx="10" fill="#202123" stroke="#414347" strokeWidth="3" />
    <path d="M180 2v15" stroke="#fcfdff" strokeWidth="3" />
    {/amp/i.test(name) && <text x="180" y="62" textAnchor="middle" fontSize="18" fill="#d7d7d7">∷　　 ▶Ⅱ　　 ∷</text>}
  </svg>;
  const amp = text.match(/\bEA-(DYN|RSP)-(\d+)D/i);
  if (amp || /\bamp(?:lifier|lification)?\b/i.test(text)) {
    const n = amp ? Number(amp[2]) / (amp[1]!.toUpperCase() === 'DYN' ? 2 : 1) : 0;
    return <Amplifier name={name.slice(0,24)} channels={Math.min(16,n)} episode={!!amp || /episode/i.test(name)} />;
  }
  if (!accessory && /\b(?:Araknis|AN-\d{3}-)/i.test(name)) return <Panel tall={tall}>
    <AraknisMark x={62} y={11} width={72} />
    <text x="939" y={tall ? 159 : 76} textAnchor="end" fontSize="15">{device.model}</text>
  </Panel>;
  // Don't invent a connection layout when we only know a brand or category.
  return <Panel tall={tall}>
    <text x="500" y={tall ? 100 : 55} textAnchor="middle" fontSize={name.length > 33 ? 20 : 27} fill="#e0e3e6">{name.slice(0,59)}</text>
  </Panel>;
}
