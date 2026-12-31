import { rackArtwork } from '@shared/rack-art';
import type { ArtDevice } from './EquipmentArt';
import { Panel, Port } from './RackPanelArt';

type Receiver = 'BLX4R' | 'SLXD4' | 'SLXD4D' | 'SLXD4D+';
function receiver(key: string): Receiver | undefined {
  switch (key) {
    case 'blx24r-sm58-h10': return 'BLX4R';
    case 'slxd24-b58-h55': return 'SLXD4';
    case 'slxd14d-h55':
    case 'slxd24d-sm58': return 'SLXD4D';
    case 'slxd24d-b58-g57': return 'SLXD4D+';
  }
}

export function wirelessArt(device: ArtDevice, face: 'front' | 'rear') {
  const key = rackArtwork(device).artKey;
  if (!key) return;
  const rear = face === 'rear';
  const tag = rear ? { 'data-rear': key } : { 'data-front': key };
  if (key === 'blx14-sm31-h11') {
    return <svg {...tag} aria-hidden="true" width="100%" height="100%" className="pointer-events-none block"
      preserveAspectRatio="xMidYMax meet" viewBox={device.width === 'full' ? '-270 0 930 90' : '-30 0 450 90'}
      fontFamily="Arial, sans-serif" fill="#e2e6eb"><Tabletop rear={rear} /></svg>;
  }
  const model = receiver(key);
  if (!model) return;
  // A single half-width chassis sits beside the long blank rack ear. Flip its
  // position at the rear, keeping the connector legends in reading order.
  const wide = model === 'SLXD4D';
  const width = wide ? 816 : 408;
  return <Panel wrap>
    {[63, 937].map(x => <circle key={x} cx={x} cy="45" r="13" fill="#101216" stroke="#3c4149" strokeWidth="2"/>)}
    <g {...tag} transform={'translate(' + (rear && !wide ? 500 : 92) + ' 0)'} data-receiver={model}>
      <rect x="1" y="2" width={width - 2} height="86" rx="5" fill="#101114" stroke="#35383e" strokeWidth="2" />
      {rear ? <Rear model={model} width={width} /> : <>
        {model === 'BLX4R' ? <Analog /> : <>
          <Digital split={model === 'SLXD4D+'} />
          {wide && <g transform="translate(408 0)"><Digital second /></g>}
          <Power x={width - 34} />
        </>}
        <Mark model={model} />
      </>}
    </g>
  </Panel>;
}

function Mark({ model }: { model: string }) {
  return <g fill="#e2e4e8">
    <text x="7" y="17" fontSize="12" fontStyle="italic" fontWeight="1000" textLength="48" lengthAdjust="spacingAndGlyphs">SHURE</text>
    <text x="60" y="17" fontSize="10">{model}</text>
  </g>;
}

function Power({ x }: { x: number }) {
  return <g transform={'translate(' + x + ' 54)'}>
    <circle r="13" fill="#131416" stroke="#53575e" strokeWidth="2" />
    <path d="M0 -7v7M-4 -4a6 6 0 1 0 8 0" fill="none" stroke="#e1e4e9" strokeWidth="1.6" />
  </g>;
}

function Digital({ split, second }: { split?: boolean; second?: boolean }) {
  return <g>
    <rect x="205" y="4" width="200" height="82" rx="2" fill="#232428" />
    {!second && <><circle cx="27" cy="45" r="3" fill="#ec6057"/><rect x="19" y="59" width="17" height="9" rx="2" fill="#6d2027"/></>}
    <rect x="53" y="33" width="138" height="40" rx="2" fill="#152442" stroke="#535e8d" strokeWidth="2" />
    {(split ? [1, 2] : [second ? 2 : 1]).map(n => <g key={n} transform={'translate(' + (split && n === 2 ? 123 : 55) + ' 35)'}>
      <text x="5" y="12" fontSize="9" fill="#f0f4ff">CH {n}</text>
      {Array.from({ length: 7 }, (_, i) => <rect key={i} x={i * 5 + 5} y={31 - i * 2} height={3 + i * 2} width="3.5" fill="#acd5f4" />)}
      {split ? <path d="M65 0v36M57 3v29" stroke="#a6b9db" strokeWidth="1.5" /> :
        <><text x="44" y="27" fontSize="20" fontWeight="bold" fill="#f3f8fc">01 · 0{n}</text>
          <path d="M116 6h10v26h-10zM119 11v19m4 -19v19" stroke="#c4d7eb" strokeWidth="2" fill="none" /></>}
    </g>)}
    {['exit', 'sync'].map((label, i) => <g key={label} transform={'translate(225 ' + (36 + i * 25) + ')'}>
      <rect width="27" height="12" rx="3" fill="#111216" stroke="#46484e" />
      <text x="13.5" y="8.5" textAnchor="middle" fontSize="7">{label}</text>
    </g>)}
    <text x="260" y="56" fontSize="7">push —</text>
    <circle cx="305" cy="54" r="21" fill="#161719" stroke="#090a0c" strokeWidth="3" />
    <circle cx="305" cy="54" r="17" fill="#303236" stroke="#515358" strokeWidth="2" />
  </g>;
}

function Analog() {
  return <>
    <rect x="12" y="26" width="53" height="56" rx="2" fill="#1b1c1f"/>
    <rect x="32" y="59" width="14" height="6" rx="2" fill="#b0bcc2" />
    <path d="M147 30h111v47H147Z" fill="#bccbcf" stroke="#40464c" strokeWidth="3" />
    <g fill="#141618">
      <text x="155" y="42" fontSize="8">group　channel</text>
      <text x="156" y="68" fontSize="26">A　1</text>
      {[228,242].map(x => <path key={x} d={'M' + x + ' 38v32'} stroke="#273232" strokeDasharray="3 1" strokeWidth="9" />)}
    </g>
    {['group', 'channel'].map((s,i) => <g key={s} transform={'translate(' + (301 + i * 31) + ' 54)'}>
      <text y="-16" fontSize="7" textAnchor="middle">{s}</text>
      <circle r="9" stroke="#61656a" strokeWidth="2" fill="#272a2e" />
    </g>)}
    <Power x={374} />
  </>;
}

function Jack({ x, label, y = 54 }: { x: number; label: string; y?: number }) {
  return <g transform={'translate(' + x + ' ' + y + ')'} data-jack={label}>
    <circle r="12" fill="#121416" stroke="#877e72" strokeWidth="3" />
    <circle r="8" fill="#040506" stroke="#e0d7bf" strokeWidth="2"/>
    {label === 'DC' && <circle r="3" fill="#dbbc8c" />}
    <text y="23" fontSize="8" textAnchor="middle">{label}</text>
  </g>;
}

function Output({ x, label, y = 42 }: { x: number; label: string; y?: number }) {
  return <g transform={'translate(' + x + ' ' + y + ')'} data-jack="xlr">
    <circle r="24" fill="#121417" stroke="#5a5c60" strokeWidth="2"/>
    <circle r="18" fill="#07080a" stroke="#2d3135" strokeWidth="2"/>
    <path d="M-8 -2h1M7 -2h1M0 7h1" stroke="#dcb779" strokeWidth="4" strokeLinecap="round"/>
    <path d="M-20 -21h1M19 21h1" stroke="#87898b" strokeWidth="6" strokeLinecap="round"/>
    <text y="35" textAnchor="middle" fontSize="9">{label}</text>
  </g>;
}

// On both dual receivers channel 2 is the left-hand output when viewed from the rear.
function Rear({ model, width }: { model: Receiver; width: number }) {
  const wide = model === 'SLXD4D';
  const plus = model === 'SLXD4D+';
  const analog = model === 'BLX4R';
  return <g fill="#161719">
    <rect x="14" y="14" width={width - 28} height="70" fill="#bfc1c5" rx="2"/>
    {[35, width - 35].map((x, i) => <g key={x} transform={'translate(' + x + ' 55)'} data-jack="bnc">
      <text y="-23" textAnchor="middle" fontSize="8">antenna {i ? 'A' : 'B'}</text>
      <circle r="19" stroke="#343637" fill="#dad8d3" strokeWidth="2"/>
      <circle r="14" stroke="#686766" fill="#aea7a0" strokeWidth="3"/>
      <circle r="8" fill="#d9dad7" stroke="#fff" strokeWidth="2"/><circle r="3" fill="#816644"/>
    </g>)}
    <Jack x={wide ? 130 : 85} label="DC"/>
    {analog ? <>
      <rect x="110" y="31" width="10" height="39" rx="4" stroke="#242426" fill="#73777a" />
      <circle cx="290" cy="54" r="8"/><path d="M286 58l8 -8" stroke="#c7cace" strokeWidth="2"/>
      <text x="290" y="77" fontSize="8" textAnchor="middle">level</text>
    </> : <Port x={wide ? 403 : 126} y={54} />}
    {(wide || plus) && <><Output x={wide ? 198 : 174} label="output 2"/><Jack x={wide ? 250 : 221} label="inst / aux"/></>}
    <Output x={wide ? 606 : plus ? 268 : analog ? 202 : 232} label={wide || plus ? 'output 1' : 'mic out'} />
    <Jack x={wide ? 657 : plus ? 315 : analog ? 256 : 285} label="inst / aux" />
    {wide && <text x="305" y="26" fontWeight="bold" fontSize="11">SHURE　SLXD4D</text>}
  </g>;
}

function Tabletop({ rear }: { rear: boolean }) {
  return <g data-receiver="BLX4">
    <rect x="2" y="7" width="386" height="80" rx="15" fill="#242629" stroke="#484b52" strokeWidth="2"/>
    <rect x="42" y="14" width="306" height="65" rx="3" fill={rear ? '#a6a8aa' : '#17181b'} />
    {rear ? <g fill="#161719">
      <Jack x={78} label="DC" y={51}/><rect x="118" y="36" width="11" height="41" rx="3" />
      <Output x={196} label="mic out" y={39}/><Jack x={258} label="inst out" y={51}/>
      <rect x="288" y="25" width="51" height="45" fill="#e4e5e6"/>
    </g> : <>
      <g transform="translate(46 13) scale(.86)"><Mark model="BLX4"/></g>
      <circle cx="129" cy="50" r="3" fill="#72c478"/><circle cx="155" cy="50" r="3" fill="#72c478"/>
      <text x="119" y="33" fontSize="8">audio　ready</text>
      <rect x="176" y="34" width="40" height="31" rx="4" fill="#09090b"/>
      <text x="182" y="58" fill="#76d599" fontSize="23">A1</text>
      <text x="225" y="33" fontSize="7">group　channel</text>
      {[234,264].map(x => <circle key={x} cx={x} cy="52" r="8" fill="#3c4046" stroke="#5e636a" />)}
      <Power x={309}/>
    </>}
  </g>;
}
