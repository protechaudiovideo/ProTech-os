import { useId } from 'react';
import { Button } from '@/components/ui/button';
import { gangLabel, type Gang, type Plate } from '@shared/layout/plate';

// Diagram coordinates are relative to a 72-unit gang. This is a front view,
// independent of physical cutout measurements and of the symbol's plan size.
const finishes: Record<string, string> = {
  white: '#fafbfc', ivory: '#eee3c6', almond: '#e1cfaf', 'light almond': '#efe4d4',
  gray: '#a6abb2', grey: '#a6abb2', brown: '#674f41', black: '#30333a',
  red: '#b63a30', bronze: '#816247', graphite: '#4e535b', brass: '#be9c60',
};

function Socket({ y, dark }: { y: number; dark: boolean }) {
  return <g transform={`translate(36 ${y})`} fill="#141920" stroke={dark ? '#666c73' : '#a2a6aa'} strokeWidth=".9">
    <rect x="-11" y="-9" width="4" height="12" rx="1" />
    <rect x="7" y="-8" width="4" height="10" rx="1" />
    <path d="M-4 13v-3a4 4 0 0 1 8 0v3Z" />
  </g>;
}

function Screw({ y }: { y: number }) {
  return <g transform={`translate(36 ${y})`}>
    <circle r="3.3" fill="#dddfe2" stroke="#9da3ac" strokeWidth=".8" />
    <path d="M0 -2.4V2.4" stroke="#899098" strokeWidth=".9" />
  </g>;
}

export function GangFace({ gang }: { gang: Gang }) {
  const uid = useId().replace(/:/g, '');
  const color = gang.color?.trim().toLowerCase() ?? '';
  const fill = finishes[color] ?? '#f8f9fb';
  const dark = ['black','brown','graphite','red','bronze'].includes(color);
  const line = dark ? '#9ba2ab' : '#afb6bc';
  const ink = dark ? '#e7edf1' : '#48525d';
  const legacy = gang.face === 'legacy';
  const dimmer = gang.kind === 'dimmer' || gang.kind === 'lutron_dimmer';
  const lutron = gang.kind.startsWith('lutron_');
  const outlet = gang.kind === 'gfci' || gang.kind === 'standard';
  const duplex = legacy && gang.kind === 'standard';
  const gradient = `url(#${uid})`;
  const rocker = gang.kind === 'switch' || gang.kind === 'lutron_switch' || dimmer;
  return <g>
    <defs>
      <linearGradient id={uid} x2="0" y2="1">
        <stop stopColor="#ffffff" stopOpacity=".22" />
        <stop offset=".86" stopColor={fill} stopOpacity=".05" />
        <stop offset="1" stopColor="#20262d" stopOpacity=".12" />
      </linearGradient>
    </defs>
    {gang.kind === 'blank' ? <><Screw y={17}/><Screw y={107}/></> : duplex ?
      <>{[41,83].map(y => <g key={y} transform={`translate(0 ${y})`}>
        <path d="M24 -17H48Q67 0 48 17H24Q5 0 24 -17Z" fill={fill} stroke={line} strokeWidth="1.5"/>
        <Socket y={0} dark={dark}/>
      </g>)}<Screw y={62}/></> : legacy && rocker ?
      <><Screw y={23}/><Screw y={101}/>
        <rect x="26" y="43" width="20" height="38" fill="#4c555f" rx="3"/>
        <path fill={fill} stroke={line} d="M29 49L32 42H40L43 49V66L40 71H32L29 66Z"/>
        <path d="M29 49H43" stroke={line}/>
      </> :
      <>
        <rect x="12" y="20" width="48" height="86" rx="3.5" fill="#65717c" opacity=".26"/>
        <rect x="12" y="18" width="48" height="86" rx="3" fill={fill} stroke="#7b858f" strokeWidth="1.3"/>
        <rect x="13" y="19" width="46" height="84" rx="2" fill={gradient}/>
        {outlet ? <>
          <Socket y={37} dark={dark}/><Socket y={84} dark={dark}/>
          {gang.kind === 'gfci' && <>
            <rect x="20" y="50" width="32" height="21" fill="#414950" rx="1.7"/>
            {['RESET','TEST'].map((word,i) => <g key={word} transform={`translate(36 ${56 + i*9})`}>
              <rect x="-15" y="-4" width="30" height="8" rx=".8" fill={fill}/>
              <text textAnchor="middle" y="2" fontSize="5.5" fontWeight="700" fill={ink}>{word}</text>
            </g>)}
            <circle cx="17" cy="66" r="1.6" fill="#3b9d6a"/>
          </>}
        </> : rocker ? <>
          <rect x="15" y="22" width={dimmer ? 33 : 42} height="75" rx="1.5" fill={gradient} stroke={line} />
          <path d={dimmer ? 'M16 91H47' : 'M16 91H56'} stroke={line}/>
          {dimmer && <>
            <rect x="51" y="27" width="3.5" height="63" rx="1.7" fill={ink} opacity=".68"/>
            <rect x="48" y="45" width="9" height="17" rx="2" fill={fill} stroke={line}/>
            {[50,53,56].map(y => <path key={y} d={`M50 ${y}h5`} stroke={line}/>)}
          </>}
          {lutron && <><rect x="19" y="26" width="3" height="6" rx="1.5" fill="#5cad86"/>
            <text x="36" y="102" fontSize="4.5" textAnchor="middle" fontWeight="600" fill={ink}>LUTRON</text></>}
        </> : gang.kind === 'lutron_control' ?
          [23,42,61,80].map(y => <g key={y}>
            <rect x="16" y={y} width="40" height="17" rx="1" fill={gradient} stroke={line}/>
            <circle cx="21" cy={y+8.5} r="1.5" fill="#56ac89"/>
          </g>) : <text x="36" y="64" textAnchor="middle" fontSize="8" fontWeight="600" fill={ink}>Custom</text>}
      </>}
  </g>;
}

export function PlateFace({ plate, selected, onSelect }: { plate: Plate; selected: number; onSelect: (index: number) => void }) {
  const uid = useId().replace(/:/g, '');
  const width = plate.gangs.length * 72 + 12;
  return <div className="overflow-x-auto rounded-surface bg-surface-sunk p-2">
    <div className="relative mx-auto" style={{ width: '100%', minWidth: width * .56, maxWidth: width * 1.14 }}>
      <svg viewBox={`0 0 ${width} 151`} width="100%" aria-hidden="true" className="block">
        <defs>
          <linearGradient id={uid} x2=".32" y2="1">
            <stop stopColor="#ffffff"/><stop offset="1" stopColor="#e5e9ed"/>
          </linearGradient>
        </defs>
        <rect x="1" y="5" width={width-2} height="123" fill="#788494" opacity=".32" rx="8"/>
        <rect x="1" y="1" width={width-2} height="123" fill={`url(#${uid})`} stroke="#b2bac3" rx="8"/>
        <rect x="4" y="3" width={width-8} height="117" fill="none" stroke="#ffffff" rx="6"/>
        {plate.gangs.map((gang,i) => <g key={gang.id} transform={`translate(${6+72*i} 0)`}>
          <GangFace gang={gang}/>
          {i===selected && <>
            <rect x="7" y="11" width="58" height="101" rx="7" fill="none" stroke="var(--action-blue)" strokeWidth="2"/>
            <circle cx="36" cy="140" r="10" fill="var(--action-blue)"/>
          </>}
          <text x="36" y="144" textAnchor="middle" fontWeight="600" fontSize="12" fill={i===selected ? '#fff' : 'currentColor'}>{i+1}</text>
        </g>)}
      </svg>
      <div className="absolute inset-y-0 grid" style={{ insetInline: (600/width)+'%', gridTemplateColumns: 'repeat('+plate.gangs.length+',1fr)' }}>
      {plate.gangs.map((gang,i) => <Button key={gang.id} surface="document" type="button"
        aria-label={`Gang ${i+1}, ${gangLabel(gang)}`} data-testid={`plate-gang-${i+1}`} aria-pressed={selected===i}
        onClick={() => onSelect(i)}/>)}
      </div>
    </div>
  </div>;
}
