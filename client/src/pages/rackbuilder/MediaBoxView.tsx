import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { Minus, Plus, Scan, PanelTop, RotateCcw, RotateCw } from 'lucide-react';
import { IconButton, Segmented } from '@/components/ds';
import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';
import { assessMediaBox, itemBounds, itemEnvelope, usableBox, type MediaBoxDoc, type MediaBoxItem, type MediaBoxPoint } from '@shared/media-box';
import { BoxMaterials, BoxPart, BoxWires, Enclosure, SectionLabels } from './MediaBoxDrawing';
import { bounded, boxProjection, fitExtents, moveInView, type BoxAngle, type XY } from './media-box-projection';

type Props = {
  doc: MediaBoxDoc;
  selectedId?: string | null;
  selectedWireId?: string | null;
  onSelect?: (id: string | null) => void;
  onMove?: (id: string, x: number, y: number, z: number) => void;
  onMoveBend?: (id: string, index: number, point: MediaBoxPoint) => void;
  onWireSelect?: (id: string) => void;
  readOnly?: boolean;
  print?: boolean;
};

const views = [
  { value: 'front', label: 'Front' }, { value: 'side', label: 'Side' }, { value: '3d', label: '3D' },
] as const;
const initial = { yaw: .59, pitch: .33, zoom: 1, x: 0, y: 0 };
const fmt = (n:number) => Number(n.toFixed(3)) + '″';
type Drag = {
  origin: XY;
  view: typeof initial;
  item?: MediaBoxItem;
  wire?: string;
  bend?: { index: number; point: MediaBoxPoint };
  moved: boolean;
  next?: MediaBoxPoint;
  distance?: number;
};

function Measure({ span, label, px, vertical, offset }: {
  span:number; label:string; px:number; vertical?:boolean; offset:number;
}) {
  const font = Math.min(14*px,offset*.57);
  const gap = font * (label.length * .32 + .5);
  const marks = span/2 > gap;
  return <g transform={vertical ? 'rotate(-90) translate('+(-span)+' 0)' : undefined}>
    <g fill="none" stroke="#63798c" strokeWidth={px}>
      {marks && <path d={'M0 '+(-offset*.55)+'V'+(-offset-font*.4)+' M'+span+' '+(-offset*.55)+'V'+(-offset-font*.4)}/>}
      {marks && <path d={'M0 '+(-offset)+'H'+(span/2-gap)+' M'+(span/2+gap)+' '+(-offset)+'H'+span}/>}
    </g>
    <text x={span/2} y={-offset+font*.35} fontWeight="600" fontSize={font} textAnchor="middle" fill="#304963">{label}</text>
  </g>;
}

export function MediaBoxView({ doc, selectedId, selectedWireId, onSelect, onMove, onMoveBend, onWireSelect, readOnly, print }: Props) {
  const prefix = 'mb' + useId().replace(/[^a-z0-9]/gi,'');
  const svg = useRef<SVGSVGElement>(null);
  const [viewport,setViewport] = useState({x:600,y:500});
  const [angle,setAngle] = useState<BoxAngle>('front');
  const mode = print ? 'front' : angle;
  const [view,setView] = useState(initial);
  const [cover,setCover] = useState(false);
  const fingers = useRef(new Map<number,XY>());
  const drag = useRef<Drag | null>(null);
  const [moving,setMoving] = useState<MediaBoxItem>();
  const [routing,setRouting] = useState<{ id:string; index:number; point:MediaBoxPoint }>();
  // The app's CSS focus outline uses CSS pixels. In an SVG viewBox each unit
  // represents a whole inch. Draw keyboard focus in screen units instead.
  const [focus, setFocus] = useState<string>();
  const size = usableBox(doc.box);
  const side = mode === 'side', orbit = mode === '3d';
  const editing = !print && !readOnly && !!onMove;
  const route=!readOnly && !print && !!onMoveBend && !orbit;
  const actualView = print ? initial : view;
  const extents = useMemo(() => fitExtents(usableBox(doc.box), [
    ...doc.items.map(i=>itemEnvelope(doc,i)),
    ...doc.connections.flatMap(c=>(c.points ?? []).map(p=>({...p,width:0,height:0,depth:0}))),
  ]), [doc]);
  const aspect = print ? 1.25 : viewport.x/viewport.y;
  const camera = boxProjection(mode,actualView.yaw,actualView.pitch,size,extents,aspect);
  const {widthInches:fullWidth,heightInches:fullHeight,center} = camera;
  const w = fullWidth / actualView.zoom, h = fullHeight / actualView.zoom;
  const px = w / (print ? 580 : viewport.x);
  const left = center.x - w/2 - actualView.x * px;
  const top = center.y - h/2 - actualView.y * px;
  const visibleDoc = useMemo(() => {
    if(moving) return { ...doc, items:doc.items.map(item=>item.id===moving.id?moving:item) };
    if(routing) return { ...doc, connections:doc.connections.map(c=>c.id===routing.id ?
      {...c,points:c.points?.map((p,i)=>i===routing.index?routing.point:p)} : c) };
    return doc;
  }, [doc,moving,routing]);
  const issues = useMemo(()=>assessMediaBox(visibleDoc).issues, [visibleDoc]);
  const conflicts = issues.filter(issue=>issue.status==='conflict');
  const badWires = new Set(conflicts.flatMap(c=>c.connectionId?[c.connectionId]:[]));
  const ordered = visibleDoc.items.map((item,index)=>{
    const b = itemBounds(item);
    const center = camera.point(b.x+b.width/2,b.y+b.height/2,b.z+b.depth/2);
    return {item,index,depth:center.z};
  }).sort((a,b)=>a.depth-b.depth);
  if(side && selectedId) ordered.sort((a,b)=> Number(a.item.id===selectedId) - Number(b.item.id===selectedId));
  const known = !!(doc.box.usableWidth && doc.box.usableHeight && doc.box.usableDepth);
  const incomplete = doc.items.some(item=>!item.width || !item.height || !item.depth);

  useLayoutEffect(()=>{
    const el=svg.current;
    if (print || !el) return;
    const measure = () => {
      const {width:x,height:y}=el.getBoundingClientRect();
      if(x>0 && y>0) setViewport(old=>old.x===x && old.y===y ? old : {x,y});
    };
    measure();
    const observer=new ResizeObserver(measure);
    observer.observe(el);
    return ()=>observer.disconnect();
  },[print]);

  function pan(v:typeof view, dx:number, dy:number) {
    const limitX=viewport.x*(v.zoom-1)/2;
    const limitY=viewport.y*(v.zoom-1)/2;
    return {...v,x:bounded(v.x+dx,-limitX,limitX),y:bounded(v.y+dy,-limitY,limitY)};
  }
  function zoom(v:typeof view, multiple:number) {
    const level=bounded(v.zoom*multiple,1,8);
    return {...v,zoom:level,x:level===1?0:v.x*level/v.zoom,y:level===1?0:v.y*level/v.zoom};
  }
  function turn(yaw:number,pitch:number) {
    setView(v=>({...v,yaw,pitch:bounded(pitch,-1.34,1.34)}));
  }
  function start(e:PointerEvent<SVGSVGElement>) {
    if (print || e.button!==0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    fingers.current.set(e.pointerId,{x:e.clientX,y:e.clientY});
    const pts=[...fingers.current.values()];
    if(pts.length===2) {
      setMoving(undefined);
      setRouting(undefined);
      const origin={x:(pts[0]!.x+pts[1]!.x)/2,y:(pts[0]!.y+pts[1]!.y)/2};
      drag.current={origin,view,moved:true,distance:Math.max(1,Math.hypot(pts[0]!.x-pts[1]!.x,pts[0]!.y-pts[1]!.y))};
      return;
    }
    if(pts.length>2) return;
    const hit=(e.target as Element).closest<SVGGElement>('[data-box-item],[data-box-wire]')?.dataset;
    const item=hit?.boxItem ? doc.items.find(i=>i.id===hit.boxItem) : undefined;
    const index=Number((e.target as Element).closest<SVGGElement>('[data-bend]')?.dataset.bend);
    const point=route && hit?.boxWire ? doc.connections.find(c=>c.id===hit.boxWire)?.points?.[index] : undefined;
    drag.current={origin:pts[0]!,view,item,wire:hit?.boxWire,bend:point?{index,point}:undefined,moved:false};
  }
  function move(e:PointerEvent<SVGSVGElement>) {
    const d=drag.current;
    if(!d || !fingers.current.has(e.pointerId)) return;
    fingers.current.set(e.pointerId,{x:e.clientX,y:e.clientY});
    if(d.distance!==undefined) {
      const [a,b]=[...fingers.current.values()];
      if(a && b) {
        const next=zoom(d.view,Math.hypot(a.x-b.x,a.y-b.y)/d.distance);
        const rect=e.currentTarget.getBoundingClientRect();
        const anchor=1-next.zoom/d.view.zoom;
        setView(pan(next,(a.x+b.x)/2-d.origin.x+anchor*(d.origin.x-rect.left-rect.width/2),
          (a.y+b.y)/2-d.origin.y+anchor*(d.origin.y-rect.top-rect.height/2)));
      }
      return;
    }
    const dx=e.clientX-d.origin.x, dy=e.clientY-d.origin.y;
    if(!d.moved && Math.hypot(dx,dy)<3) return;
    d.moved=true;
    if(orbit && !e.shiftKey) {
      turn(d.view.yaw+dx*.012,d.view.pitch+dy*.012);
    } else if(route && d.bend && d.wire) {
      const {point,index}=d.bend;
      const step=(v:number,delta:number,max:number)=> delta===0 ? v : bounded(Math.round((v+delta*px)*16)/16,0,max);
      const next={x:side?point.x:step(point.x,dx,size.width), y:step(point.y,dy,size.height), z:side?step(point.z,dx,size.depth):point.z};
      d.next=next;
      setRouting({id:d.wire,index,point:next});
    } else if(d.item && editing && !d.item.locked && !orbit) {
      const pos=moveInView(mode,itemBounds(d.item),size,{x:dx*px,y:dy*px},e.altKey ? .01 : .0625);
      d.next=pos;
      setMoving({...d.item,...pos});
    } else if(view.zoom>1) {
      setView(pan(d.view,dx,dy));
    }
  }
  function cancel() {
    fingers.current.clear();
    drag.current=null;
    setRouting(undefined);
    setMoving(undefined);
  }
  function finish(e:PointerEvent<SVGSVGElement>) {
    const d=drag.current;
    if(!d || !fingers.current.has(e.pointerId)) return;
    cancel();
    if(route && d.bend && d.wire && d.next) {
      onMoveBend?.(d.wire,d.bend.index,d.next);
    } else if(d.item && d.next && editing && !d.item.locked) {
      onSelect?.(d.item.id);
      onMove?.(d.item.id,d.next.x,d.next.y,d.next.z);
    } else if(!d.moved) {
      if(d.wire) onWireSelect?.(d.wire);
      else onSelect?.(d.item?.id ?? null);
    }
  }
  function keyDown(e:KeyboardEvent<SVGGElement>, item:MediaBoxItem) {
    if(e.key==='Enter' || e.key===' ') {
      e.preventDefault();
      onSelect?.(item.id);
    }
    if(!/^Arrow(Left|Right|Down|Up)$/.test(e.key)) return;
    e.preventDefault();
    const x=Number(e.key==='ArrowRight')-Number(e.key==='ArrowLeft');
    const y=Number(e.key==='ArrowDown')-Number(e.key==='ArrowUp');
    if(orbit) return turn(view.yaw+x*.2,view.pitch+y*.2);
    if(!editing || item.locked) return;
    const unit=e.shiftKey ? .5 : .0625;
    const pos=moveInView(mode,itemBounds(item),size,{x:x*unit,y:y*unit},unit);
    onMove?.(item.id,pos.x,pos.y,pos.z);
  }

  const span=side?size.depth:size.width;
  const dim=side?doc.box.usableDepth:doc.box.usableWidth;
  const nominal=side?doc.box.depth:doc.box.width;
  const measurement=(usable:number|undefined,span:number,outer:number|undefined) =>
    usable ? fmt(span) : outer ? fmt(outer)+' outside' : 'Unmeasured';
  const offset=Math.max(.75,Math.max(size.width,size.height,size.depth)*.095)*.7;
  const focusId=print?null:moving?.id??selectedId;
  const caption = moving ? [side?'Depth '+fmt(moving.z):'Left '+fmt(moving.x),'Top '+fmt(moving.y)].join(' · ')
    : orbit ? 'Drag to turn the box'
    : route && selectedWireId && doc.connections.find(w=>w.id===selectedWireId)?.points?.length ? 'Drag a bend to adjust the cable path'
    : side ? 'Back panel on left · Cover on right'
    : editing ? 'Drag to position · Arrows move 1/16″' : 'Select a part to see details';
  return <LayoutStack space="tight" data-testid="media-box-view">
    {!print && <LayoutRow space="tight" className="justify-between">
      <Segmented<BoxAngle> size="compact" fill={false} value={mode} aria-label="View enclosure" testId="media-box-angle" options={views}
        onChange={a=>{cancel();setAngle(a);setView(initial);}}/>
      <LayoutRow space="tight" wrap={false}>
        <IconButton icon={PanelTop} testId="media-box-cover" aria-label={cover?'Remove cover':'Show cover'} aria-pressed={cover} title={cover?'Remove cover':'Show cover'} onClick={()=>setCover(!cover)}/>
        <IconButton icon={Minus} aria-label="Zoom out" disabled={view.zoom===1} onClick={()=>setView(v=>zoom(v,1/1.35))}/>
        <IconButton icon={Plus} aria-label="Zoom in" disabled={view.zoom===8} onClick={()=>setView(v=>zoom(v,1.35))}/>
        <IconButton icon={Scan} aria-label="Fit enclosure" testId="media-box-fit" title="Fit enclosure" onClick={()=>setView(initial)}/>
      </LayoutRow>
    </LayoutRow>}
    <div className="@container min-w-0">
      <svg ref={svg} data-testid="media-box-canvas" data-view={mode}
        className="block w-full select-none rounded-surface border border-line"
        style={{ letterSpacing:'normal', height:print?'auto':'clamp(16rem, 105cqw, 54dvh)', touchAction:print?'auto':'none', background:print?'white':'#edf2f7',
          cursor:orbit?'grab':view.zoom>1?'move':undefined }}
        viewBox={[left,top,w,h].join(' ')} aria-label={'Media box '+mode+' view'} role="group"
        onPointerDown={start} onPointerMove={move} onPointerUp={finish} onPointerCancel={cancel}
        onKeyDown={e=>{if(e.key==='Escape')cancel();}}>
        <BoxMaterials prefix={prefix}/>
        {!orbit && view.zoom===1 && <g pointerEvents="none">
          <Measure span={span} label={measurement(dim,span,nominal)} px={px} offset={offset}/>
          <Measure span={size.height} label={measurement(doc.box.usableHeight,size.height,doc.box.height)} px={px} offset={offset} vertical/>
        </g>}
        <Enclosure camera={camera} size={size} prefix={prefix} side={side} lid={cover} foreground={false}/>
        {ordered.map(({item,index})=>{
          const bad=conflicts.some(c=>c.itemId===item.id);
          const focused=focus==='item-'+item.id;
          const label=[item.name,item.model,item.fastening,item.locked?'Locked':'',bad?'Conflict':''].filter(Boolean).join(' · ');
          return <g key={item.id} data-box-item={item.id} data-testid={'media-box-part-'+item.id}
            aria-label={label} tabIndex={print?undefined:0}
            onFocus={e=>{if(e.currentTarget.matches(':focus-visible')) setFocus('item-'+item.id);}}
            onBlur={()=>setFocus(undefined)} onKeyDown={e=>keyDown(e,item)}
            style={{outline:'none',cursor:print?undefined:orbit?'grab':editing&&!item.locked?'move':'pointer'}}>
            <title>{label}</title>
            <BoxPart doc={visibleDoc} item={item} prefix={prefix} camera={camera} side={side} selected={item.id===focusId}
              conflict={bad} index={index} pixel={px}/>
            {focused && (() => {
              const b=itemBounds(item);
              const p=camera.point(b.x+b.width/2,b.y+b.height/2,b.z+b.depth/2);
              return <circle cx={p.x} cy={p.y} r={px*11} stroke="#fff" strokeWidth={px*2} fill="none" strokeDasharray={px*3}/>;
            })()}
          </g>;
        })}
        {side && <SectionLabels doc={visibleDoc} size={size} pixel={px} right={left+w} selectedId={focusId}/>}
        <BoxWires draggable={route} doc={visibleDoc} camera={camera} pixel={px} selectedId={focus?.startsWith('wire-') ? focus.slice(5) : selectedWireId} conflicts={badWires}
          wireProps={(id,label,children)=><g key={id} strokeLinejoin="round" data-box-wire={id} data-testid={'media-box-wire-'+id}
            tabIndex={print?undefined:0} aria-label={label} style={{outline:'none'}}
            onFocus={e=>{if(e.currentTarget.matches(':focus-visible'))setFocus('wire-'+id);}}
            onBlur={()=>setFocus(undefined)} className="cursor-pointer" onKeyDown={e=>{
              if(e.key==='Enter'||e.key===' '){e.preventDefault();onWireSelect?.(id);}
            }}><title>{label}</title>{children}</g>}/>
        <Enclosure camera={camera} size={size} prefix={prefix} side={side} lid={cover} foreground/>
      </svg>
    </div>
    {print ? <p className="text-small">Front view · Dimensions in inches · Hardware shown schematically</p> :
      <LayoutRow space="tight" className="justify-between text-small text-ink-muted">
        <span>{caption}</span>
        {orbit && <LayoutRow space="tight">
          <IconButton icon={RotateCcw} aria-label="Turn left" onClick={()=>turn(view.yaw-.3,view.pitch)}/>
          <IconButton icon={RotateCw} aria-label="Turn right" onClick={()=>turn(view.yaw+.3,view.pitch)}/>
        </LayoutRow>}
        {cover && <span>Cover shown</span>}
      </LayoutRow>}
    {(!known || incomplete) && <p className="text-small text-warn">
      {incomplete ? 'Dashed parts need measurements. ' : ''}{!known ? 'Measure the interior to verify fit.' : ''}
    </p>}
  </LayoutStack>;
}
