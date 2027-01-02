import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { DeviceSpec, Placement } from '@shared/rackbuilder-rules';
import type { RackEndpoint } from '@shared/rack-wiring';
import { isFiller, isShelf } from '@shared/rack-placement';
import { inspectionStates, FIELD_TYPES, SPEAKER_WIRES, type SignalIdentity, type SignalProfile, type SignalPlan, type SignalUnit, type SignalChange } from '@shared/signal-types';
import { attached, branch, connect, describe, incompatible, opposite, protectedLink, same } from '@shared/signal-wiring';
import { circuitSchema } from './circuit-schema';
import { routeSchema } from './route-schema';
import { setCircuit, circuitIssue } from '@shared/signal-circuit';
import { setRoute } from '@shared/signal-routing';
import { soundProfiles } from '@shared/signal-sound';
import { videoProfiles } from '@shared/signal-video';
import { controlProfiles } from '@shared/signal-control';
import { avrProfiles } from '@shared/signal-avr';
import { proProfiles } from '@shared/signal-pro';
import { sourceProfiles } from '@shared/signal-source';

const key = z.string().min(1).max(400);
const terminal = z.object({ unit: key, port: key }).strict();
const label = z.string().trim().min(1).max(120).regex(/^[^\p{Cc}\p{Zl}\p{Zp}]+$/u);
const speakerWire = z.enum(SPEAKER_WIRES).nullable();
export const signalSchema = z.union([
  routeSchema,
  z.object({ terminal, circuit:circuitSchema.nullable() }).strict(),
  z.object({ terminal, inspection:z.object({state:z.enum(inspectionStates),
    note:z.string().trim().max(280).regex(/^[^\p{Cc}\p{Zl}\p{Zp}]*$/u).optional()}).strict() }).strict(),
  z.object({ terminal, speakerWire }).strict(),
  z.object({ terminal, connect: terminal, label: label.optional(), speakerWire: speakerWire.optional() }).strict(),
  z.object({ terminal, connect: z.null(), label: label.optional() }).strict(),
  z.object({ unit: key, fieldPort: z.object({
    label, kind: z.enum(FIELD_TYPES), direction: z.enum(['in','out','both']),
    face: z.enum(['front','rear','side']), arc: z.enum(['arc','earc']).optional(),
  }).strict() }).strict(),
  z.object({ unit: key, fieldPort: z.null(), remove: key }).strict(),
]);

export function changeSignals(plan: SignalPlan, edit: SignalChange, actor?: { id:string }): SignalPlan | null {
  if ('route' in edit) return setRoute(plan,edit);
  if ('connect' in edit) return connect(plan,edit);
  if ('terminal' in edit) {
    const link = plan.links.find(l=>attached(l,edit.terminal));
    if (!link || protectedLink(link) || branch(link,edit.terminal)) return null;
    if ('speakerWire' in edit) return connect(plan,{
      terminal:edit.terminal, connect:opposite(link,edit.terminal), label:link.label, speakerWire:edit.speakerWire,
    });
    if ('circuit' in edit) {
      if (!same(link.from,edit.terminal)) return null;
      const next = setCircuit(plan, edit.terminal, edit.circuit);
      if (!next) return null;
      return { ...next, links:next.links.map(l => {
        if (!same(l.from,link.from) || JSON.stringify(l.circuit)===JSON.stringify(link.circuit)) return l;
        const {inspection, ...changed} = l;
        return changed;
      }) };
    }
    const {state,note} = edit.inspection;
    if (!actor || ((state === 'landed' || state === 'tested') && link.issue) ||
        (state === 'tested' && link.circuit && circuitIssue(plan,link))) return null;
    const inspection = {state, ...(note?.trim() && {note:note.trim()}), by:actor.id, at:new Date().toISOString()};
    return { ...plan, links:plan.links.map(l=>l===link ? {...l,inspection} : l) };
  }
  const unit = plan.units.find(u => u.id === edit.unit);
  if (!unit || unit.peer) return null;
  let ports = unit.ports;
  const field = edit.fieldPort;
  if (field) {
    if ((field.arc && field.kind !== 'hdmi') || ports.filter(p => p.manual).length >= 64 ||
        ports.some(p => p.label.toLowerCase() === field.label.toLowerCase())) return null;
    ports = [...ports, { ...field, id: 'field-' + randomUUID(), manual: true }];
  } else {
    if (!edit.remove || !ports.some(p => p.manual && p.id === edit.remove) ||
        plan.links.some(l => attached(l, { unit:unit.id, port:edit.remove! }))) return null;
    ports = ports.filter(p => p.id !== edit.remove);
  }
  return { ...plan, units:plan.units.map(u => u === unit ? {...u, ports} : u) };
}

const families = [soundProfiles, videoProfiles, controlProfiles, avrProfiles, proProfiles, sourceProfiles];
export function profiles(item: SignalIdentity) {
  if (/\b(?:software|drivers?|licenses?|labor|subscription)\b/i.test(item.category)) return [];
  for (const family of families) {
    const matched = family(item);
    if (matched.length) return matched;
  }
  return [];
}

function fallback(item: SignalIdentity, speaker?: RackEndpoint['speaker']): SignalProfile[] {
  const label = item.name || [item.brand, item.model].filter(Boolean).join(' ');
  const text = [item.name, item.model, item.category].join(' ');
  if (speaker) {
    const inputs: SignalProfile['ports'] = [];
    const claims = ['speaker-input'];
    if (speaker.low && speaker.impedance && /[ΩΩ]|ohm/i.test(speaker.impedance))
      inputs.push({id:'speaker',label:speaker.sub ? 'Passive sub input':'Speaker input',kind:'speaker',direction:'in',
        ...(speaker.sub && {protocol:'passive-sub'}),connector:speaker.impedance,claims});
    if (speaker.distributed)
      inputs.push({id:'distributed',label:'Transformer input',kind:'distributed',direction:'in',claims,
        note:'Confirm the circuit voltage and tap in Origin. '+speaker.taps.join(' · ')});
    if (inputs.length) return [{label,ports:inputs,note:'From the Origin speaker library. Check the installed mode, polarity and total circuit load.'}];
  }
  if (/\b(?:active|powered) subwoofer\b/i.test(text) && !/sonos/i.test(item.brand))
    return [{label,ports:[{id:'sub-in',label:'Subwoofer input',kind:'sub',direction:'in'}],note:'Confirm the line-level input on the installed subwoofer.'}];
  // This is a planning endpoint only. Don't infer L/R, impedance or a tap.
  if (/\b(speakers?|loudspeakers?)\b/i.test(text) &&
      !/\b(soundbar|amplifi\w*|amp|active|powered|wireless|bluetooth|subwoofers?|selector|stand|bracket|kit|grille|cable|wire|volume control|mount|backbox|outdoor system)\b/i.test(text) &&
      !/sonos/i.test(item.brand))
    return [{label, ports:[{id:'speaker',label:'Speaker input',direction:'in',kind:'speaker'}],
      note:'Confirm the passive speaker, polarity and load before installation.'}];
  return [{label, ports:[], note:'Confirm the printed port and signal on this equipment before adding it.'}];
}

// Power and Ethernet keep their existing panel assignments. Signals use the
// same job unit key, with a distinct identity per physical kit component.
// Matching the model as well as the key prevents silent reassignment on swaps.
export function planSignals(placements: Placement[], specs: Map<string,DeviceSpec>, endpoints: RackEndpoint[], previous?: SignalPlan): SignalPlan {
  const units: SignalUnit[] = [];
  const remaining = new Map(endpoints.map(e => [e.sourceKey,e]));
  const prior = new Map(previous?.units.map(u => [u.id,u]));
  const add = (sourceKey: string, e?: RackEndpoint, d?: Placement) => {
    const s = d && specs.get(d.modelId);
    const item: SignalIdentity = {
      brand: s?.manufacturer || e?.manufacturer || '', model:s?.model || e?.model || '',
      name: e?.name || d?.name || '', sku:e?.sku || e?.model || '', category:e?.category || s?.category || '',
    };
    const text = [item.name, item.model, item.sku].join(' ');
    if ((s && (isShelf(s) || isFiller(s))) || /\b(?:rack mount kit|rack ears|branded panel|protech panel|blank plate|shelf|vented plate|sr-vent|sr-blnk|wb-800-fp|c4-core1-rmk)\b/i.test(text)) return;
    const exact = profiles(item);
    if (!exact.length && !d && /\b(?:labor|service|subscription|license|programming|bracket|mount|grille|prewire|fasteners?|wire|cable)\b/i.test(text)) return;
    const location = e?.location?.trim();
    const evidence = s?.portEvidence ?? (!d?.modelId || !s || e?.sku===s.model ? e?.portEvidence : undefined);
    const model = createHash('sha256').update(JSON.stringify([item.brand,item.model,item.sku,d?.modelId])).digest('hex').slice(0,16);
    for (const profile of exact.length ? exact : fallback(item,e?.speaker)) {
      const id = sourceKey + '/' + model + '/' + (profile.part ?? '');
      const priorFields = prior.get(id)?.ports.filter(p => p.manual) ?? [];
      const named = [d && 'U' + d.uBottom, profile.label].filter(Boolean).join(' · ');
      units.push({...profile, id, sourceKey, name: named + (location ? ' – ' + location : ''),
        ...(!exact.length && evidence && {portEvidence:evidence}),
        ...(e?.speaker && {speaker:e.speaker}), ...(d && {placementId:d.id}), ...(location && {location}), ...(!exact.length && {review:true}),
        ports:[...profile.ports, ...priorFields]});
    }
  };
  for (const d of [...placements].sort((a,b) => b.uBottom-a.uBottom || a.id.localeCompare(b.id))) {
    const key = d.sourceKey || 'placement:' + d.id;
    add(key,remaining.get(key),d);
    remaining.delete(key);
  }
  for (const e of remaining.values()) add(e.sourceKey,e);
  const byName = new Map<string,SignalUnit[]>();
  for (const u of units) {
    const group = byName.get(u.name) ?? [];
    group.push(u);
    byName.set(u.name,group);
  }
  for (const group of byName.values()) if (group.length > 1)
    group.sort((a,b) => a.id.localeCompare(b.id,'en',{numeric:true})).forEach((u,i) => { u.name += ' ' + (i+1); });
  return refreshSignals({units,links:previous?.links ?? [], ...(previous?.routes && {routes:previous.routes})});
}

// Keep the last readable description of an orphan. A room rename only changes the display.
export function refreshSignals(plan:SignalPlan): SignalPlan {
  return {...plan,links:plan.links.map(link => {
    const {issue:priorIssue, ...data} = link;
    const issue = incompatible(plan,link,link);
    const description = issue && link.description || describe(plan,link.from) + ' → ' + describe(plan,link.to);
    return {...data,description,...(issue && {issue})};
  })};
}
