import type { EngineeringLine } from '@shared/engineering';
import type { KickoffCheck, KickoffDrawing, KickoffRack, KickoffSnapshot } from '@shared/kickoff';
import { DEVICE_MAP } from '@shared/layout/devices';
import { formatFeet, polylineLength, roomOf } from '@shared/layout/geometry';
import type { Cable, Device, Room } from '@shared/layout/types';
import { networkCoverage } from '@shared/network-coverage';
import { calculateNetwork } from '@shared/network-planner';
import { sizeRetention, stream } from '@shared/network-retention';
import { canonicalJson } from '@shared/proposals/document';
import type { QuoteLine } from '@shared/proposals/schemas';
import { loadSummary, socketName } from '@shared/rack-wiring';
import { digest, fromQuote, networkTasks } from '../engineering/network-map';
import { localReview } from '../engineering/research-checks';
import { excerpt } from '../engineering/sources';
import { sha256 } from '../lib/crypto';
import type { KickoffSource, PlanSource, RackSource } from './kickoff-source';

export const hash = (input: unknown) => sha256(canonicalJson(input));
export const clean = (s?: string | null) => (s ?? '').trim().replace(/\s+/g, ' ');
export const roomName = (name?: string | null) => clean(name) || 'Whole project';
export const sameName = (a?: string | null, b?: string | null) => roomName(a).toLowerCase() === roomName(b).toLowerCase();
export const roomKey = (jobId: string, name: string) => hash([jobId, roomName(name).toLowerCase()]).slice(0, 32);

// Even approved text can contain private details in prose. Use the Engineering
// excerpt filter for all crew instructions, PM notes and decision prompts.
export const technical = (value?: string | null) => excerpt(value)
  .split('\n').filter(line => !/\b(?:passphrases?|access keys?|profit|payroll|discount|invoic\w*|deposits?|ssid|usd|cents?|wages?|api[ _-]?key|bearer)\b|www\.|\b(?:\d{1,3}\.){3}\d{1,3}\b/i.test(line)).join('\n');
const cleanMark = (value?: string) => clean(technical(value));

export function rackEvidence(r: RackSource): KickoffRack {
  const info = r.doc?.rack;
  const t = r.totals;
  const warnings = [...(r.findings ?? []).map(f => f.message), ...(r.wiring?.warnings ?? [])];
  if (t?.heightU && t.ruFree / t.heightU < .2) warnings.push('Less than 20% of rack space is free.');
  if (t?.unknown?.watts) warnings.push('Check missing power ratings before relying on this total.');
  return {
    id: r.id, name: cleanMark(info?.name) || 'Rack', room: cleanMark(info?.location), revision: r.revision,
    locked: r.locked === true, fingerprint: hash(r),
    summary: [
      t?.heightU ? t.ruFree + ' of ' + t.heightU + ' U free' : 'Check capacity',
      ...(r.wiring?.panels ?? []).map(panel => loadSummary(panel)),
    ].join(' · '),
    warnings: warnings.map(cleanMark).filter(Boolean),
    connections: (r.wiring?.panels ?? []).flatMap(panel => panel.sockets.flatMap(socket => {
      const label = cleanMark(socket.label);
      return label && (socket.sourceKey || socket.reserved)
        ? [[cleanMark(panel.name), socketName(panel, socket), label].filter(Boolean).join(' · ')] : [];
    })),
  };
}

// Keep each markup with its smallest enclosing room (the editor's own rule).
// Shared or unplaced work remains a dependency for the entire affected floor.
// A cable is shared by every room containing a bend or endpoint.
export function drawingEvidence(plan: PlanSource) {
  const { doc, id, version } = plan;
  const name = cleanMark(plan.name) || 'Floor plan';
  const href = '/layout/plans/' + id;
  const rooms = new Map<string, { areas: Room[]; devices: Device[]; cables: Cable[] }>();
  const bucket = (label: string) => {
    const key = clean(label).toLowerCase();
    if (!rooms.has(key)) rooms.set(key, { areas: [], devices: [], cables: [] });
    return rooms.get(key)!;
  };
  const outside = bucket('');
  for (const area of doc.rooms) bucket(area.name).areas.push(area);
  for (const device of doc.devices) bucket(roomOf(device, doc.rooms)?.name ?? '').devices.push(device);
  for (const cable of doc.cables) {
    const names = new Set(cable.points.map(([x, y]) =>
      clean(roomOf({ x, y, floorId: cable.floorId }, doc.rooms)?.name).toLowerCase()));
    if (!names.size) names.add('');
    for (const label of names) bucket(label).cables.push(cable);
  }
  const floors = doc.floors.map(floor => ({
    ...floor, file: plan.files.find(f => f.id === floor.fileId) ?? null,
  }));
  const issues: string[] = [];
  if (!floors.length || floors.some(f => f.file?.status !== 'ready' || f.file.pageCount <= f.pageIndex))
    issues.push(name + ' needs a usable plan sheet.');
  const placementIssue = (room?: string) => [name, cleanMark(room)].filter(Boolean).join(' · ') + ' has placements to verify.';
  for (const entry of rooms.values()) {
    if (entry.devices.some(d => d.flagged)) issues.push(placementIssue(entry.areas[0]?.name));
  }
  const files = floors.map(f => f.file);
  const base = { name, href, revision: version };
  const full: KickoffDrawing = { ...base, issues, fingerprint: hash([doc, files]), marks: [
    doc.devices.length + ' placements · ' + doc.cables.length + ' cable routes',
    ...floors.map(f => cleanMark(f.name) + (f.ptsPerFt ? ' · scaled' : ' · scale unconfirmed')),
  ] };
  function forRoom(name: string): KickoffDrawing | null {
    const assigned = rooms.get(clean(name).toLowerCase());
    const common = rooms.size === 1 || !assigned;
    const ids = new Set(assigned?.areas.map(a => a.floorId) ?? []);
    const applies = (part: {floorId: string}) => common || ids.has(part.floorId);
    const devices = [...(assigned?.devices ?? []), ...outside.devices.filter(applies)];
    const cables = [...new Set([...(assigned?.cables ?? []), ...outside.cables.filter(applies)])];
    if (rooms.size > 1 && !assigned && !devices.length && !cables.length) return null;
    const marks: string[] = [];
    for (const d of devices) {
      const label = cleanMark(d.label) || DEVICE_MAP[d.type]?.name || 'Device';
      marks.push([label, d.flagged && 'Verify location', cleanMark(d.note)].filter(Boolean).join(' · '));
    }
    for (const cable of cables) {
      const scale = floors.find(f => f.id === cable.floorId)?.ptsPerFt;
      marks.push((cleanMark(cable.label) || 'Cable') + (scale
        ? ' · ' + formatFeet(polylineLength(cable.points) / scale) + ' on plan. Measure the actual route.'
        : ' · Measure the route before cutting.'));
    }
    const basis = { name: base.name, address: doc.address, floors: floors.filter(f => common || ids.has(f.id)), areas: assigned?.areas, devices, cables };
    const issues = [
      ...(assigned?.devices.some(d => d.flagged) ? [placementIssue(assigned.areas[0]?.name)] : []),
      ...(outside.devices.some(d => d.flagged && applies(d)) ? [placementIssue()] : []),
    ];
    return { ...base, fingerprint: hash(basis), marks, issues };
  }
  return { full, forRoom, issues };
}

export function engineeringEvidence(source: KickoffSource, equipment: QuoteLine[]) {
  const { review, original, contract, quoteId, jobId } = source;
  const lines: EngineeringLine[] = equipment.map(line => ({
    id: line.id, productId: line.productId, name: line.name, manufacturer: line.manufacturer,
    model: line.model, sku: line.sku, location: line.location, system: line.system, category: line.category,
    quantity: line.quantity, description: technical(line.description), selected: true, optional: line.optional,
    optionGroup: line.optionGroup, manualIds: [],
  }));
  const local = localReview({
    tenantId: '', opportunityId: '', title: '', quoteId, jobId, lines, version: source.signed.quoteVersion,
    sources: [{ id: 'scope:scope', kind: 'scope', title: 'Accepted scope', text: technical(contract.scope) }],
    warnings: [],
  });
  const originalById = new Map(original.lines.map(l => [l.id, l]));
  const byId = new Map(equipment.map(l => [l.id, l]));
  const mismatch = !!review && (!review.basis || !review.current || hash(review.basis) !== hash(review.current));
  const status = !review ? 'unreviewed' : review.expired || mismatch ? 'stale'
    : !review.result?.findings?.length && ['local','completed'].includes(review.status) ? 'incomplete' : review.status;
  // If the only difference from a current saved design is an identifiable
  // equipment change, preserve the remaining rooms. An unknown or changed
  // intent, a failed review or a timeout requires a job-wide check.
  const staleRooms: string[] = [];
  if (mismatch && review?.basis && review.current && !review.expired && ['local','completed'].includes(review.status)
      && review.basis.intent === review.current.intent) {
    const old = review.basis.equipment;
    const now = review.current.equipment;
    for (const id of new Set([...Object.keys(old), ...Object.keys(now)])) {
      if (old[id] === now[id]) continue;
      const label = technical(byId.get(id)?.location || originalById.get(id)?.location);
      if (!label) { staleRooms.length = 0; break; }
      if (!staleRooms.includes(label)) staleRooms.push(label);
    }
  }
  const bench = source.bench.map(t => ({
    title: technical(t.title) || 'Equipment test', owner: t.owner, pending: t.pending,
    status: t.stale && t.pending ? 'Recheck configuration' : t.outcome ?? (t.findingId?.startsWith('route:') ? 'Measure before wire purchase' : t.critical ? 'Required' : 'Test on receipt'),
    critical: t.critical, rooms: [...new Set(t.equipment.map(e => roomName(technical(e.location))))],
  }));
  const saved = review?.result;
  const findings: KickoffSnapshot['engineering']['findings'] = [];
  const seen = new Set<string>();
  // A recorded status describes the saved review, never certification of a new
  // configuration. Original evidence and transcripts stay in Engineering.
  for (const result of [saved, local]) {
    if (!result) continue;
    for (const finding of result.findings ?? []) {
      if (seen.has(finding.id)) continue;
      seen.add(finding.id);
      const requirement = result.requirements?.find(r => r.id === finding.requirementId);
      const room = roomName(technical(requirement?.room || byId.get(finding.lineIds?.[0])?.location));
      const matches = source.bench.flatMap((test, i) => test.findingId === finding.id ? [bench[i]] : []);
      const passed = matches.length > 0 && matches.every(t => !t.pending && t.status === 'passed');
      const verified = finding.status === 'verified';
      findings.push({
        room, title: technical(finding.title) || 'Engineering question',
        nextStep: technical(finding.nextStep),
        status: verified && result === saved && status === 'stale' &&
          (!staleRooms.length || staleRooms.some(label => sameName(label, room))) ? 'Recheck configuration' : finding.status,
        critical: finding.critical, passed: passed && finding.status === 'testing_required',
      });
    }
  }
  const engineering: KickoffSnapshot['engineering'] = {
    status, staleRooms, checkedAt: review?.checkedAt ? new Date(review.checkedAt).toISOString() : null,
    warnings: (saved?.warnings ?? []).map(technical).filter(Boolean),
    bench, findings,
  };
  const checks: KickoffCheck[] = [];
  const network = fromQuote(equipment);
  const map = source.network;
  const matches = map && !map.stale && map.basis === digest(network);
  const plan = matches ? map.plan : network;
  const tasks = new Map<string, string[]>();
  if (plan.nodes.length || map?.plan.nodes.length) {
    const result = calculateNetwork(plan);
    const details = [result.devices + ' connected devices · ' + result.dark + ' spare drops',
      ...result.switches.map(s => s.used + ' of ' + s.capacity + ' ports · ' +
        (s.watts == null ? 'check PoE' : s.watts + ' of ' + s.budget + ' W PoE'))];
    const issues = result.issues.filter(i => i.level !== 'info').map(i => technical(i.message));
    if (!matches || !map.applied) issues.unshift('Provisional map. Confirm port assignments before patching.');
    else if (result.status === 'pass') {
      const instructions = networkTasks({ ...map, result });
      result.links.forEach((link, i) => {
        const lineId = plan.nodes.find(n => n.id === link.id)?.lineId;
        if (lineId) tasks.set(lineId, [...(tasks.get(lineId) ?? []), technical(instructions[i])]);
      });
      details.push(...instructions.map(technical));
    }
    checks.push({ label: 'Network and power', details, issues });
  }
  const cameras = equipment.flatMap(line => {
    const sku = networkCoverage(line)?.sku ?? line.sku;
    return stream(sku.toUpperCase()) || /^UVC-/i.test(sku) || /\b(?:ip camera|video doorbell)s?\b/i.test(line.name)
      ? [{ sku, model: line.model, quantity: line.quantity }] : [];
  });
  if (cameras.length) {
    const retention = sizeRetention(cameras, equipment);
    const issues = retention.issue ? [retention.issue.replace('priced catalog', 'accepted equipment list')] : [];
    if (cameras.some(l => !stream(l.sku.toUpperCase()) && !stream(l.model.toUpperCase())))
      issues.push('Check unrecognized camera rates before relying on this estimate.');
    checks.push({ label: 'Recording capacity', details: [retention.note].filter(Boolean), issues });
  }
  const audio = local.findings.filter(f => f.title === 'Channel capacity');
  if (audio.length || equipment.some(l => /^(?:origin acoustics|k[ -]?gear)$/i.test(l.manufacturer)))
    checks.push({
      label: 'Speaker and amplifier loads',
      details: audio.map(f => technical(f.detail)),
      issues: [audio.length ? 'Confirm wiring mode, actual channel allocation, taps and cable runs.'
        : 'Check speaker quantities, applications and amplifier channels in the calculator.'],
    });
  return { engineering, checks, tasks, plan };
}
