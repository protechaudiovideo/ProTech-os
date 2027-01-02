import type { Cable, Device, Layer, WiringPlan } from './model';
import { trace } from './trace';

const terms = (text:string) => text.toLowerCase().replace(/[–—-]/g,' ').replace(/\s+/g,' ').trim();
const deviceText = (d:Device) => [d.name,d.model,d.room,d.rack,d.role].join(' ');

export type Filter = Layer | 'all' | 'unassigned';
export function flowView(plan:WiringPlan, filter:Filter, search:string, selected?:string) {
  // Use the whole project for tracing, even when the search only shows the far end.
  if (selected) {
    const path = trace(plan,selected);
    const ids = new Set(path.devices);
    const byId = new Map(plan.cables.map(c=>[c.id,c]));
    return {...plan,devices:plan.devices.filter(d=>ids.has(d.id)),cables:path.cables.map(id=>byId.get(id)!)};
  }
  // Keep a room or port number with its name, so 'Basement 1' cannot
  // match Basement 2 simply because its switch has a port numbered 1.
  const words = terms(search).match(/\S+(?: \d+\b(?!\/))?/g) ?? [];
  const names = new Map(plan.devices.map(d=>[d.id,deviceText(d)]));
  // Match an upstream rack by equipment, never by an inherited room.
  const sources = new Map(plan.devices.map(d=>[d.id,d.rackId ? [d.name,d.model,d.role].join(' ') : deviceText(d)]));
  // A destination switch has the same inherited rack location as a source.
  const switches = new Set(plan.devices.filter(d=>d.role==='switch').map(d=>d.id));
  const connected = new Set<string>();
  const shown = new Set<string>();
  const cables = plan.cables.filter(c=>{
    connected.add(c.from.device);
    connected.add(c.to.device);
    if (filter!=='all' && c.layer!==filter) return false;
    if (words.length) {
      const text = terms([c.id,c.type,c.label,c.from.port,c.to.port,c.status,c.layer,...c.paths,
        sources.get(c.from.device),(c.layer==='network' && switches.has(c.to.device) ? sources : names).get(c.to.device)].join(' '));
      if (!words.every(word=>text.includes(word))) return false;
    }
    shown.add(c.from.device);
    shown.add(c.to.device);
    return true;
  });
  const devices = plan.devices.filter(d=>shown.has(d.id) ||
    ((filter==='all' || filter==='unassigned') && !connected.has(d.id) &&
      words.every(word=>terms(names.get(d.id)!).includes(word))));
  return {...plan,cables,devices};
}

// Draw the same equipment again in its other systems. Combining mains and
// network fan-outs in one layout would put power lines through the AV path.
export function sheets(view: WiringPlan) {
  const connected = new Set<string>();
  const sections:{title:string;plan:WiringPlan}[] = [];
  const include = (title:string,match:(c:Cable)=>boolean)=>{
    const cables = view.cables.filter(match);
    if (!cables.length) return;
    const ids = new Set(cables.flatMap(c=>[c.from.device,c.to.device]));
    for (const id of ids) connected.add(id);
    sections.push({title,plan:{...view,cables,devices:view.devices.filter(d=>ids.has(d.id))}});
  };
  include('Signal & control',c=>c.layer!=='network' && c.layer!=='power');
  include('Network',c=>c.layer==='network');
  include('Power',c=>c.layer==='power');
  const spare=view.devices.filter(d=>!connected.has(d.id));
  if (spare.length) sections.push({title:'Unassigned',plan:{...view,devices:spare,cables:[]}});
  return sections;
}
