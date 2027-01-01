import { Button } from '@/components/ui/button';
import type { SignalUnit } from '@shared/signal-types';
import { terminalLayout, type Jack, type Socket } from './terminal-layout';

const ink = '#080b0f';
const silver = '#c0c6cb';
const brass = '#c6a269';

function Ring({ x=0, y=0, color=silver }: { x?: number; y?: number; color?: string }) {
  return <g transform={`translate(${x} ${y})`}>
    <circle r="18" stroke="#0d1116" strokeWidth="3" fill={color}/>
    <circle r="10" stroke="#414752" strokeWidth="2" fill={ink}/>
    <circle r="6" fill="none" stroke="#23272d"/>
  </g>;
}

function Connector({ jack, text }: { jack: Jack; text: string }) {
  switch (jack) {
    case 'db9': return <>
      <path d="M-44 -17H44L36 17H-36Z" fill={ink} stroke={silver} strokeWidth="4"/>
      {Array.from({length:9},(_,i)=><circle key={i} cx={i<5?i*14-28:(i-5)*14-21} cy={i<5?-6:6} r="3" fill={brass}/>)}
    </>;
    case 'usb-v': return <g transform="rotate(-90)"><Connector jack="usb-a" text={text}/></g>;
    case 'ac-three': return <>
      <rect x="-45" y="-31" width="90" height="62" rx="5" fill={ink} stroke="#717780" strokeWidth="3"/>
      <path d="M-22 5V20M0 -18V-3M22 5V20" stroke={silver} strokeWidth="6"/>
    </>;
    case 'hdmi-v': return <g transform="rotate(-90) scale(1.35)"><Connector jack="hdmi" text={text}/></g>;
    case 'iec-v': return <g transform="rotate(-90)"><Connector jack="iec" text={text}/></g>;
    case 'ac-pair': return <>
      <path d="M-24 0A30 30 0 1 1 24 0A30 30 0 1 1 -24 0Z" fill={ink} stroke={silver} strokeWidth="3"/>
      <path d="M0 -30V-15M0 15V30" stroke={silver} strokeWidth="7"/>
    </>;
    case 'knob': return <>
      <circle r="30" fill={ink} stroke="#979899" strokeWidth="3"/>
      <path d="M0 -30V-10" stroke={silver} strokeWidth="4"/>
    </>;
    case 'dip': return <>
      <rect x="-48" y="-16" width="96" height="32" fill={ink}/>
      <path d="M-46 0H48" stroke="#888a8d" strokeWidth="14" strokeDasharray="7 5"/>
    </>;
    case 'hdmi': return <>
      <path d="M-43 -15H43V6L34 15H-34L-43 6Z" fill={ink} stroke={silver} strokeWidth="3" strokeLinejoin="round"/>
      <path d="M-32 -2H32" stroke="#363a40" strokeWidth="8"/>
      <path d="M-30 1H30" stroke={brass} strokeWidth="3" strokeDasharray="2 1"/>
    </>;
    case 'rj45': return <>
      <rect x="-34" y="-26" width="68" height="52" stroke={silver} strokeWidth="3" fill={ink}/>
      <path d="M-29 -18H-15V-10H15V-18H29M-29 14V-11M29 14V-11" stroke="#30353a" strokeWidth="4" fill="none"/>
      <path d="M-19 14H21" stroke={brass} strokeDasharray="3 2" strokeWidth="11"/>
      <path d="M-31 22H-19M19 22H31" stroke="#677670" strokeWidth="4"/>
    </>;
    case 'ir': return <Ring color="#949da6"/>;
    case 'dc': return <>
      <path d="M-26 0L-13 -22H13L26 0L13 22H-13Z" fill="#6e7379" stroke={silver} strokeWidth="2"/>
      <Ring/><circle r="4" fill={brass}/>
    </>;
    case 'optical': return <>
      <rect x="-23" y="-23" width="46" height="46" fill={ink} stroke="#7d828a" strokeWidth="2"/>
      <path d="M-16 -19H16V9L8 17H-8L-16 9Z" fill="#292d31" stroke="#464a52" strokeWidth="2"/>
    </>;
    case 'line': return <><Ring x={-28} color="#eeebe4"/><Ring x={28} color="#dd423a"/></>;
    case 'coax': return <Ring color={text==='IN' ? '#df9041' : '#c3b7a0'}/>;
    case 'posts': return <>
      <Ring x={-22} color="#ba373b"/><Ring x={22} color="#72777c"/>
      <path d="M-28 -27H-16M-22 -33V-21M16 -27H28" stroke={silver} strokeWidth="3"/>
    </>;
    case 'iec': return <>
      <path d="M-38 -26H38V12L24 26H-24L-38 12Z" fill={ink} stroke="#717780" strokeWidth="3"/>
      <path d="M-21 -16V2M0 -2V16M21 -16V2" stroke={silver} strokeWidth="6"/>
    </>;
    case 'usb-c': return <rect x="-36" y="-10" width="72" height="20" rx="10" stroke={silver} strokeWidth="5" fill={ink}/>;
    case 'usb-b': return <>
      <path d="M-28 28V-14L-15 -28H15L28 -14V28Z" stroke={silver} strokeWidth="4" fill={ink}/>
      <rect x="-19" y="-6" width="38" height="20" fill="#496fa3"/>
    </>;
    case 'usb-a': return <>
      <rect x="-43" y="-14" width="86" height="28" fill={ink} stroke={silver} strokeWidth="4"/>
      <path d="M-38 -6H38" stroke="#416da9" strokeWidth="9"/>
    </>;
    case 'phoenix': case 'gpio': case 'input': case 'output': {
      const count = jack==='gpio' ? 8 : jack==='input' ? 3 : 2;
      const pitch = 96/count;
      return <>
        <rect x="-48" y="-24" width="96" height="48" fill={jack==='phoenix' ? '#383b40' : jack==='output' ? '#3d7952' : '#61966c'}/>
        {Array.from({length:count},(_,i)=><g key={i} transform={`translate(${(i+.5)*pitch-48} 0)`}>
          <rect x={-pitch*.4} y="-16" width={pitch*.8} height="32" fill={ink}/>
          <circle r={Math.min(6,pitch/5)} fill={brass}/>
        </g>)}
      </>;
    }
    case 'serial': return <>
      <rect x="-32" y="-19" width="64" height="38" fill="#42775c" stroke="#7fa98d" strokeWidth="2"/>
      {[-20,0,20].map(x=><g key={x}>
        <rect x={x-8} y="-13" width="16" height="26" fill={ink}/>
        <circle cx={x} r="3" fill={brass}/>
      </g>)}
    </>;
  }
}

function Terminal({ s }: { s: Socket }) {
  if (s.jack==='vent') return <g>
    {Array.from({length:Math.floor(s.h/10)},(_,i)=><path key={i}
      d={`M${s.x-s.w/2+(i%2)*4} ${s.y-s.h/2+6+i*10}h${s.w-5}`} stroke={ink} strokeWidth="7" strokeDasharray="8 3"/>)}
  </g>;
  if (s.jack==='rca' || s.jack==='stereo') return <g transform={`translate(${s.x} ${s.y})`}>
    <g transform={s.jack==='rca' ? 'scale(.56)' : 'scale(.56 -.56)'}><Ring y={-24} color="#c54b42"/><Ring y={24} color="#eae4d5"/></g>
    <text y="33" fontSize="7">{s.text}</text>
  </g>;
  const font = Math.min(17, s.h*.18, s.w / (.65*Math.max(4,s.text.length)));
  const scale = Math.min((s.w-4) / 100, (s.h - (s.text ? font*1.5 : 0)) / 68);
  return <g transform={`translate(${s.x} ${s.y})`}>
    <g transform={`translate(0 ${s.text ? -font*.55 : 0}) scale(${scale})`}><Connector jack={s.jack} text={s.text}/></g>
    {s.text && <text y={s.h*.37} fontSize={font} fontWeight="600">{s.text}</text>}
  </g>;
}

export function hasTerminalFace(unit: SignalUnit) {
  return !!terminalLayout(unit);
}

export function TerminalFace({unit,selected,disabled,onSelect}: {
  unit: SignalUnit; selected: string; disabled: boolean; onSelect: (id: string) => void;
}) {
  const layout = terminalLayout(unit);
  if (!layout) return null;
  const {width,height,sockets,split} = layout;
  return <div className="relative" role="group" data-testid="terminal-face"
    aria-label={unit.label+' · '+layout.name} style={{aspectRatio: width+' / '+height}}>
    <svg className="absolute inset-0" width="100%" height="100%" viewBox={`0 0 ${width} ${height}`}
      aria-hidden="true" fill="#e1e4e7" textAnchor="middle" fontFamily="Arial, sans-serif">
      <rect x="2" y="2" width={width-4} height={height-4} rx="6" fill="#20242a" stroke="#515760" strokeWidth="4"/>
      {split && <path d={`M${split} 0V${height}`} stroke={ink} strokeWidth="14"/>}
      {sockets.map((s,i)=><Terminal key={i} s={s}/>)}
    </svg>
    {sockets.map(({id,x,y,w,h,roles})=>{
      const port = id && unit.ports.find(p=>p.id===id);
      if (!port) return null;
      const pressed = selected === port.id || !!roles?.includes(selected);
      return <div key={id} className="absolute" style={{
        left:(x-w/2)/width*100+'%',top:(y-h/2)/height*100+'%',width:w/width*100+'%',height:h/height*100+'%',
      }}>
        <Button type="button" surface="cell" data-tap="inline" className="absolute inset-0 group"
          data-testid={'face-'+id} disabled={disabled} aria-pressed={pressed} aria-label={port.label}
          title={port.label} onClick={()=>onSelect(port.id)}>
          <span className="absolute inset-0 rounded-sm group-aria-pressed:bg-brand/20 group-aria-pressed:ring-1 group-aria-pressed:ring-inset group-aria-pressed:ring-brand group-focus-visible:outline-2 group-focus-visible:outline-white"/>
        </Button>
      </div>;
    })}
  </div>;
}
