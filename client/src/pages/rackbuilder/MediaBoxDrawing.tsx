// Equipment silhouettes and metal finishes are illustrative. Only dimension
// lines, configured port coordinates, parts and their clearances are measured.
import { type ReactNode } from 'react';
import type { MediaBoxDoc, MediaBoxItem, MediaBoxPoint, MediaBoxSignal } from '@shared/media-box';
import { itemBounds, itemEnvelope, portPoint } from '@shared/media-box';
import { bendHandles, type Bounds, type BoxProjection, type Volume } from './media-box-projection';

const edge = '#202c38';
const blue = '#0077cf';
const danger = '#c02933';
const cableColor: Record<MediaBoxSignal, string> = {
  hdmi: '#007bd3', power: '#cf5317', network: '#007e72', speaker: '#8234b5',
  usb: '#995400', audio: '#8c2470', video: '#255dcd', control: '#566674',
  fiber: '#487516', coax: '#75451e', other: '#4d627a',
};

export function BoxMaterials({ prefix }: { prefix: string }) {
  return <defs>
    <linearGradient id={prefix + 'base'} x2="65%" y2="100%">
      <stop stopColor="#475464" /><stop offset="1" stopColor="#23303c" />
    </linearGradient>
    <linearGradient id={prefix + 'rim'} x2="65%" y2="100%">
      <stop stopColor="#85909c"/><stop offset=".21" stopColor="#4f5b68"/>
      <stop offset=".62" stopColor="#3b4550"/><stop offset="1" stopColor="#626e7c"/>
    </linearGradient>
    <linearGradient id={prefix + 'device'} x2="25%" y2="100%">
      <stop stopColor="#38414d"/><stop offset=".64" stopColor="#202631"/><stop offset="1" stopColor="#161b23"/>
    </linearGradient>
    <linearGradient id={prefix + 'porcelain'} x2="10%" y2="100%">
      <stop stopColor="#ffffff"/><stop offset="1" stopColor="#d8dee4"/>
    </linearGradient>
    <pattern id={prefix + 'slots'} width="0.28" height="0.28" patternUnits="userSpaceOnUse">
      <path d="M .06 .07h.13" stroke="#080e15" strokeWidth=".085" strokeLinecap="round"/>
      <path d="M .06 .13h.13" stroke="#657487" strokeWidth=".02" strokeLinecap="round"/>
    </pattern>
    <pattern id={prefix + 'grid'} width="1" height="1" patternUnits="userSpaceOnUse">
      <path d="M0 1V0H1" fill="none" stroke="#94a9be" strokeWidth=".025" opacity=".44"/>
    </pattern>
    <pattern id={prefix + 'mesh'} width=".28" height=".28" patternUnits="userSpaceOnUse">
      <circle cx=".14" cy=".14" r=".085" fill="#0a111a" opacity=".6"/>
    </pattern>
    <g id={prefix + 'screw'}>
      <circle r=".114" fill="#141d27"/><circle r=".082" fill="#bfc9cf"/>
      <path d="M-.05 0h.1 M0 -.05v.1" fill="none" stroke="#414c5a" strokeWidth=".023"/>
    </g>
  </defs>;
}

type SceneProps = { camera: BoxProjection; prefix: string; size: Volume };
function corners(camera: BoxProjection, b: Bounds) {
  const {x, y, z, width: w, height: h, depth: d} = b;
  const p = camera.point;
  return [p(x,y,z),p(x+w,y,z),p(x+w,y+h,z),p(x,y+h,z),
    p(x,y,z+d),p(x+w,y,z+d),p(x+w,y+h,z+d),p(x,y+h,z+d)];
}

function facet(points: MediaBoxPoint[], order: number[]) {
  return order.map(i => points[i]!.x + ',' + points[i]!.y).join(' ');
}

function Shell({ camera, bounds, finish, stroke, transparent = false }: {
  camera: BoxProjection; bounds: Bounds; finish: [string, string]; stroke: string; transparent?: boolean;
}) {
  const pts = corners(camera, bounds);
  const { x, y } = camera.axis;
  return <g stroke={stroke} strokeWidth=".035" strokeLinejoin="round" fillOpacity={transparent ? .45 : 1}>
    {Math.abs(x) > 0.001 && <polygon points={facet(pts, x > 0 ? [1,2,6,5] : [0,3,7,4])} fill={finish[0]}/>}
    {Math.abs(y) > 0.001 && <polygon points={facet(pts, y < 0 ? [0,1,5,4] : [3,2,6,7])} fill={finish[1]}/>}
  </g>;
}

export function Enclosure({ camera, size, prefix, side, lid, foreground }: SceneProps & { side: boolean; lid: boolean; foreground: boolean }) {
  const { width: w, height: h, depth: d } = size;
  const pts = corners(camera, {x:0, y:0, z:0, ...size});
  const {x, y, z} = camera.axis;
  const plate = 'url(#' + prefix + 'base)';
  if (side) {
    return foreground ?
      <g pointerEvents="none">
        <path d={'M' + d + ' 0v' + h} stroke={lid ? edge : '#7991a9'} strokeWidth={lid ? .12 : .04} strokeDasharray={lid ? undefined : '.16 .09'}/>
      </g> : <g>
        <rect width={d} height={h} fill="#e1eaf2" />
        <rect width={d} height={h} fill={'url(#' + prefix + 'grid)'}/>
        <path d={'M' + d + ' 0H0V' + h + 'H' + d} fill="none" stroke={edge} strokeWidth=".18"/>
      </g>;
  }
  const trim = Math.min(.32, w / 15, h / 15);
  const face = camera.face(0, 0, d);
  if (foreground) {
    return <g pointerEvents="none">
      <g stroke={edge} strokeWidth=".025" fill="#627080" fillOpacity=".16">
        {Math.abs(x) > 0.001 && <polygon points={facet(pts, x > 0 ? [1,2,6,5] : [0,3,7,4])}/>}
        {Math.abs(y) > 0.001 && <polygon points={facet(pts, y < 0 ? [0,1,5,4] : [3,2,6,7])}/>}
      </g>
      <g transform={face}>
        <rect x={-trim/2} y={-trim/2} width={w+trim} height={h+trim} rx={trim*.75}
          fill={lid ? '#cbd7e1' : 'none'} fillOpacity=".46" stroke={'url(#' + prefix + 'rim)'} strokeWidth={trim}/>
        {lid && <rect width={w} height={h} fill={'url(#' + prefix + 'mesh)'} opacity=".32"/>}
        <rect x={-trim} y={-trim} width={w+trim*2} height={h+trim*2} rx={trim}
          fill="none" stroke="#101823" strokeWidth=".045"/>
        {[0,h].map(t => <g key={t}>{[0,w].map(l =>
          <use key={l} href={'#'+prefix+'screw'} x={l === 0 ? -trim/2 : w+trim/2} y={t === 0 ? -trim/2 : h+trim/2}/>
        )}</g>)}
      </g>
    </g>;
  }
  return <g strokeLinejoin="round">
    <g transform={camera.face(0,0,0)}>
      <rect width={w} height={h} fill={plate}/>
      <rect width={w} height={h} fill={'url(#'+prefix+'grid)'}/>
      <rect width={w} height={h} fill="none" stroke={edge} strokeWidth=".12"/>
      {w > 2 && h > 2 && [.4,w-.4].map(l =>
        <rect key={l} x={l-.12} y=".5" width=".24" height={h-1} rx=".08" fill="#1c2732" stroke="#5f7182" strokeWidth=".04"/>)}
    </g>
    <g stroke="#1b2837" strokeWidth=".03">
      {Math.abs(x) > 0.001 && <polygon points={facet(pts,x < 0 ? [1,2,6,5] : [0,3,7,4])} fill="#546273"/>}
      {Math.abs(y) > 0.001 && <polygon points={facet(pts,y > 0 ? [0,1,5,4] : [3,2,6,7])} fill={z >= 0 ? '#768697' : '#354555'}/>}
    </g>
  </g>;
}

const shorten = (text: string, length: number) => text.length <= length ? text : text.slice(0, Math.max(1, length-1)) + '…';
function Receptacle({ x, y, unit }: { x: number; y: number; unit: number }) {
  return <g transform={'translate('+x+' '+y+') scale('+unit+')'} fill="#25303d">
    <rect x="-.28" y="-.27" width=".085" height=".34" rx=".02"/>
    <rect x=".19" y="-.23" width=".085" height=".30" rx=".02"/>
    <path d="M-.09 .31v-.09a.09 .09 0 0 1 .18 0v.09z"/>
  </g>;
}

function Chassis({ item, prefix, w, h }: { item: MediaBoxItem; prefix: string; w: number; h: number }) {
  const outlet = item.kind === 'outlet';
  const entry = item.kind === 'entry';
  const amp = /amp|sa1|triad/i.test([item.model, item.name].join(' '));
  const unit = Math.min(w, h);
  const face = Math.min(w, h * .52);
  const round = Math.min(unit * .085, .2);
  const fixed = !!(item.mounting || item.fastening || item.kind === 'bracket');
  const border = Math.min(.19, unit * .15);
  const strength = Math.min(unit * .026, .065);
  return <g>
    <rect width={w} height={h} rx={round} fill={'url(#' + prefix + (outlet ? 'porcelain' : 'device') + ')'}
      stroke={outlet ? '#848e99' : '#0a111a'} strokeWidth={strength}/>
    <rect x={strength} y={strength} width={w-2*strength} height={h-2*strength} rx={round} fill="none" stroke="#fff" opacity=".18" strokeWidth={strength*.4}/>
    {outlet ? <>
      <rect x={(w-face*.86)/2} y={h*.11} width={face*.86} height={h*.78} rx=".05" fill="#f6f7f9" stroke="#747e89" strokeWidth={strength*.47}/>
      <Receptacle x={w/2} y={h*.29} unit={face*.74}/>
      <Receptacle x={w/2} y={h*.71} unit={face*.74}/>
      {/GFI|GFCI/i.test(item.name) && <g>
        <rect x={w*.42} y={h*.438} width={w*.16} height={h*.057} fill="#a2aebc"/>
        <rect x={w*.42} y={h*.505} width={w*.16} height={h*.057} fill="#65717f"/>
      </g>}
    </> : entry ? <ellipse cx={w/2} cy={h/2} rx={w*.37} ry={h*.37} fill="#0a111a" stroke="#79889b" strokeWidth={strength}/>
      : <g>
        {unit > .65 && <rect x={w*.12} y={h*.09} width={w*.76} height={h*(amp ? .3 : .15)}
          fill={'url(#'+prefix+'slots)'} opacity={amp ? 1 : .65}/>}
        {item.kind === 'device' && <circle cx={w*.87} cy={h*.84} r={Math.min(unit*.043,.07)} fill="#61eac1"/>}
      </g>}
    {fixed && unit > .7 && [border, w-border].map(x => <g key={x}>
      <use x={x} y={border} href={'#'+prefix+'screw'}/><use x={x} y={h-border} href={'#'+prefix+'screw'}/>
    </g>)}
  </g>;
}

export function Envelope({ bounds, camera }: {bounds: Bounds; camera: BoxProjection}) {
  const pts = corners(camera,bounds);
  return <g pointerEvents="none" stroke={blue} strokeWidth=".045" strokeDasharray=".17 .1" fill="#74cdff" fillOpacity=".12">
    <polygon points={facet(pts,[0,1,2,3])}/><polygon points={facet(pts,[4,5,6,7])}/>
    {[0,1,2,3].map(i => <line key={i} x1={pts[i]!.x} y1={pts[i]!.y} x2={pts[i+4]!.x} y2={pts[i+4]!.y}/>)}
  </g>;
}

export function BoxPart({ doc, item, prefix, camera, side, selected, conflict, index, pixel }: {
  doc: MediaBoxDoc; item: MediaBoxItem; prefix: string; camera: BoxProjection; side: boolean; selected: boolean;
  conflict: boolean; index: number; pixel: number;
}) {
  const b = itemBounds(item);
  const {x,y,z,width:w,height:h,depth:d} = b;
  const depth = camera.axis.z > 0 ? z+d : z;
  const mid = camera.point(x+w/2,y+h/2,depth);
  const vertical = item.rotation === 90 || item.rotation === 270;
  const flat = side ? d : Math.abs(w*camera.axis.z);
  const hidden = !item.width || !item.height || !item.depth;
  const name = item.model || item.name;
  const font = Math.min(pixel * 13, Math.max(pixel * 8.5,flat * .8 / Math.max(1,name.length * .58)), h*.23);
  const label = shorten(name, Math.floor(flat * .8 / Math.max(font * .55,.001)));
  const color = conflict ? danger : selected ? blue : hidden ? '#ffbf56' : edge;
  const width = Math.max(.02, (selected || conflict ? 2.4 : 1) * pixel);
  const vertices = corners(camera,b);
  const bg = item.kind === 'outlet' ? '#bec8d2' : '#101920';
  const front = camera.face(x,y,depth);
  const serial = String(index + 1);
  const short=Math.min(h,side ? d : w);
  const small=short < pixel * 28;
  const badgeSize = small ? Math.min(pixel * 9, short*.405) : Math.min(pixel * 10, h*.205, (side ? d : w)*.23);
  return <>
    {selected && <Envelope camera={camera} bounds={itemEnvelope(doc,item)}/>}
    <Shell camera={camera} bounds={b} finish={[bg, item.kind === 'outlet' ? '#d1dbe3' : '#455363']} stroke={color} transparent={hidden}/>
    {!side && <g transform={front}>
      <g transform={'translate('+w/2+' '+h/2+') rotate('+item.rotation+') translate('+(-.5*(vertical?h:w))+' '+(-.5*(vertical?w:h))+')'}>
        <Chassis item={item} prefix={prefix} w={vertical?h:w} h={vertical?w:h}/>
      </g>
      <rect width={w} height={h} rx=".07" fill={conflict ? '#b21619' : selected ? blue : 'none'} fillOpacity=".14"
        stroke={conflict || selected || hidden ? color : '#718194'} strokeWidth={width}
        strokeDasharray={hidden ? '.11 .08' : undefined}/>
    </g>}
    {side && <polygon points={facet(vertices,[0,3,7,4])} fill={selected ? '#084b79' : 'none'}
      stroke={color} strokeWidth={width} strokeDasharray={hidden ? '.11 .08' : undefined}/>}
    <g pointerEvents="none" textAnchor="middle" fontWeight="600">
      {!side && !small && font > pixel * 7 && !['outlet','entry'].includes(item.kind) && flat > font*3 &&
        <text x={mid.x} y={mid.y+font*.39+Math.min(h*.10, font*.6)} fill="#f4f7ff" stroke="#1b2431" strokeWidth={font*.18} paintOrder="stroke" fontSize={font}
          >{label}</text>}
      {badgeSize > pixel * 4 && Math.abs(side ? camera.axis.x : camera.axis.z) > .25 && (() => {
        const inset = item.kind === 'outlet' ? .42 : 1.12;
        const pt = side ? camera.point(x,y+h/2,z+d/2) : small ? mid : camera.point(x+badgeSize*inset,y+badgeSize*inset,depth);
        return <g transform={'translate('+pt.x+' '+pt.y+')'}>
          <circle r={badgeSize} fill={conflict ? danger : selected ? blue : '#f1f5f9'} stroke="#fafcff" strokeWidth={pixel}/>
          <text y={badgeSize*.35} fontSize={badgeSize*(serial.length > 2 ? .8 : 1.1)} fill={selected || conflict ? '#fff' : edge}>{serial}</text>
        </g>;
      })()}
    </g>
    {item.ports?.map(port => {
      // Do not invent connector locations when the catalog only lists names.
      if(!port.face && port.x===undefined && port.y===undefined && port.z===undefined) return null;
      const loc = portPoint(item, port);
      const pt = camera.point(loc.x,loc.y,loc.z);
      return <circle key={port.id} cx={pt.x} cy={pt.y} r={Math.max(.06, pixel*(selected?3.8:2.7))}
        stroke="#fff" strokeWidth={pixel} fill={cableColor[port.signal]}>
        <title>{port.label} · {port.signal.toUpperCase()}</title>
      </circle>;
    })}
  </>;
}

export function BoxWires({doc,camera,pixel,selectedId,conflicts,draggable,wireProps}: {
  draggable:boolean;
  doc:MediaBoxDoc; camera:BoxProjection; pixel:number; selectedId?:string|null; conflicts:Set<string>;
  wireProps:(id:string, label:string, child:ReactNode) => ReactNode;
}) {
  const items = new Map(doc.items.map(i=>[i.id,i]));
  function locate(end:{itemId:string;portId:string}) {
    const item=items.get(end.itemId), port=item?.ports?.find(p=>p.id===end.portId);
    if(!item || !port) return;
    return portPoint(item,port);
  }
  return [...doc.connections].sort((a,b)=>Number(a.id===selectedId)-Number(b.id===selectedId)).map(link=>{
    const start=locate(link.from), end=locate(link.to);
    if(!start || !end) return null;
    const points = [start,...(link.points ?? []),end].map(p=>camera.point(p.x,p.y,p.z));
    const handles=draggable && selectedId===link.id ? bendHandles(points,pixel) : [];
    const line = points.map(p=>p.x+','+p.y).join(' ');
    const thickness = Math.max(.075,pixel*(link.id===selectedId?4:2.4));
    const color=conflicts.has(link.id) ? danger : cableColor[link.signal];
    const dash=link.points?.length ? undefined : (pixel*6)+' '+(pixel*3);
    const label=link.label || link.signal.toUpperCase();
    return wireProps(link.id, label, <>
      <polyline points={line} fill="none" stroke="transparent" strokeWidth={thickness+pixel*7}/>
      <polyline points={line} strokeDasharray={dash} fill="none" stroke={link.id===selectedId?'#7dd3fc':'#f8fbfc'} strokeWidth={thickness+pixel*2}/>
      <polyline points={line} strokeDasharray={dash} fill="none" stroke={color} strokeWidth={thickness}/>
      {points.map((p,i)=><circle key={i} cx={p.x} cy={p.y} r={thickness*1.35} fill={color} stroke="#fff" strokeWidth={pixel}/>)}
      {handles.map((handle,i)=><g key={i} className="cursor-move" data-bend={i} data-testid={'media-box-bend-'+link.id+'-'+i}>
        <title>Drag bend {i+1}</title>
        <line pointerEvents="none" x1={points[i+1]!.x} y1={points[i+1]!.y} x2={handle.x} y2={handle.y}
          stroke={color} strokeWidth={pixel} strokeDasharray={pixel*3}/>
        <g transform={'translate('+handle.x+' '+handle.y+')'} data-testid={'media-box-handle-'+link.id+'-'+i}>
          <circle r={10*pixel} fill="transparent" />
          <circle r={8*pixel} fill="#fff" stroke={color} strokeWidth={pixel*2}/>
          <text y={pixel*3.6} fontSize={pixel*10} fontWeight="700" fill={color} textAnchor="middle">{i+1}</text>
        </g>
      </g>)}
    </>);
  });
}

// In section, parts in different columns project onto one another. Give each
// depth a separate leader, including occluded parts, so it stays selectable.
export function SectionLabels({doc, size, pixel, right, selectedId}:{
  doc:MediaBoxDoc; size:Volume; pixel:number; right:number; selectedId?:string|null;
}) {
  const rows=doc.items.map((item,index)=>({item,index,b:itemBounds(item)}))
    .sort((a,b)=>a.b.y+a.b.height/2-b.b.y-b.b.height/2);
  const x=Math.max(size.depth,...rows.map(r=>r.b.z+r.b.depth))+pixel*24;
  const gap=pixel*36;
  const available=(right-x)/pixel;
  if(available<62 || rows.length*gap>size.height+gap) return null;
  let start=0;
  return <g fontSize={pixel*12}>
    {rows.map(({item,index,b},i)=>{
      const y=b.y+b.height/2;
      const row=Math.min(Math.max(y,start),size.height-gap*(rows.length-i-1));
      start=row+gap;
      const number=(index+1)+'. ';
      const label=shorten(number+(item.model || item.name),Math.floor(available/7.5));
      const depth=item.depth ? Number(b.depth.toFixed(3))+'″ deep' : 'Measure depth';
      const active=selectedId===item.id;
      const ink=active ? blue : '#39546c';
      return <g key={item.id} data-box-item={item.id} className="cursor-pointer">
        <title>{item.name} · {depth}</title>
        <path d={'M'+(b.z+b.depth)+' '+y+' H'+(x-pixel*18)+' L'+(x-pixel*8)+' '+row+' h'+(pixel*4)}
          fill="none" stroke={ink} strokeWidth={pixel} pointerEvents="none"/>
        <rect x={x} y={row-pixel*16} width={available*pixel} height={pixel*32} fill="transparent"/>
        <text x={x} y={row-pixel*2} fontWeight="600" fill={ink}>{label}</text>
        <text x={x} y={row+pixel*12} fill="#425b71" fontSize={pixel*11}>{depth}</text>
      </g>;
    })}
  </g>;
}
