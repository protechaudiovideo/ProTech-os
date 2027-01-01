import { rgb, type PDFDocument, type PDFPage } from 'pdf-lib';
import { isFiller, isHalf, isShelf, placeableRu } from '@shared/rackbuilder-rules';
import { isSonosAmp, isSonosAmpMulti, sonosAmpMountCapacity } from '@shared/rack-placement';
import { attached, describe, opposite } from '@shared/signal-wiring';
import { signalNames, type SignalPlan, type SignalUnit } from '@shared/signal-types';
import { speakerLayout } from '../../../client/src/pages/rackbuilder/speaker-layout';
import { terminalLayout } from '../../../client/src/pages/rackbuilder/terminal-layout';
import type { PrintInput } from './print';
import type { PrintArt } from './print-art';
import { fit, printable, wrap, type PageStyle } from './wiring-print';

const left = 40, width = 532;
const dark = rgb(.1, .14, .19), muted = rgb(.33, .38, .45), light = rgb(.89, .91, .94);
const teal = rgb(.02, .39, .33), amber = rgb(.55, .31, .06);
const number = (n: number) => (Math.round(n * 10) / 10).toLocaleString('en-US');

export async function drawElevations(pdf: PDFDocument, input: PrintInput, art: PrintArt, style: PageStyle) {
  const { regular, bold, header, footer } = style;
  const { doc, totals: t } = input;
  const { heightU } = doc.rack;
  const specs = new Map(input.specs.map(s => [s.id, s]));
  for (const face of ['front', 'rear'] as const) {
    const page = pdf.addPage([612,792]);
    const rear = face === 'rear';
    const top = header(page, rear ? 'Rack elevation - rear' : 'Rack elevation - front') - 5;
    const pitch = Math.min(29, (top - 150) / heightU);
    const rackWidth = pitch / .09;
    const rackHeight = pitch * heightU;
    const bottom = top - rackHeight;
    const x = left + 18 + Math.max(0, 230 - rackWidth) / 2;
    const rail = rgb(.2,.22,.25);
    page.drawRectangle({x:x-18, y:bottom-5, width:rackWidth+23, height:rackHeight+10, color:rail});
    page.drawRectangle({x, y:bottom, width:rackWidth, height:rackHeight, color:rgb(.055,.067,.082)});
    const size = Math.min(8, pitch * .76);
    for (let u=1;u<=heightU;u++) {
      const y = bottom + (u-1)*pitch;
      page.drawLine({start:{x,y},end:{x:x+rackWidth,y},thickness:.6,color:rail});
      page.drawText(String(u),{x:x-9-regular.widthOfTextAtSize(String(u),size)/2,y:y+pitch/2-size*.35,size,font:regular,color:light});
    }

    // Match Elevation's view through the back, including the mirrored bays,
    // shelf framing and the equipment hidden behind a rear-mounted unit.
    const mounted = doc.devices.filter(p => {
      const s = specs.get(p.modelId);
      return rear ? p.face === 'rear' || !s || !(isFiller(s) || /branded panel/i.test(s.model)) : p.face !== 'rear';
    });
    const shelf = (p: typeof mounted[number]) => {
      const s = specs.get(p.modelId);
      return !!s && isShelf(s);
    };
    const labels = new Map<number,{name:string; right:boolean; passive:boolean}[]>();
    for (const p of mounted.sort((a,b)=>Number(shelf(b))-Number(shelf(a)))) {
      const spec = specs.get(p.modelId);
      const ru = (spec && !spec.missing && placeableRu(spec)) || 1;
      if (rear && p.face !== 'rear' && mounted.some(q => q.face === 'rear' &&
          q.uBottom < p.uBottom + ru && q.uBottom + (specs.get(q.modelId)?.ru || 1) > p.uBottom)) continue;
      const support = p.shelfId && mounted.find(s=>s.id===p.shelfId);
      const base = support && specs.get(support.modelId);
      const single = !!(spec && isSonosAmp(spec) && base && sonosAmpMountCapacity(base)===1);
      const half = !!spec && isHalf(spec) && !single;
      const right = half && p.side === (rear ? 'left' : 'right');
      const py = bottom + pitch * (p.uBottom-1);
      const h = Math.min(pitch*ru, top-py);
      if (h<=0 || py < bottom) continue;
      const w = rackWidth / (half ? 2 : 1);
      const px = x + (right ? w : 0);
      if (spec && !spec.missing) {
        const loose = p.shelfId && !single && !isSonosAmpMulti(spec);
        const dw = loose ? rackWidth*.04 : 0;
        const dh = loose ? rackWidth*.01 : 0;
        const img = await art.equipment(spec,face,single || (base ? false : undefined),half,ru);
        page.drawImage(img,{x:px+dw,y:py+dh,width:w-2*dw,height:h-dh});
      }
      const contents = shelf(p) && mounted.filter(q=>q.shelfId===p.id);
      if (contents && contents.length) {
        if (contents.some(q=>q.uBottom>p.uBottom))
          page.drawRectangle({x:px+.045*w,y:py+.47*h,width:w*.91,height:h*.06,color:rail});
        continue;
      }
      const name = spec && !spec.missing ? [spec.manufacturer,spec.model].filter(Boolean).join(' ') : p.name;
      // Keep two half-width items on the same physical row, even at 60U.
      const center = py + (half ? pitch : h) / 2;
      const row = labels.get(center) ?? [];
      row.push({name:half ? (right ? 'Right · ' : 'Left · ')+name : name,right,passive:!!spec && (isFiller(spec)||shelf(p))});
      labels.set(center,row);
    }
    const edge = x+rackWidth;
    const room = left+width-edge-20;
    for (const [center,row] of labels) {
      page.drawLine({start:{x:edge+5,y:center},end:{x:edge+16,y:center},thickness:.7,color:light});
      const stack = row.length===2 && pitch>=20;
      const columnWidth = stack ? room : room/row.length;
      row.sort((a,b)=>Number(a.right)-Number(b.right)).forEach((item,i)=>{
        const y = stack ? center+(i===0 ? 5 : -5) : center;
        const dx = stack ? 0 : i*columnWidth;
        const font = item.passive ? regular : bold;
        const label = fit(item.name,columnWidth-3,size,font);
        page.drawText(label,{x:edge+20+dx,y:y-size*.34,size,font,color:item.passive?muted:dark});
      });
    }

    const watts = (t.estimatedWattsCount ? '~' : '')+number(t.watts)+' W'+(t.unknown.watts ? ' known' : '');
    const details = [
      ['OPEN SPACE',t.ruFree+'U of '+heightU+'U'],['POWER',watts],['POE',number(t.poeUsedW)+' / '+number(t.poeBudgetW)+' W'],
      ['HEAT',number(t.btu)+' BTU/h'],['WEIGHT',number(t.weightLb)+' lb'+(t.unknown.weight?' known':'')],
    ];
    const y = bottom-24;
    details.forEach(([label,value],i)=>{
      const dx = left+i*width/details.length;
      page.drawText(label,{x:dx,y,font:bold,size:7,color:muted});
      page.drawText(value,{x:dx,y:y-15,font:bold,size:10,color:dark});
    });
    page.drawLine({start:{x:left,y:y-25},end:{x:left+width,y:y-25},thickness:.6,color:light});
    input.checks.forEach((check,i)=>{
      const cy = y-39-i*12;
      page.drawText(printable(check.label),{x:left,y:cy,font:bold,size:8.5,color:dark});
      const status = check.ok ? 'OK' : check.problems.length === 1 &&
        regular.widthOfTextAtSize(printable(check.problems[0].message),8.5)<width-112
        ? check.problems[0].message : 'See equipment schedule for '+check.problems.length+' checks';
      page.drawText(fit(status,width-112,8.5,regular),{x:left+112,y:cy,font:regular,size:8.5,color:check.ok?teal:amber});
    });
    footer(page);
  }
}

export function drawScheduleChecks(pdf:PDFDocument, page:PDFPage, y:number, input:PrintInput, style:PageStyle) {
  const {regular,bold,header,footer}=style;
  const {unknown,expansion,outlets}=input.totals;
  const summary = [
    'Expansion space '+(expansion.availableU==null?'needs review':expansion.availableU+'U')+' ('+expansion.requiredU+'U minimum)',
    outlets+' outlets', unknown.watts ? 'Missing power ratings for '+unknown.watts : '',
    unknown.weight ? 'Missing weights for '+unknown.weight : '',
  ].filter(Boolean).join('  |  ');
  for (const [i,text] of [summary,...input.checks.flatMap(c=>c.problems.map(p=>c.label+' - '+p.message))].entries()) {
    const font=i===0?bold:regular;
    for (const line of wrap(printable(text),width,8.5,font)) {
      if (y<52) {
        page=pdf.addPage([612,792]);
        y=header(page,'Equipment schedule - checks');
        footer(page);
      }
      page.drawText(line,{x:left,y,font,size:8.5,color:i===0?dark:amber});
      y-=11;
    }
    y-=4;
  }
}

function portGroups(plan: SignalPlan, unit: SignalUnit) {
  const connected = new Set<string>();
  const rows: {key:string; value:string; review?:boolean; assigned?:boolean}[] = [];
  const groups = new Map<string,string[]>();
  for (const port of unit.ports) {
    const terminal = {unit:unit.id,port:port.id};
    const links = plan.links.filter(l=>attached(l,terminal));
    if (links.length) {
      connected.add(port.id);
      for (const link of links) {
        const ends = link.circuit && link.from.unit===unit.id && link.from.port===port.id
          ? link.circuit.drops.map(d=>d.terminal) : [opposite(link,terminal)];
        const targets = ends.map(t=>describe(plan,t));
        const review = !!link.issue || link.inspection?.state==='review';
        rows.push({key:port.label, value:(review?'Review - ':'')+targets.join(' / '),review,assigned:true});
      }
    } else {
      const key = signalNames[port.kind] + (port.direction==='both' ? '' : ' '+port.direction);
      const names = groups.get(key) ?? [];
      names.push(port.label+(port.manual ? ' (field)' : ''));
      groups.set(key,names);
    }
  }
  for (const [key,names] of groups) rows.push({key,value:names.join('  ·  ')});
  return {rows,connected};
}

// Only this rack and the endpoints of its actual cables belong on its work
// sheets. Unrelated project units and other racks stay out of this report.
export async function drawEquipment(pdf: PDFDocument, plan: SignalPlan, art: PrintArt, style: PageStyle) {
  const {bold,regular,header,footer} = style;
  let page: PDFPage, y = 0;
  const begin = () => {
    page = pdf.addPage([612,792]);
    y = header(page,'Equipment connections');
    footer(page);
    page.drawText('Green marks linked ports. Other labels include alternate uses of shared terminals.',
      {x:left,y:y-3,size:8.5,font:regular,color:muted});
    y -= 18;
  };
  const included = new Set(plan.links.flatMap(l=>[l.from.unit,l.to.unit,...l.circuit?.drops.map(d=>d.terminal.unit)??[]]));
  for (const unit of plan.units) {
    if (!unit.ports.length || (!included.has(unit.id) && (!unit.placementId || unit.peer))) continue;
    const layout = terminalLayout(unit);
    const {connected, rows} = portGroups(plan,unit);
    const speaker = speakerLayout(unit);
    const img = layout ? await art.terminal(layout,connected) : await art.mounted(unit,connected);
    const scaled = img?.scaleToFit(width,154);
    const name = printable(unit.name);
    const caption = printable(layout?.name || (img ? 'Rear panel' : 'Port list - verify physical positions'));
    const drawTitle = (continued:boolean) => {
      const label = name+(continued?' (continued)':'');
      const captionW = Math.min(238,regular.widthOfTextAtSize(caption,8.5));
      page.drawText(fit(label,width-captionW-12,11,bold),{x:left,y:y-10,size:11,font:bold,color:dark});
      page.drawText(fit(caption,captionW+.1,8.5,regular),{x:left+width-captionW,y:y-10,size:8.5,font:regular,color:muted});
      y -= 17;
    };
    const table = rows.flatMap(row=>{
      const keys = wrap(printable(row.key),130,8.5,bold);
      const values = wrap(printable(row.value),width-150,8.5,regular);
      // A long set of field-added ports may fill several pages.
      return Array.from({length:Math.ceil(values.length/12)},(_,i)=>{
        const section=values.slice(i*12,(i+1)*12);
        return {...row,keys,values:section,height:Math.max(keys.length,section.length)*11+6};
      });
    });
    const rowsHeight=table.reduce((sum,r)=>sum+r.height,0);
    const headingHeight=17+(scaled ? scaled.height+6 : 0)+(speaker ? 12 : 0);
    const blockHeight = headingHeight+rowsHeight;
    if (y<48+(blockHeight<580?blockHeight:headingHeight+table[0].height)) begin();
    drawTitle(false);
    if (img && scaled) {
      y-=scaled.height;
      page!.drawImage(img,{x:left+(width-scaled.width)/2,y,...scaled});
      if (speaker) {
        speaker.outputs.forEach(({id,text},i)=>{
          const center = left+(width-scaled.width)/2+(speaker.first+speaker.pitch*i)*scaled.width/speaker.width;
          page.drawText(text,{x:center-bold.widthOfTextAtSize(text,8.5)/2,y:y-10,size:8.5,font:bold,color:connected.has(id)?teal:muted});
        });
        y-=12;
      }
      y-=6;
    }
    for (const row of table) {
      if (y<45+row.height) {begin();drawTitle(true);}
      page!.drawLine({start:{x:left,y},end:{x:left+width,y},thickness:.6,color:light});
      row.keys.forEach((text,i)=>page.drawText(text,{x:left+4,y:y-11-i*11,size:8.5,font:bold,color:row.review?amber:row.assigned?teal:muted}));
      row.values.forEach((text,i)=>page.drawText(text,{x:left+144,y:y-11-i*11,size:8.5,font:regular,color:row.review?amber:dark}));
      y-=row.height;
    }
    y-=17;
  }
}
