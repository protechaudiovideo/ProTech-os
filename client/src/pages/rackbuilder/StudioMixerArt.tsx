import type { ReactNode } from 'react';
import { rackArtwork } from '@shared/rack-art';
import type { ArtDevice } from './EquipmentArt';
import { Panel, Port } from './RackPanelArt';

const repeat = (count: number, draw: (i: number) => ReactNode) => Array.from({length: count}, (_, i) => draw(i));
const black = '#0c0d10', metal = '#36383d', green = '#4fd275';

export function studioMixerArt(device: ArtDevice, face: 'front' | 'rear') {
  const key = rackArtwork(device).artKey;
  if (!key || !['x32-rack', 'xr18', 'csma-2120'].includes(key)) return;
  const front = face === 'front';
  return <Panel rowHeight={key === 'csma-2120' ? 90 : 270}>
    <g fontSize="8" textAnchor="middle" data-front={front ? key : undefined} data-rear={!front ? key : undefined}>
      {key === 'csma-2120' ? <Csma front={front}/> : key === 'xr18' ? <Air front={front}/> :
        <g transform="translate(12 1) scale(1.19)">{front ? <Console/> : <ConsoleRear/>}</g>}
    </g>
  </Panel>;
}

function Mark({x, y, dark}: {x: number; y: number; dark?: boolean}) {
  return <g transform={'translate('+x+' '+y+')'} fill={dark ? '#222326' : '#dcdee1'}>
    <path d="M-19 10L0-16L19 10ZM-7 4C3-14 13-5 0 4Q-6 8-7 4" stroke={dark ? '#222326' : '#dcdee1'} fill="none" strokeWidth="1.6"/>
    <text y="21" fontSize="10">behringer</text>
  </g>;
}

function Jack({x,y,kind}: {x:number; y:number; kind:'in'|'out'|'combo'|'trs'|'midi'}) {
  if (kind === 'trs') return <circle cx={x} cy={y} r="8" fill={black} stroke="#dfdbd5" strokeWidth="4"/>;
  return <g data-connector={kind} transform={'translate('+x+' '+y+')'}>
    <circle r="18" fill="#18191a" stroke={kind==='midi' ? '#dcdcdc' : black} strokeWidth="2"/>
    {kind==='in' && <rect x="-8" y="-22" width="16" height="8" rx="2" fill="#939699"/>}
    <circle r="13" fill={kind==='out' ? black : '#46464b'}/>
    {kind==='combo' && <circle r="6" fill={black}/>}
    {(kind==='midi' ? [[-9,0],[-6,6],[0,9],[6,6],[9,0]] : [[-6,-3],[6,-3],[0,5]]).map(([cx,cy],i)=>
      <circle key={i} cx={cx} cy={cy} r={kind==='combo'?4:2.3} fill={kind==='out' ? '#cfbd94' : black}/>)}
  </g>;
}

function AudioPort({x,y,kind}: {x:number; y:number; kind:'aes50'|'ultranet'}) {
  return <g transform={'translate('+x+' '+y+')'} data-jack={kind}>
    <rect x="-15" y="-13" width="30" height="26" fill="#82878d" stroke="#cecfd4"/>
    <path d="M-12-10H12V5H6V10H-6V5H-12Z" fill={black}/>
  </g>;
}

function Iec({x,y}: {x:number;y:number}) {
  return <g transform={'translate('+x+' '+y+')'}>
    <rect width="50" height="35" x="-25" y="-17" fill="#131419" stroke="#56595b" rx="3"/>
    <path d="M-20 12V-4L-12-12H12L20-4V12Z" fill="#060607" stroke="#97999c"/>
    <path d="M-11 1v6M0-7v6M11 1v6" stroke="#d0d3d6" strokeWidth="3"/>
  </g>;
}

// The X32 connection bank is numbered from the right as viewed from the rear.
function ConsoleRear() {
  return <>
    <rect x="43" y="2" width="734" height="221" fill={metal} />
    {repeat(16,i=>{
      const x=751-i%8*44.6, y=i<8?51:117;
      return <g key={i}><Jack x={x} y={y} kind="in"/><text x={x} y={i<8?20:148}>IN {i+1}</text>
        <circle cx={x-18} cy={y+16} r="2" fill={i%3===1?'#f64646':black}/></g>;
    })}
    {repeat(8,i=><g key={i}><Jack x={388-i*44.5} y={117} kind="out"/><text x={388-i*44.5} y="148">OUT {i+1}</text></g>)}
    <path d="M51 87H411V151H51ZM414 12H773V151H414ZM51 12H411V84H51ZM144 12V84" stroke="#a4a8ad" fill="none"/>
    <Jack x={75} y={49} kind="in"/><text x="75" y="21">TALKBACK</text><text x="118" y="21">MONITOR</text>
    {[0,1].map(i=><g key={i}>
      <Jack x={119} y={35+i*34} kind="trs"/>
      <text x="185" y={i?80:21}>AUX {i?'OUT':'IN'}</text>
      {[169,256,289,322,355,388].map(x=><Jack key={x} x={x} y={34+i*32} kind="trs"/>)}
      {['#cd372f','#e4e3df'].map((c,j)=><circle key={c} cx={201+j*23} cy={38+i*23} r="6" fill={black} stroke={c} strokeWidth="4"/>)}
    </g>)}
    <Iec x={81} y={186}/><rect x="115" y="163" width="282" height="52" rx="5" fill={black}/>
    <rect x="134" y="168" width="244" height="41" fill={metal} stroke="#9ea3aa" rx="4"/>
    <Mark x={173} y={184}/><text x="222" y="196" fontSize="16" fontStyle="italic">X-USB</text>
    <rect x="290" y="186" width="15" height="14" stroke="#ccc" fill={black}/><text x="298" y="181">USB 2.0</text>
    <Port x={418} y={191}/><text x="418" y="216">REMOTE</text>
    <Jack x={455} y={187} kind="midi"/><Jack x={501} y={187} kind="midi"/><text x="478" y="216">MIDI</text>
    <AudioPort x={540} y={191} kind="ultranet"/><text x="540" y="216">ULTRANET</text>
    {[587,631].map(x=><g key={x}><circle cx={x} cy="184" r="21" fill={black}/><AudioPort x={x} y={184} kind="aes50"/></g>)}
    <text x="609" y="216">B — AES50 — A</text><Mark x={716} y={183}/>
  </>;
}

function Console() {
  return <>
    <rect x="43" y="1" width="734" height="222" fill="#413e40"/>
    <Mark x={107} y={42}/><text x="107" y="92" fontSize="14" fontStyle="italic">X32 RACK</text>
    {[[66,116,64,96],[156,13,73,199],[236,16,344,194],[587,13,73,199],[685,13,65,117]].map(([x,y,w,h])=>
      <rect key={x} x={x} y={y} width={w} height={h} fill="#1b1a1c" rx="7"/>)}
    <rect x="284" y="38" width="248" height="121" rx="5" fill={black}/>
    <rect x="295" y="46" width="179" height="106" fill="#4c6991"/>
    {repeat(6,i=><g key={i}>
      <rect x={297+i*29} y="67" width="26" height="65" fill="#a1bfd9"/>
      <rect x={297+i*29} y="77" width="26" height="17" fill="#242734"/>
      <path d={'M'+(298+i*29)+' 91l12-9l12 3'} stroke="#f5b867" strokeWidth="2" fill="none"/>
      <rect x={297+i*29} y="138" width="26" height="8" fill="#e0d06e"/>
      <circle cx={278+i*43} cy="186" r="12" fill={metal} stroke={black} strokeWidth="3"/>
    </g>)}
    {repeat(12,i=><path key={i} d={'M490 '+(69+i*6)+'h7m6 0h7m6 0h7'} stroke={i<4?'#efa646':green} strokeWidth="3"/>)}
    {[249,536].map(x=>repeat(5,i=><rect key={x+i} x={x} y={47+i*22} width="29" height="14" rx="4" fill={metal} stroke={black}/>))}
    <text x="192" y="40" fontSize="25" fill="#ffad3f">2</text>
    {repeat(7,i=><path key={i} d={'M169 '+(48+i*7)+'h12m8 0h16m3 0h7'} stroke="#afaeb1" strokeWidth="2"/>)}
    {[[192,184],[623,184],[623,45],[718,45]].map(([cx,cy])=><g key={cx+'-'+cy}>
      <circle cx={cx} cy={cy} r="16" fill={metal} stroke={black} strokeWidth="3"/>
      <path d={'M'+cx+' '+(cy-9)+'l-5 -7'} stroke="#fff" strokeWidth="2"/>
    </g>)}
    {[98,170,213,623].map((x,i)=><rect key={x} x={x-10} y="130" width="20" height="16" rx="3" fill={['#66fac1','#ffed83','#87898c','#ffed83'][i]}/>)}
    <rect x="84" y="180" width="27" height="12" fill={black} stroke="#aaa" strokeWidth="2"/>
    <Jack x={717} y={113} kind="trs"/><rect x="702" y="166" width="31" height="41" rx="4" fill={black}/>
    <rect x="707" y="172" width="21" height="27" fill={metal}/><text x="718" y="161">POWER</text>
    {[54,764].map(x=><rect key={x} x={x-4} y="16" width="8" height="194" rx="4" fill="#9c9c9d"/>)}
  </>;
}

// XR18 has side power, a plain embossed back and all audio connections facing the installer.
function Air({front}: {front:boolean}) {
  return <>
    <rect x="174" y="2" width="652" height="266" fill={metal} stroke={black} strokeWidth="3"/>
    {front ? <>
      <Port x={226} y={38}/><text x="226" y="17">REMOTE</text><text x="226" y="61">ETHERNET</text>
      <rect x="268" y="28" width="20" height="10" fill={black} stroke="#aaa"/>
      <Jack x={339} y={39} kind="midi"/><Jack x={399} y={39} kind="midi"/>
      <text x="369" y="15">MIDI</text><text x="459" y="15">USB</text>
      <rect x="448" y="26" width="22" height="20" fill={black} stroke="#d0d0d3" strokeWidth="3"/>
      <AudioPort x={518} y={38} kind="ultranet"/><text x="518" y="16">ULTRANET</text>
      <circle cx="569" cy="29" r="4" fill="#f19b49"/><rect x="594" y="28" width="20" height="31" rx="6" fill={black}/>
      <text x="665" y="31" fontStyle="italic" fontSize="19">X AIR</text><text x="665" y="60">XR18</text>
      <rect x="717" y="23" width="59" height="45" rx="20" fill={black} stroke="#777"/>
      <rect x="741" y="3" width="12" height="46" rx="4" fill="#181818"/>
      <Mark x={730} y={98}/>
      <path d="M200 68H545M200 196H790M554 199V263M675 199V263" stroke="#95989e"/>
      {repeat(24,i=>{
        const x=228+57*(i%8), y=[101,166,232][Math.floor(i/8)];
        return <g key={i}><Jack x={x} y={y} kind={i<16?'combo':'out'}/>
          <text x={x} y={y-24}>{i<16?i+1:i<22?'AUX '+(i-15):i===22?'MAIN L':'MAIN R'}</text></g>;
      })}
      <text x="731" y="144">LINE 17/18</text><text x="731" y="207">PHONES</text>
      <Jack x={701} y={166} kind="trs"/><Jack x={761} y={166} kind="trs"/>
      <Jack x={701} y={232} kind="trs"/><circle cx="761" cy="232" r="16" fill="#272729" stroke="#18191b" strokeWidth="3"/>
      <path d="M762 231l-8-14M190 24V245M810 24V245" stroke="#ccc" strokeWidth="3"/>
    </> : <>
      <path d="M177 27H822" stroke={black}/>
      {[213,500,787].map(cx=><circle key={cx} cx={cx} cy="38" r="5" fill="#202122"/>)}
      <g transform="translate(500 132) scale(2)"><Mark x={0} y={0} dark/></g>
    </>}
  </>;
}

function Csma({front}: {front:boolean}) {
  if (front) return <>
    <rect x="46" y="3" width="908" height="84" fill={black}/>
    <rect x="55" y="11" width="23" height="23" fill="#d6531c"/>
    <text x="66" y="26" fontWeight="bold" fontSize="10">JBL</text>
    <text x="85" y="67" fontSize="10">CSMA 2120</text><text x="85" y="78">DRIVECORE</text>
    {repeat(10,i=>{
      const master=i>=8, x=master?781+(i-8)*65:211+i*49+(i>=4?68:0), y=master?38:44;
      return <g key={i} data-level={i+1}>
        <text x={x} y={master?13:20}>{master?'MASTER '+(i-7):i+1}</text>
        <circle cx={x} cy={y} r={master?19:14} stroke={green} strokeWidth="2.5" fill={metal}/>
        <path d={'M'+x+' '+(y-(master?19:14))+'v7'} stroke="#868b90" strokeWidth="2"/>
        {master && [-10,10].map(d=><circle key={d} cx={x+d} cy="74" r="5" fill="#25272c" stroke="#686a6e"/>)}
      </g>;
    })}
    <circle cx="918" cy="38" r="11" stroke="#348af2" strokeWidth="3" fill="#191c21"/>
    <path d="M918 14V21" stroke="#fff"/>
  </>;
  return <>
    <rect x="46" y="3" width="908" height="84" fill={metal}/>
    <Iec x={105} y={38}/><text x="105" y="72">CSMA 2120</text>
    {[0,1].map(i=><g key={i} transform={'translate(0 '+i*37+')'}>
      <text x="222" y="13">AMP {i+1}</text>
      <rect x="269" y="11" width="30" height="30" rx="2" fill={black} stroke="#656971"/>
      <path d="M273 16H295V31H289V35H279V31H273Z" fill="#1e2125"/>
      <rect x="318" y="17" width="41" height="23" fill="#c53b43"/>
      {repeat(6,j=><path key={j} d={'M'+(322+j*6.4)+' 21v9'} stroke="#fff" strokeWidth="3"/>)}
      {[[194,5],[390,3],[461,3],[579,3],[697,3],[815,5]].map(([x,n])=>
        <g key={x} transform={'translate('+x+' 17)'}>
          <rect width={n*11} height="21" fill="#3f9862" stroke="#161918" strokeWidth="3"/>
          {repeat(n,j=><circle key={j} r="3.8" fill="#142a1d" cx={5.5+j*11} cy="11"/>)}
        </g>)}
      {repeat(3,j=><g key={j} transform={'translate('+(525+j*118)+' 27)'}>
        <text x="-46" y="-14">CH {i*4+4-j}</text>
        {['#ede8e2','#cf382c'].map((color,k)=><circle key={color} cx={k*28} r="8" stroke={color} strokeWidth="4" fill={black}/>)}
      </g>)}
      <text x="898" y="20">CH {i*4+1} VOX</text><circle cx="926" cy="26" r="6" fill={black}/>
    </g>)}
  </>;
}
