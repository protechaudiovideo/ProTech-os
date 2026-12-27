import type { DraftLine, DraftPlan } from '@shared/schema/consultations';
import { bulkWire, plannedRoutes, routeCableType, wiringAssumption } from './prewire';
import { includedSetupBasis, setupTasks } from './installation-labor';
import { installationWork, networkWork } from './estimate-labor';
import { outstandingAmplification } from './installation-audio';
import { acceptedHandoff, commissioning } from './installation-commissioning';
import {buildsRack} from './installation-rack';
import {feedHandoff} from './installation-ready-feed';
import { zoneScope } from './installation-zone-order';
import { pairedPanel } from './installation-panel-routing';
import { networkHandoff } from './installation-network-handoff';
import { accessPhoneHandoff } from './installation-access-evidence';
import { siteHandoff, suppliedCableHandoff } from './installation-site-handoff';
import { visitHandoff } from './installation-visit-handoff';
import { confirmedCableDelivery, ownerSuppliedDataCable } from './installation-materials';
import { verifiedOwnedPlayerVisit } from './owned-setup';
import { fieldCommitments, finishingByOthers, routeDetails } from './installation-visit-scope';
import { cameraAlertScope } from './installation-camera-alerts';
import { guidedPhonePlayback } from './installation-listening';
import { videoInputTask, videoLessonTask } from './installation-labor';
import { videoSources } from './installation-video-sources';
import { siteResponsibilities } from './installation-site-scope';
import { retainedAudioDetails, sourcePlayback } from './installation-retained-audio';
import { takeoverDetails, takeoverHdmi } from './installation-takeover-scope';
import { wiringDetails, wiringDestination, wiringHandover } from './installation-wiring-copy';

type Route = ReturnType<typeof plannedRoutes>[number];
type Task = { task?: string; hours?: number; credit?: number; newRuns?: number; provisionalRuns?: number; basis?: string };
export type Service = (key: string) => boolean;
type Evidence = { lineKey: string; quote: string };

const words = 'zero one two three four five six seven eight nine ten eleven twelve'.split(' ');
const number = (n: number) => words[n] ?? String(n);
const counted = (n: number, unit: string) => number(n) + ' ' + unit + (n === 1 ? '' : 's');
const formatList = new Intl.ListFormat('en-US');
const list = (items: string[]) => formatList.format(items);
const unique = (items: string[]) => [...new Set(items)];

// Only approved location labels can enter the prose. Free-form notes, transcript,
// vendor descriptions, model-written copy and pending product names never do.
function location(raw: string) {
  // Split labels such as “gate – inside cabinet” use a typographic dash
  // in the routing plan. Validate the entire label after normalizing it.
  raw = raw.replace(/ +[–—] +/g, ' - ');
  if (
    !/^[\p{L}\p{N} &'’./()#-]{1,100}$/u.test(raw) ||
    /\b(?:internal|private|confidential|password|passcode|ignore|disregard|instructions?|markup|margin|profit|dollars?|usd|discount|charge|guarantee|approve|price|cost|order|enroll|free|pending|unknown|TBD)\b|\d{5}|\.\w{2}/i.test(
      raw,
    )
  )
    return 'Project Area';
  const room = raw
    .replace(/^room\s*[-#]\s*/i, '')
    .replace(/\s*[/()]\s*|\s+-\s+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return (
    room
      .replace(/(^|\s)([a-z])/g, (s) => s.toUpperCase())
      .replace(/\b(To|Of|And|With|For)\b/g, (s, _, i) => (i ? s.toLowerCase() : s)) || 'Project Area'
  );
}

// Classify accessories before the equipment they fit. For example, one of
// the holders in the price list actually has "Apple TV" as its SKU.
function role(l: DraftLine) {
  const { name, sku, category } = l;
  if (/parts (?:&|and) materials/i.test(name + ' ' + sku)) return 'supplies';
  if (/\b(?:HDMI|HDBaseT)\b/i.test(name) && /\b(?:extender|transmitter|balun|HDBaseT)\b/i.test(name)) return 'extender';
  if (/\bHDMI\b/i.test(name) && /\b(?:cable|lead|cord)\b/i.test(name)) return 'hdmi';
  if (bulkWire(l)) return 'wire';
  if (
    /\b(?:RCA|XLR)\b/i.test(name) &&
    /\b(?:cable|lead|cord)\b/i.test(name) &&
    !/\b(?:adapter|extender|tester|converter)\b/i.test(name)
  )
    return 'audioLead';
  if (/^wire & cable/i.test(category)) return 'wire';
  if (/\b(?:patch panel rack|vertical patch panel)\b/i.test(name)) return 'wallRack';
  if (/\bpatch panel\b/i.test(name)) return 'patch';
  if (/\b(?:jack|keystone|RJ45|patch (?:cord|cable)|wall plate|brush plate|blank cover)s?\b/i.test(name))
    return 'termination';
  if (/\b(?:junction box|camera mount)\b/i.test(name)) return 'junction';
  if (/\b(?:hard (?:disk )?drive|HDD)\b/i.test(name)) return 'drive';
  if (/\b(?:mount|holder|bracket|TotalMount)\b/i.test(name)) {
    if (/Apple TV|TotalMount/i.test(name)) return 'holder';
    if (/Beam|Arc|soundbar/i.test(name)) return 'barMount';
    if (/projector/i.test(name)) return 'projectorMount';
    if (/\bTVs?\b|TV Mounts/i.test(name + ' ' + category)) return 'mount';
  }
  if (/\b(?:rack mount|rack kit|rack panel|cable bar|vented panel|rack shelf|rack display|lacing bar)s?\b/i.test(name))
    return 'rackParts';
  if (/\b(?:driver|license)\b/i.test(name)) return 'driver';
  if (
    /\b(?:grille|rough[- ]in|preconstruction|backbox|bracket|stand|plate|stake|enclosure|cover|adapter|connector|shield|skin|jumper|injector|cord|mount|trim|wall box|cable)s?\b/i.test(
      name,
    )
  )
    return 'accessory';
  if (/\b(?:doorbell|G[4-9] (?:Pro )?Entry)\b/i.test(name)) return 'bell';
  if (/\b(?:network video recorder|NVR|UNVR)\b/i.test(name + ' ' + sku)) return 'recorder';
  if (
    /\b(?:wireless presentation system|clickshare c-\d+)\b/i.test(name) &&
    !/\b(?:buttons?|kit|remote|tray|holder|power supply)\b/i.test(name)
  )
    return 'presentation';
  if (
    /\bwireless\b/i.test(name) &&
    /\bsystem\b/i.test(name) &&
    !/\b(?:spare|replacement|standalone|charging|accessory|headphones?|intercom|gaming|receiver only|transmitter only|case|earpads?)\b/i.test(
      name,
    ) &&
    /\b(?:microphones?|mic|shure|sennheiser)\b/i.test(name + ' ' + category)
  ) {
    if (/\bheadset\b/i.test(name)) return 'headsetKit';
    if (/\bhandheld\b/i.test(name)) return 'handheldKit';
  }
  if (
    /\bheadset (?:microphone|mic)\b/i.test(name) &&
    !/\b(?:wireless system|system|kit|pack|receiver|transmitter)\b/i.test(name)
  )
    return 'headsetMic';
  if (/\b(?:conference|conferencing)\b/i.test(name)) return 'conference';
  if (/\b(?:golf|sports?) simulator (?:PC|computer)\b/i.test(name)) return 'simulatorPC';
  if (
    /\b(?:cameras?|(?:floodlight|indoor|outdoor|spotlight|stick up) cam|G[3-9] (?:Pro |Mini )?(?:Turret|Dome|Bullet|Instant|Flex|180)|AI PTZ)\b/i.test(
      name,
    )
  )
    return 'camera';
  if (/\b(?:access point|UniFi (?:U[67]|E7|AC))\b/i.test(name) || /^(?:AN-\d+-AP-|U[67]-|UAP-)/i.test(sku)) return 'ap';
  if (/\b(?:router|dream machine|cloud gateway|network gateway)\b/i.test(name)) return 'router';
  if (/^Networking > Switches/i.test(category) || /\b(?:network|PoE|port|UniFi|managed) switch\b/i.test(name))
    return 'switch';
  if (/\b(?:UPS|battery backup)\b/i.test(name)) return 'backup';
  if (/\b(?:surge protector|power conditioner|wattbox|power strip|power distribution)\b/i.test(name)) return 'power';
  if (buildsRack(l)) return 'rack';
  if (/^QC-PROWLTOUCH$/i.test(sku) || /alarm keypad/i.test(name)) return 'keypad';
  if (/^QC-PROA7/i.test(sku) || /\balarm (?:panel|kit|hub)\b/i.test(name)) return 'panel';
  if (/^QC-PROLTE/i.test(sku) || /\b(?:cellular|LTE) (?:module|communicator)\b/i.test(name)) return 'cell';
  if (/\b(?:contact sensor|entry sensor|door contact|window contact)\b/i.test(name)) return 'contact';
  if (/\bglass[ -]?break\b/i.test(name)) return 'glass';
  if (/\bmotion (?:detector|sensor)\b/i.test(name)) return 'motion';
  if (/\b(?:leak|flood)\b/i.test(name)) return 'water';
  if (/\bsmoke\b/i.test(name) && !/listener/i.test(name)) return 'smoke';
  if (/\bsiren\b/i.test(name)) return 'siren';
  if (/\b(?:motorized|manual) shade/i.test(name)) return 'shade';
  if (/\bBond Bridge\b/i.test(name)) return 'bridge';
  if (/^C4-CORE-LITE/i.test(sku)) return 'controlBundle';
  if (/\b(?:Halo|handheld remote)\b/i.test(name)) return 'remote';
  if (/\btouchscreen\b/i.test(name)) return 'touch';
  if (/^C4-CORE/i.test(sku) || /\b(?:control4 core|system controller)\b/i.test(name)) return 'control';
  if (/\b(?:streaming player|Apple TV|Fire TV Stick|Roku)\b/i.test(name)) return 'streamer';
  if (/\bprojector\b/i.test(name)) return 'projector';
  if (/\bscreen\b/i.test(name) && /projection|screen innovations/i.test(category + ' ' + name)) return 'screen';
  if (/\b(?:soundbar|Sonos (?:beam|arc))\b/i.test(name)) return 'bar';
  if (/\b(?:receiver|AVR)\b/i.test(name)) return 'receiver';
  if (/\b(?:TV|television)\b/i.test(name) || /Display Devices > (?:Outdoor )?TVs/i.test(category)) return 'tv';
  if (/\bSonos Port\b/i.test(name)) return 'port';
  if (/\b(?:amplifier|Sonos Amp)\b/i.test(name) || /^Amplifiers/.test(category)) return 'amp';
  if (/\b(?:subwoofer|Sonos Sub)\b/i.test(name)) return 'sub';
  if (/\b(?:speakers?|Sonos (?:Era|Move|One|Five))\b/i.test(name)) return 'speaker';
  if (/^Lighting/.test(category)) return 'lighting';
  if (/\b(?:deadbolt|door lock|smart lock)\b/i.test(name)) return 'lock';
  return 'other';
}

type Role = ReturnType<typeof role>;
export type Work = { role: Role; room: string; owned: boolean; units: number; line: DraftLine; evidence: string };
const choose = (rows: Work[], ...roles: Role[]) => rows.filter((w) => roles.includes(w.role));
const sum = (rows: Work[]) => rows.reduce((n, w) => n + w.units, 0);
const rooms = (rows: Work[]) => unique(rows.map((w) => w.room));
const match = (rows: Work[], re: RegExp) => rows.some((w) => re.test(w.line.name));
const inches = (rows: Work[]) => {
  const sizes = unique(rows.map((w) => /\b(\d{2,3})\s*(?:"|″|[- ]?inch)/i.exec(w.line.name)?.[1] ?? ''));
  return sizes.length === 1 && sizes[0] ? sizes[0] + '-inch ' : '';
};

function equipment(rows: Work[], label: string) {
  const supplied = sum(rows.filter((w) => w.owned));
  const purchased = sum(rows) - supplied;
  const describe = (count: number) => (count === 1 ? label : counted(count, label));
  if (supplied && purchased) return 'your ' + describe(supplied) + ' and ' + counted(purchased, 'new ' + label);
  if (supplied) return 'your ' + describe(supplied);
  return (purchased === 1 ? (/^(?:[aeiou]|8\d|11|18)/i.test(label) ? 'an ' : 'a ') : '') + describe(purchased);
}

const places = (names: string[]) => list(names.map((r) => (/^the /i.test(r) ? r : 'the ' + r)));

function positions(rows: Work[], preposition = 'at') {
  const locations = rooms(rows);
  if (locations.length === 1 || sum(rows) === locations.length) return preposition + ' ' + places(locations);
  const groups = new Map<number, string[]>();
  for (const room of locations) {
    const n = sum(rows.filter((w) => w.room === room));
    groups.set(n, [...(groups.get(n) ?? []), room]);
  }
  return (
    '— ' +
    list(
      [...groups].map(
        ([n, group]) => number(n) + (group.length > 1 ? ' each ' : ' ') + preposition + ' ' + places(group),
      ),
    )
  );
}

export type Section = (title: string, text: string) => void;
function wiring(plan: DraftPlan, transcript: string, tasks: readonly Task[], jobs: Work[], add: Section, setup: Setup) {
  const routes = plan.prewire ?? [];
  const budget = tasks.reduce((n, t) => n + (t.newRuns ?? 0), 0);
  const runs = (r: Route) => (r.locations ?? 0) * (r.cablesPerLocation ?? 0);
  const newWork = (r: Route) => r.status === 'new' && runs(r) > 0;
  const count = (rows: Route[]) => rows.reduce((n, r) => n + runs(r), 0);
  let pulls: Route[] = routes.filter(newWork);
  if (budget > count(pulls)) {
    // Provisional endpoints are added by the labor calculation, not written back
    // as consultation evidence. Use them only if that exact allowance survived.
    const proposed = plannedRoutes(plan, transcript, networkWork(plan.lines).endpoints, () => {}).filter(newWork);
    if (count(proposed) === budget) pulls = proposed;
  }
  const total = count(pulls);
  const heading = 'Wiring and Connections';
  const suppliedWire=budget>0 && budget===total && !plan.lines.length && !plan.pendingProducts?.length &&
    routes.every(r=>r.endpoint==='data' && !r.provisional && (r.status==='new'||r.status==='reuse')) && ownerSuppliedDataCable(transcript, total);
  if(suppliedWire)add(heading,'We’ll use the cable you have on site for the new runs.');
  const panel = pairedPanel(plan, transcript);
  if (panel && budget === total && total === 2) add(heading, panel);
  const delivery = confirmedCableDelivery(plan, transcript);
  if (delivery) {
    const box = delivery.boxes === 1 ? 'a separate unopened box' : number(delivery.boxes) + ' separate unopened boxes';
    add(heading, 'We’ll leave ' + box + ' of cable for you.' +
      (delivery.fromStock && total && total === budget ? ' We’ll use our own stock for the installed runs.' : ''));
  }
  const reuse = routes.filter((r) => r.status === 'reuse' && !(suppliedWire && r.endpoint==='data' &&
    /\b(?:boxes|cartons|rolls|spools|reels)\b/i.test(r.evidence??'') && !/\b(?:connected|testing|live cable|terminated|in service|tested)\b/i.test(r.evidence??'')));
  const byOthers = routes.filter((r) => r.status === 'others');
  const details = wiringDetails(transcript);
  const points = (routes: Route[]) => places(unique(routes.map((r) => location(r.room))));
  if (reuse.length) {
    const finish = tasks.some((t) => /terminat|existing cable/i.test(t.task ?? '') && !t.newRuns);
    const av = reuse.filter(
      (r) => (r.endpoint === 'speaker' || (r.endpoint === 'display' && /\bhdmi\b/i.test(r.evidence))) && runs(r) > 0,
    );
    const other = reuse.filter(
      (r) => !av.includes(r) && !(r.endpoint === 'other' && setup.turntable === location(r.room)),
    );
    if (av.length) {
      const groups = [av.filter((r) => r.endpoint === 'display'), av.filter((r) => r.endpoint === 'speaker')].filter(
        (g) => g.length,
      );
      const leads = groups.map(
        (g) => counted(count(g), g[0].endpoint === 'speaker' ? 'speaker cable' : 'HDMI cable') + ' in ' + points(g),
      );
      add(heading, 'Before connecting the equipment, we’ll test the existing wiring, including ' + list(leads) + '.');
    }
    if (other.length)
      add(
        heading,
        (finish
          ? 'We’ll finish both ends, label and test the existing wiring at '
          : 'We’ll use the existing wiring at ') +
          points(other) +
          '.',
      );
    if (av.length || other.length)
      add(
        heading,
        av.length
          ? 'If a run fails, we’ll discuss the options and get your approval before replacing it.'
          : 'If a run fails, we’ll review replacement options with you first.',
      );
  }
  const finishes = finishingByOthers(routes, tasks);
  if (finishes) {
    const trade = /\byour electrician (?:pulls|will pull|is pulling)\b/i.test(transcript) ? 'Your electrician' : 'Your contractor';
    add(heading, trade+' will pull '+counted(finishes,'data cable')+' to '+points(byOthers)+'. We’ll finish both ends, label and test each cable.');
    routeDetails(byOthers, finishes, transcript, add, true);
  } else if (byOthers.length) {
    const trades = unique(
      byOthers.map((r) => {
        const [room, detail] = r.room.split(/\s+[-–—]\s+/);
        if (r.endpoint === 'other' && details.fiberHandoff(r.evidence))
          return 'the internet service connection at ' + places([location(room)]);
        return detail
          ? location(detail).toLowerCase() +
              (/^whole (?:home|house)$/i.test(room) ? ' throughout the home' : ' at ' + places([location(room)]))
          : 'the separate ' + (r.endpoint === 'data' && runs(r) === 1 ? 'data line' : 'wiring') + ' at ' + places([location(room)]);
      }),
    );
    if (byOthers.every((r) => r.endpoint === 'camera' && !/ [-–—] /.test(r.room))) {
      const locations = unique(byOthers.map((r) => location(r.room)));
      add(heading, 'Others will provide the camera connections at ' + places(locations) + '.');
    } else add(heading, 'Work by others includes ' + list(trades) + '.');
  }
  // No material quantity, device count or unallocated labor can authorize a pull.
  if (!budget || total > budget) {
    if (total || (!finishes && choose(jobs, 'wire').length))
      add(heading, 'Cable installation depends on confirming the routes, access and who will do the work.');
    return 0;
  }
  const types = new Map<string, Map<string, number>>();
  for (const r of pulls) {
    const cable = routeCableType(r);
    const destination = location(wiringDestination(r.room));
    const room =
      r.endpoint === 'data' &&
      runs(r) === 1 &&
      !/printer/i.test(destination) &&
      destination !== 'Project Area' &&
      details.printerOutlet(r.evidence)
        ? destination + ' Printer'
        : destination;
    const future = /\b(?:future|prewire only|for later|later phase)\b/i.test(r.evidence ?? '');
    const planned = (...roles: Role[]) =>
      !future &&
      choose(jobs, ...roles).some(
        (w) => room === w.room || room.startsWith(w.room + ' ') || w.room.startsWith(room + ' '),
      );
    const forLater = (role: Role, label: string) => (planned(role) ? '' : 'future ') + label;
    const type =
      cable === 'speaker'
        ? planned('speaker', 'sub')
          ? 'speaker'
          : 'future speaker'
        : cable === 'shade'
          ? forLater('shade', 'shade control')
          : cable === 'alarm'
            ? forLater('contact', 'alarm')
            : cable === 'hdmi'
              ? 'HDMI'
              : r.endpoint === 'camera' && planned('bell') && !planned('camera')
                ? 'doorbell'
                : r.endpoint === 'camera'
                  ? forLater('camera', 'camera')
                  : r.endpoint === 'ap'
                    ? forLater('ap', 'Wi-Fi')
                    : /\b(?:door ?bell|video entry)\b/i.test(r.evidence ?? '')
                      ? forLater('bell', 'doorbell')
                      : r.endpoint === 'display' && planned('projector')
                        ? 'projector'
                        : r.endpoint === 'display'
                          ? cable === 'data' && /\bcat[ -]?(?:6|six)\b/i.test(r.evidence ?? '')
                            ? 'Cat 6'
                            : forLater('tv', 'display')
                          : r.endpoint === 'touchscreen'
                            ? forLater('touch', 'touchscreen')
                            : cable === 'data'
                              ? 'data'
                              : 'low-voltage';
    const group = types.get(type) ?? new Map<string, number>();
    group.set(room, (group.get(room) ?? 0) + runs(r));
    types.set(type, group);
  }
  const preliminary = pulls.some((r) => r.provisional) || tasks.some((t) => t.provisionalRuns);
  const open = pulls.length && pulls.every((r) => r.access === 'open') &&
    /\b(?:before (?:the )?(?:walls? (?:close|are closed)|drywall|sheetrock)|when (?:the )?walls? close)\b/i.test(transcript);
  if (budget === total) routeDetails(pulls, budget, transcript, add, false,
    tasks.some(t=>t.newRuns && /for the approved access openings together/.test(t.basis ?? '')));
  const notice = preliminary ? 'The preliminary allowance covers ' : 'We’ll install ';
  const returns = tasks.some((t) => t.newRuns && /for returning to the data locations for trim/i.test(t.basis ?? ''));
  const labeling = returns
    ? 'We’ll label both ends of each run and protect the wiring until trim.'
    : 'We’ll label both ends, finish the connections and test each run.';
  const hasNotice = plan.scope.startsWith('Provisional cabling scope — ' + budget + ' cable run');
  add(
    heading,
    hasNotice
      ? 'We’ll install the listed cables. ' + labeling
      : notice + counted(budget, 'cable run') + (open ? ' before the walls close. ' : '. ') + labeling,
  );
  if (total < budget)
    add(heading, 'Locations for ' + counted(budget - total, 'additional run') + ' still need confirmation.');
  const record = tasks.some((t) => t.newRuns && /for measured location records and photos/i.test(t.basis ?? ''));
  if (record)
    add(
      heading,
      'Before the walls close, we’ll photograph the concealed wiring at the agreed locations and record measurements so the cable ends can be found later.',
    );
  if (returns) add(heading, 'We’ll return for trim to finish and test the agreed data connections.');
  for (const r of pulls) {
    if (!['data', 'display'].includes(r.endpoint) || routeCableType(r) !== 'data') continue;
    const room = location(wiringDestination(r.room));
    if (room === 'Project Area' || jobs.some((w) => w.room === room && ['tv', 'projector', 'ap'].includes(w.role)))
      continue;
    if (
      pulls.some(
        (other) => other !== r && routeCableType(other) === 'data' && location(wiringDestination(other.room)) === room,
      )
    )
      continue;
    if (details.disconnectedRuns(room, runs(r)))
      add(
        heading,
        'After testing, we’ll leave ' +
          places([room]) +
          ' ' +
          (runs(r) === 1 ? 'line' : 'lines') +
          ' disconnected from the switch.',
      );
  }
  if (
    !record &&
    pulls.some((r) => routeCableType(r) === 'speaker') &&
    /\b(?:we|i)(?:'ll| will)\b.{0,38}\b(?:tag|label)\b.{0,65}\b(?:photo|picture)\b.{0,42}\bbefore\b.{0,44}\btrim\b/i.test(
      transcript.replace(/’/g, "'"),
    ) &&
    !/\b(?:no|skip|without|don't take)\b.{0,20}\b(?:photos?|pictures?)\b/i.test(transcript)
  )
    add(heading, 'We’ll photograph the labeled speaker wiring before the trim goes on.');
  if (
    pulls.some((r) => routeCableType(r) === 'data') &&
    /\bwe(?:'ll| will) (?:bring|supply|provide) (?:the )?patch (?:cables|cords)\b/i.test(
      transcript.replace(/’/g, "'"),
    ) &&
    !/\b(?:skip|don't need|no new|already have)\b.{0,12}\bpatch (?:cables|cords)\b/i.test(transcript)
  )
    add(heading, 'We’ll confirm the patch cord lengths needed to connect the equipment.');
  if (
    returns &&
    /\b(?:our|your|existing|spare) (?:cat ?6 )?(?:patch panel|ports?)\b/i.test(transcript) &&
    /\bpunch(?:ed)? down\b/i.test(transcript) &&
    !choose(jobs, 'patch').length &&
    !/\b(?:no|skip|replace|remove|instead of) (?:the |your |our )?(?:existing )?patch panel\b/i.test(transcript)
  )
    add(heading, 'At the other end we’ll use the available ports on your existing patch panel.');
  const wire = choose(jobs, 'wire');
  if (match(wire, /direct[- ]burial/i))
    add(heading, 'We’ll confirm the route for the direct burial cable before work starts.');
  for (const [type, group] of types) {
    const names = [...group.keys()];
    const counts = [...group.values()];
    const uniform = new Set(counts).size === 1;
    const target = uniform
      ? places(names)
      : list([...group].map(([name, n]) => counted(n, 'run') + ' to ' + places([name])));
    const subject = uniform ? counted(counts[0], type + ' cable') : type + ' wiring';
    const active = (type === 'camera' || type === 'Wi-Fi' || type === 'doorbell') && uniform && counts[0] === 1;
    if (active && names.length > 1) {
      add(
        heading,
        'Each of the ' +
          number(names.length) +
          ' ' +
          (type === 'Wi-Fi' ? 'Wi-Fi access point' : type) +
          ' locations has a dedicated run.',
      );
      continue;
    }
    const route = names.length === 1 && /\bto\b/.test(names[0]);
    const direction = route ? ' from ' : ' to ';
    const destination = uniform
      ? (counts[0] === 1 ? ' runs' : ' run') +
        direction +
        (names.length > 1 ? 'each of ' : '') +
        target.replace(/ Via /g, ' via ')
      : ' includes ' + target;
    add(heading, subject[0].toUpperCase() + subject.slice(1) + destination + '.');
  }
  return budget;
}

type Setup = ReturnType<typeof commissioning> & { replacement?: string };
function roomWork(
  room: string,
  rows: Work[],
  all: Work[],
  add: Section,
  service: Service,
  pendingAudio: boolean,
  setup: Setup,
) {
  const select = (...roles: Role[]) => choose(rows, ...roles);
  const has = (...roles: Role[]) => !!select(...roles).length;
  const says = (re: RegExp) =>
    rows.some(
      (w) =>
        w.role === 'tv' &&
        re.test(w.evidence) &&
        !/\?|\b(?:no|not|without|skip|exclude|optional|future|instead|later|maybe|don['’]t)\b/i.test(w.evidence),
    );
  const write = (text: string) => add(room, text);
  const tv = select('tv');
  const mounts = select('mount');
  const bars = select('bar');
  const players = select('streamer');
  const screens = select('screen');
  if (tv.length) {
    const display = equipment(tv, inches(tv) + (match(tv, /outdoor/i) ? 'outdoor TV' : 'TV'));
    if (sum(mounts) === sum(tv)) {
      const arm = mounts.every((w) => /full[- ]motion|articulating/i.test(w.line.name));
      const tilt = mounts.every((w) => /tilt/i.test(w.line.name));
      const bracket = arm ? 'full-motion mount' : tilt ? 'tilting mount' : 'wall mount';
      write(
        'We’ll confirm the viewing height, wall support and outlet clearance before fitting ' +
          display +
          (sum(tv) === 1 ? ' on a ' + bracket : ' on ' + bracket + 's') +
          '.' +
          (arm
            ? (setup.viewing ? ' We’ll check the view from the ' + setup.viewing : ' We’ll check the viewing angles') +
              ' and make sure the cables can move freely as the screen turns.'
            : tilt
              ? ' We’ll set the tilt from your viewing position.'
              : ''),
      );
    } else {
      const feet = says(/\b(?:feet|stand|tabletop|freestanding)\b/i);
      write(
        'We’ll set up ' +
          display +
          (feet ? ' on its stand' : '') +
          ' and check the picture and sound from your viewing position.',
      );
    }
    if (says(/\bYouTube\b/i)) write('We’ll try a video with you in the YouTube app.');
  } else if (mounts.length) {
    const kind = match(mounts, /tilt/i) ? 'tilting ' : match(mounts, /full[- ]motion/i) ? 'full-motion ' : '';
    write(
      service('owned-screen')
        ? 'We’ll check mounting compatibility and wall support before hanging your existing TV on the ' +
            kind +
            'bracket. We’ll check the sightline with you from your usual seat.'
        : 'We’ll check the wall and mounting pattern before fitting the ' + kind + 'TV bracket.',
    );
    if (service('owned-player'))
      write(
        'We’ll connect your Apple TV 4K and practice turning the TV on, changing the volume and starting a show with its remote.',
      );
  }
  if (bars.length) {
    const label = equipment(bars, 'soundbar');
    const follows = match(select('barMount'), /TV Mount|extendable mount/i);
    write(
      (follows
        ? 'The TV bracket will carry the soundbar with the screen. '
        : has('barMount')
          ? 'The soundbar will sit on its own bracket. '
          : '') +
        'We’ll connect ' +
        (has('barMount') && !bars.some((w) => w.owned) ? 'the soundbar' : label) +
        (setup.suppliedLead === room ? ' to the TV’s eARC port with the included HDMI cable' : '') +
        (match(bars, /Sonos (?:Beam|Arc)/i)
          ? ' and show you how to adjust speech and night settings.'
          : ' and check dialogue at your usual listening level.'),
    );
  } else if (has('barMount')) write('We’ll fit the soundbar bracket and check clearance.');
  if (players.length) {
    const apple = match(players, /Apple TV/i);
    const player = equipment(players, apple ? 'Apple TV' : 'streaming player');
    const placement = has('holder') ? (tv.length ? ' behind the screen' : ' in its holder') : '';
    write(
      'For streaming, we’ll ' +
        (placement ? 'secure ' : 'set up ') +
        player +
        placement +
        (has('hdmi') ? ', connect it over HDMI and test playback.' : ' and test playback.'),
    );
  } else if (service('apple-reconnect') && sum(tv) === 1 && sum(choose(all, 'tv')) === 1) {
    write(
      'We’ll reconnect your Apple TV 4K' +
        (select('hdmi').some((w) => !w.owned) ? ' with the new HDMI cable' : '') +
        ', join it to your Wi-Fi and test playback, power and volume with your remote.',
    );
  } else {
    if (has('holder')) write('We’ll fit the streaming player holder and check access to the connections.');
    if (has('hdmi'))
      write(setup.replacement ?? 'We’ll connect the HDMI lead and check the picture and sound when switching inputs.');
  }
  if (screens.length)
    write(
      'We’ll position ' +
        equipment(screens, inches(screens) + 'projection screen') +
        ' and check the sightlines from the seats.',
    );
  if (has('projector'))
    write(
      'We’ll check the lens position, ' +
        (has('projectorMount') ? 'mount' : 'set up') +
        ' the projector and adjust the picture to fit the screen.',
    );
  else if (has('projectorMount')) write('We’ll check alignment and prepare the projector mount.');
  if (has('extender')) write('We’ll connect the video extender and check the signal at the far end.');
  if (has('receiver')) write('At the receiver, we’ll assign the inputs and check the sound from each channel.');
  if (has('sub'))
    write(
      'We’ll position ' +
        equipment(select('sub'), 'subwoofer') +
        (pendingAudio
          ? '. We can test the sound once the separate landscape amplifier is approved and installed.'
          : ' and check the bass balance at the listening position.'),
    );
  if (has('amp', 'port')) {
    const feeds = (role: Role) => {
      const destinations = rooms(choose(all, 'speaker', 'sub')).filter((name) =>
        select(role).some((w) => {
          const label = w.line.system.toLowerCase();
          const destination = name.toLowerCase();
          return label.includes(destination) || (destination === 'screened porch' && /\bporch\b/.test(label));
        }),
      );
      return destinations.length ? ' for ' + places(destinations) : '';
    };
    if (has('amp'))
      write(
        'We’ll connect ' +
          equipment(select('amp'), 'amplifier') +
          feeds('amp') +
          ' and verify the speaker connections and volume settings.',
      );
    if (has('port'))
      write(
        (pendingAudio
          ? 'Once the separate landscape amplifier is approved and installed, we can connect '
          : 'For music, we’ll connect ') +
          equipment(select('port'), 'Sonos Port') +
          ' to the audio input' +
          feeds('port') +
          '.',
      );
  }
  if (has('shade')) {
    const motorized = match(select('shade'), /motorized/i);
    write(
      'We’ll confirm the window measurements and fabric selection before fitting ' +
        equipment(select('shade'), motorized ? 'motorized shade' : 'shade') +
        '. We’ll check the fit and travel at each window.',
    );
  }
  if (has('shade') && service('shade-scenes'))
    write('You’ll be able to raise and lower the shades individually or together.');
  if (has('bridge'))
    write(
      'We’ll verify compatibility before pairing the bridge' +
        (has('driver') ? ' and testing the controls through Control4.' : ' and testing the controls.'),
    );
  if (has('control', 'controlBundle'))
    write('We’ll program the controller and check that each command reaches the right device.');
  if (has('driver') && !has('bridge')) write('We’ll configure the control software and test the commands it supports.');
  if (has('remote', 'controlBundle')) {
    write(
      'After pairing ' +
        (has('controlBundle') ? 'the included remote' : equipment(select('remote'), 'remote')) +
        ', we’ll test power, input selection and volume.',
    );
    if (service('controls')) write('We’ll simplify the source menu to match how you use the room.');
    if (service('timing'))
      write('Starting with everything off, we’ll check the order and timing of the startup commands.');
    if (service('playback'))
      write('We’ll try to reproduce the playback problem and retest before recommending any further work.');
  }
  if (has('touch')) write('We’ll set up the touchscreen and walk through the room controls with you.');
  if (has('lighting')) write('We’ll set up and test the lighting controls with the fixtures they operate.');
  if (has('lock')) write('We’ll check the door thickness and hardware fit before installing and testing the lock.');
  if (has('wallRack', 'rack', 'rackParts', 'patch')) {
    const rack = has('wallRack')
      ? 'fit the wall bracket'
      : has('rack')
        ? 'assemble the rack'
        : 'organize the rack connections';
    write(
      'We’ll ' +
        rack +
        (has('patch')
          ? ', install the patch panel and number the connections.'
          : ' and secure the cables so the equipment stays accessible for service.'),
    );
  }
  if (has('power')) write('We’ll check the load before connecting the equipment to protected power.');
  if (has('backup')) write('We’ll connect the battery backup and test the changeover under load.');
  if (has('router', 'switch')) {
    const work = [
      has('router') && 'configure the router for your internet connection',
      has('switch') && 'connect the wired devices to the switch',
    ].filter((s): s is string => !!s);
    write('Before switching over, we’ll ' + list(work) + '.');
    if (service('segmentation')) write('We’ll keep payment traffic separate from other network activity.');
    if (service('pos')) write('We’ll test the register connections with your staff.');
  }
  if (has('bell'))
    write(
      'We’ll install ' +
        equipment(select('bell'), 'video doorbell') +
        ' and test the view and incoming calls with you.',
    );
  if (has('recorder'))
    write(
      'We’ll set up ' +
        equipment(select('recorder'), 'video recorder') +
        (has('drive')
          ? ' with local storage and test recording and playback. How far back you can look depends on activity and recording settings.'
          : '. Recording depends on confirming storage.'),
    );
  else if (has('drive')) write('We’ll fit the storage drive and check that it is recognized.');
  if (has('panel'))
    write(
      'We’ll ' +
        (service('panel-lead') ? 'route the low-voltage power lead, ' : '') +
        'install the alarm panel and name the zones so you can tell which location triggered an alert.',
    );
  if (has('cell')) write('The cellular communicator will be tested for reception at the panel.');
  if (has('keypad')) write('We’ll pair the secondary alarm control and test arming and disarming here.');
  if (has('siren')) write('We’ll test the siren and check where you can hear it.');
  if (has('simulatorPC'))
    write('We’ll set up the simulator computer and check the display, controls and tracking connections with you.');
  if (has('conference')) write('We’ll set up the conference equipment and test it on a call.');
  if (has('headsetKit', 'handheldKit')) {
    const units = sum(select('headsetKit', 'handheldKit'));
    write(
      'We’ll set up ' +
        list([
          ...(has('headsetKit') ? [equipment(select('headsetKit'), 'wireless headset system')] : []),
          ...(has('handheldKit') ? [equipment(select('handheldKit'), 'wireless handheld system')] : []),
        ]) +
        '.',
    );
    write(
      units > 1
        ? 'We’ll confirm suitable frequencies, set levels and walk the space with the microphones in use together to check for dropouts and feedback.'
        : 'We’ll confirm a suitable frequency, set the level and check speech throughout the space.',
    );
  }
  if (has('headsetMic'))
    write(
      'We’ll check the fit and connector of ' +
        equipment(select('headsetMic'), 'headset microphone') +
        ' against the transmitter before use.',
    );
  if (has('presentation'))
    write(
      'We’ll connect ' +
        equipment(select('presentation'), 'wireless presentation system') +
        ' to the video setup and test screen sharing from a laptop.',
    );
  if (
    has('audioLead') &&
    !has('headsetKit', 'handheldKit', 'port') &&
    !(
      setup.retainedSources?.room === room &&
      service('retained-sources') &&
      !pendingAudio &&
      select('audioLead').every((w) => /\bRCA\b/i.test(w.line.name))
    )
  )
    write('We’ll fit the listed audio leads and test the signal at both ends.');
  if (has('other')) write('We’ll confirm placement and check the connections on the other equipment listed here.');
}

function systems(rows: Work[], add: Section, service: Service, pendingAudio: boolean) {
  const select = (...roles: Role[]) => choose(rows, ...roles);
  const speakers = select('speaker');
  const aps = select('ap');
  const cameras = select('camera');
  const headline: string[] = [];
  const goals: string[] = [];
  const handsOn: string[] = [];
  function topic(title: string, outcome: string, demo?: string) {
    headline.push(title);
    goals.push(outcome);
    if (demo) handsOn.push(demo);
  }
  const displays = select('tv');
  const bars = select('bar');
  if (select('headsetKit', 'handheldKit').length)
    topic('Wireless Microphones', 'make speech easier to follow throughout the room', 'adjust microphone levels');
  if (select('presentation').length)
    topic('Wireless Presentation', 'let presenters share from a laptop', 'switch between sources');
  if (displays.length) {
    const locations = rooms(displays);
    const swivel = select('mount').find(
      (w) =>
        /full[- ]motion|articulating/i.test(w.line.name) &&
        displays.some((d) => d.room === w.room && d.units === w.units),
    );
    const title = (locations.length <= 2 ? list(locations) + ' ' : '') + (sum(displays) > 1 ? 'TVs' : 'TV');
    topic(
      title + (bars.length && !speakers.length ? ' and Sound' : ''),
      swivel
        ? 'make the ' + swivel.room + ' TV easy to turn toward different seats'
        : 'set up everyday viewing in ' + places(locations),
      'switch inputs and adjust the volume',
    );
    const others = locations.filter((r) => swivel && r !== swivel.room);
    if (others.length) goals.push('set up the TV in ' + places(others));
    if (bars.length) goals.push('make dialogue easier to hear');
  } else if (bars.length) topic('TV Sound', 'make dialogue easier to hear', 'adjust the sound settings');
  if (select('projector').length) topic('Projection', 'set up a large picture for movie nights', 'start a movie');
  else if (select('screen').length) topic('Projection Screen', 'prepare the viewing area for projection');
  if (speakers.length) {
    const ceiling = speakers.filter((w) => /ceiling/i.test(w.line.name));
    const outdoor = speakers.filter((w) => /landscape|outdoor/i.test(w.line.name) && !ceiling.includes(w));
    const portable = speakers.filter((w) => /\bSonos (?:Move|Roam)\b/i.test(w.line.name) && !outdoor.includes(w));
    const other = speakers.filter((w) => !ceiling.includes(w) && !outdoor.includes(w) && !portable.includes(w));
    const heading = 'Speakers and Sound';
    if (ceiling.length)
      add(heading, 'We’ll fit ' + equipment(ceiling, 'ceiling speaker') + ' ' + positions(ceiling, 'in') + '.');
    if (outdoor.length)
      add(
        heading,
        'We’ll install ' +
          equipment(outdoor, 'outdoor speaker') +
          ' ' +
          positions(outdoor) +
          '. We’ll aim ' +
          (sum(outdoor) === 1 ? 'it' : 'them') +
          ' toward your seating area.',
      );
    if (portable.length)
      add(heading, 'We’ll set up ' + equipment(portable, 'portable speaker') + ' ' + positions(portable, 'in') + '.');
    if (other.length) {
      // When one member of a pair belongs to the client, call it out in
      // that room rather than pooling unrelated speakers across the home.
      if (other.some((w) => w.owned)) {
        for (const room of rooms(other)) {
          const at = other.filter((w) => w.room === room);
          add(heading, 'We’ll connect ' + equipment(at, 'speaker') + ' in ' + places([room]) + '.');
        }
      } else add(heading, 'We’ll connect ' + equipment(other, 'speaker') + ' ' + positions(other, 'in') + '.');
    }
    if (service('room-tuning')) add(heading, 'We’ll take measurements at the seats and adjust the sound for the room.');
    else if (select('amp', 'receiver').length && !pendingAudio)
      add(heading, 'We’ll check the balance between channels from your listening position.');
    if (pendingAudio)
      add(
        heading,
        'The landscape speakers need a separate amplifier. That amplifier and its setup are outside this total. We’ll confirm the design and price with you before proceeding.' +
          (service('audio-walk')
            ? ' The listening session assumes that approval. If you defer the amplifier, we’ll revisit the time allowed for that session.'
            : ''),
      );
    else if (service('audio-walk'))
      add(heading, 'We’ll walk the listening areas with you and compare separate and grouped playback.');
    const outdoors = outdoor.length === speakers.length;
    topic(
      outdoors ? 'Outdoor Audio' : 'Room Audio',
      pendingAudio
        ? 'prepare the outdoor wiring and confirm the amplifier design with you'
        : outdoors
          ? 'bring music to your outdoor seating areas'
          : 'balance the sound across your listening areas',
      !pendingAudio && select('amp', 'port').length ? 'play music' : undefined,
    );
  }
  if (service('audio-routing'))
    add(
      'Music Playback',
      'We’ll separate the amplifier inputs so you can choose different music for each area. We’ll check the volume in each one and play them together.',
    );
  if (select('shade').length) {
    const motorized = match(select('shade'), /motorized/i);
    topic(
      motorized ? 'Motorized Shades' : 'Shades',
      'reduce glare in ' + places(rooms(select('shade'))),
      motorized ? 'operate the shades' : undefined,
    );
  }
  if (select('remote', 'control', 'controlBundle', 'touch').length)
    topic('Controls', 'simplify your everyday controls', displays.length ? undefined : 'use the room controls');
  if (select('port', 'amp').length && !speakers.length)
    topic(
      'Music',
      service('audio-routing') ? 'give you independent music choices' : 'set up music playback',
      'select music',
    );
  if (aps.length) {
    const placements = rooms(aps);
    const heading = 'Wi-Fi Coverage';
    add(
      heading,
      'We’ll install ' +
        equipment(aps, 'access point') +
        ' ' +
        positions(aps, 'in') +
        '. After checking power and connections, we’ll test reception where you use your devices.',
    );
    if (service('cutover')) add(heading, 'We’ll switch off the old wireless signal once the new network is ready.');
    if (service('radio-tuning')) {
      const count = sum(aps.filter((w) => !w.owned));
      const target = count === 1 ? 'the new access point' : count ? 'the new access points' : 'your access points';
      add(heading, 'We’ll tune ' + target + ' to work with your existing equipment and check for overlap.');
    }
    if (service('roaming')) add(heading, 'We’ll check the connection as you move between rooms.');
    topic(
      select('router', 'switch').length ? 'Networking' : 'Wi-Fi',
      'improve wireless coverage' + (placements.length <= 2 ? ' in ' + places(placements) : ''),
      'connect a device to Wi-Fi',
    );
  } else if (select('router', 'switch').length)
    topic('Network', 'connect your wired devices', 'check the network connection');
  if (cameras.length) {
    const boxes = select('junction');
    const boxed = rooms(cameras).every(
      (room) => sum(boxes.filter((w) => w.room === room)) === sum(cameras.filter((w) => w.room === room)),
    );
    add(
      'Camera Views',
      'We’ll mount ' +
        equipment(cameras, 'camera') +
        ' ' +
        positions(cameras) +
        '.' +
        (boxed ? ' Each camera connection will have its own junction box.' : '') +
        ' We’ll review the views with you and adjust the framing for privacy.',
    );
    const records =
      select('recorder').some((r) => select('drive').some((d) => d.room === r.room)) ||
      (!select('recorder').length && service('camera-training'));
    topic(
      'Cameras',
      records ? 'let you review recorded video on site' : 'give you a live view of the selected areas',
      records
        ? service('camera-training')
          ? select('recorder').length
            ? 'find and export a video clip'
            : undefined
          : 'play back a recording'
        : 'check the live views',
    );
  }
  if (select('bell').length) topic('Video Entry', 'show you who is at the door', 'answer the doorbell');
  const sensors: [Role, string, string][] = [
    ['contact', 'contact sensor', 'We’ll open each one and check that the panel shows the right location.'],
    ['glass', 'glass break sensor', 'We’ll test detection with the window coverings in place.'],
    ['motion', 'motion sensor', 'A walk test will check the detection area.'],
    ['water', 'leak detector', 'Each one will be tested separately.'],
    ['smoke', 'supplemental smoke detector', 'We’ll confirm placement before installation and test each device.'],
  ];
  for (const [role, label, check] of sensors) {
    const group = select(role);
    if (!group.length) continue;
    const unit =
      role === 'smoke' && match(group, /smoke, heat and CO/i)
        ? 'supplemental smoke, heat and carbon monoxide detector'
        : label;
    add(
      'Alarm Sensors',
      'We’ll fit ' + equipment(group, unit) + ' ' + positions(group, role === 'contact' ? 'at' : 'in') + '. ' + check,
    );
  }
  if (select('panel', 'keypad', 'cell', 'siren', ...sensors.map(([role]) => role)).length) {
    topic(
      'Alarm',
      'help you identify the source of an alarm',
      select('panel', 'keypad').length ? 'arm and disarm the alarm' : undefined,
    );
  }
  return { headline, goals, handsOn };
}

// Include commissioning decisions only alongside equipment in the paid
// installation. Never copy a sentence, name, credential or price from speech.
function handoverDetails(
  rows: Work[],
  add: Section,
  service: Service,
  transcript: string,
  pendingAudio: boolean,
  setup: Setup,
) {
  const select = (...roles: Role[]) => choose(rows, ...roles);
  const has = (...roles: Role[]) => !!select(...roles).length;
  const accepted = acceptedHandoff(transcript);
  const sentences = transcript
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .split(/[.!;\n]|(?<=\?)(?:\s|$)/)
    .filter((s) => !s.includes('?'));
  const agreed = (action: RegExp, withdrawn: RegExp) => {
    let decision = false;
    for (const s of sentences) {
      if (
        withdrawn.test(s) ||
        (action.test(s) &&
          /\b(?:do not|don't|never|won't|not going to|skip) (?:disable|enable|turn|try|test|switch|change|do|schedule|group|add|install|set up|make|place|move)\b/.test(
            s,
          ))
      )
        decision = false;
      else if (
        action.test(s) &&
        !/\b(?:maybe|if we|if you|might|not yet|at my last|hypothetical|example|eventually|next year|ignore|previous project|not asking|do not need|don't need|do not want to|don't want to|not planning to)\b/.test(
          s,
        )
      )
        decision = true;
    }
    return decision;
  };
  const sonosBar = select('bar').filter((w) => /\bSonos (?:Beam|Arc)\b/i.test(w.line.name));
  const musicZones = select('speaker').filter((w) => /\bSonos (?:Era|Move|One|Five)\b/i.test(w.line.name));
  const screen = sum(select('tv')) === 1 ? select('tv')[0] : undefined;
  if (
    screen &&
    sum(select('mount').filter((w) => w.room === screen.room)) === 1 &&
    accepted(
      /\b(?:we'll|we will|i'll|i will) (?:check|verify|make sure)\b.{0,100}\bshutters?\b.{0,48}\b(?:clear|open|swing|move|travel)\w*\b/,
      /\b(?:remove|removing|take down|no|ignore|skip|don't check|do not check)\b.{0,28}\bshutters?\b/,
    )
  )
    add(
      'Before Installation',
      'We’ll check the stud and outlet positions and make sure the shutters can open fully before drilling.',
    );

  if (
    screen &&
    service('apple-reconnect') &&
    !has('streamer', 'holder') &&
    accepted(
      /\b(?:i'll|we'll|we will|i will) (?:use|reuse|keep) (?:your |the existing )shelf and strap\b.{0,100}\bapple (?:tv|remote)\b/,
      /\b(?:remove|skip|replace|no|don't use|do not use)\b.{0,26}\b(?:strap|shelf)\b/,
    )
  )
    add(screen.room, 'We’ll secure the player on your existing shelf with its retaining strap.');
  if (
    sum(select('sub')) === 1 &&
    sum(sonosBar) === 1 &&
    select('sub')[0].room === sonosBar[0].room &&
    !pendingAudio &&
    accepted(
      /\b(?:i'll|we'll|i will|we will) (?:show|teach)\b.{0,45}\b(?:adjust (?:the )?bass|bass (?:adjustment|control|settings?))\b/,
      /\b(?:skip|no|cancel|don't|do not)\b.{0,35}\b(?:bass|lesson|training)\b/,
    )
  )
    add(sonosBar[0].room, 'We’ll show you how to turn the bass down for quieter listening.');

  // A pair in a music zone is not necessarily a pair of surround speakers.
  // Require matching devices, one compatible room and an agreed assignment.
  const rear = musicZones.filter((w) => /\bSonos Era (?:100|300)\b/i.test(w.line.name));
  if (
    sum(sonosBar) === 1 &&
    sum(rear) === 2 &&
    rear.every((w) => w.room === sonosBar[0].room && w.line.sku && w.line.sku === rear[0].line.sku) &&
    !pendingAudio &&
    accepted(
      /\b(?:set|pair|configure|use|assign|connect)\b.{0,45}\b(?:left and right|rear) surrounds?\b.{0,40}\b(?:beam|arc|soundbar)\b/,
      /\b(?:no|not|skip|remove|cancel|without|don't|do not|instead|separate)\b.{0,45}\b(?:surrounds?|rears?|rear speakers?|era|pair)\b|\b(?:stereo pair|separate rooms?) instead\b/,
    )
  )
    add(
      sonosBar[0].room,
      'We’ll pair the two rear speakers with the soundbar and check the left and right surround channels from your seats.',
    );
  if (setup.turntable) {
    if (setup.stands)
      add(
        setup.turntable,
        'We’ll check the stability and clearance of your existing stands, then position the left and right speakers and check the sound from your seat.',
      );
    add(
      setup.turntable,
      'We’ll check the LINE setting on your turntable, connect it to the amplifier with your existing RCA cable and test both channels.' +
        (setup.manual
          ? ' We’ll leave automatic switching off and show you how to select the turntable when you want to play a record.'
          : ''),
    );
  }
  if (service('audio-training') && !pendingAudio && rooms([...sonosBar, ...musicZones, ...select('amp')]).length > 1) {
    add(
      'Music Playback',
      sourcePlayback(setup.retainedSources, transcript, service) ??
        (setup.turntable && setup.twoPhones
          ? 'You’ll sign in on your own phones. Together we’ll group the rooms, play a record and check the timing and volume in each room. Then you’ll practice separating the rooms to stream music in one while the record keeps playing in the other.'
          : guidedPhonePlayback(transcript)
            ? 'You’ll each practice on your own phone. We’ll start music in one room, add the others, then adjust the volume and stop playback in just one room while the music continues elsewhere.'
            : 'You’ll practice playing music in one room, grouping rooms and separating them again. We’ll check the volume in each room together.'),
    );
    if (
      match(musicZones, /\bSonos Move\b/i) &&
      agreed(
        /\b(?:show you|teach (?:me|us)|demonstrate)\b.{0,30}\bbluetooth\b.{0,25}\bphone\b/,
        /\b(?:skip|no|without|don't|do not|never|cancel|disable)\b.{0,25}\bbluetooth\b/,
      )
    )
      add(
        'Music Playback',
        'We’ll show you how to play music from your phone over Bluetooth when the portable speaker is beyond Wi-Fi range.',
      );
  }
  const keepPlayer = accepted(
    /\b(?:let's |we'll )?(?:leave|keep|reuse) (?:the |your |our |existing )*apple tv\b/,
    /\b(?:remove|don't use|skip|replace|unplug|take down|discard|move) (?:the |your |our |existing )*apple tv\b/,
  );
  if (
    keepPlayer &&
    !service('apple-reconnect') &&
    !has('streamer') &&
    sum(select('tv')) === 1 &&
    sum(sonosBar) === 1 &&
    select('tv')[0].room === sonosBar[0].room &&
    /\b(?:eARC|audio return)\b/i.test(transcript) &&
    accepted(
      /\b(?:(?:try|test|check)\b.{0,40}\beverything (?:being |switched |turned )?off|make sure the volume works\b.{0,35}\bremote)\b/,
      /\b(?:don't|skip|no|without)\b.{0,30}\b(?:remote|startup|earc|audio return|power test)\b/,
    )
  ) {
    add(
      sonosBar[0].room,
      'We’ll keep your Apple TV in place and check the audio return from the TV to the soundbar. Starting with everything off, we’ll try playback, volume and shutdown with your remote.',
    );
  }
  if (
    !pendingAudio &&
    !service('audio-training') &&
    match(select('amp'), /Sonos Amp/i) &&
    sonosBar.length &&
    musicZones.length &&
    rooms([...sonosBar, ...musicZones]).length > 1 &&
    accepted(
      /\b(?:get|set up|connect) both (?:of your )?phones on the system\b/,
      /\b(?:one phone|no phones|don't group|no grouping|skip (?:the )?(?:phones|music|grouping)|keep (?:the )?rooms separate)\b/,
    ) &&
    /\b(?:group(?:ing)?|join in|same music)\b/i.test(transcript)
  ) {
    add(
      'Music Playback',
      'We’ll set up the music controls on both phones. You’ll each practice playing rooms together, separating them and adjusting the volume in one room at a time.',
    );
    if (
      rooms(musicZones).length === 1 &&
      /\b(?:books?|audiobooks?)\b/i.test(transcript) &&
      accepted(
        /\b(?:show|teach) you how to send (?:the )?(?:sound|audio)\b.{0,30}\bfrom your phone\b/,
        /\b(?:skip|no|leave out|without) (?:the |your )?(?:book|audiobook|phone|app)\b/,
      )
    ) {
      add(
        'Music Playback',
        'We’ll show you how to play an audiobook from your phone in ' +
          places(rooms(musicZones)) +
          ' while the TV stays on.',
      );
    }
  }
  const outdoors = select('speaker').filter((w) => /\boutdoor\b/i.test(w.line.name));
  if (
    !pendingAudio &&
    rooms(outdoors).length === 1 &&
    match(select('amp'), /Sonos Amp/i) &&
    accepted(
      /\b(?:put|set) (?:a |the )?(?:maximum )?volume limit\b.{0,42}\b(?:porch|outside|outdoors|patio|deck|garden)\b/,
      /\b(?:no|remove|skip|forget|don't set|do not set) (?:the |a |any )?(?:volume )?limit\b/,
    )
  ) {
    const area = outdoors[0].room;
    const target = area.toLowerCase().match(/\b(?:porch|patio|deck|garden)\b/)?.[0];
    if (target && sentences.some((s) => s.includes('volume limit') && s.includes(target)))
      add(
        'Music Playback',
        'We’ll agree on a comfortable maximum volume for ' + places([area]) + ' and set that limit in the app.',
      );
  }
  if (
    has('ap') &&
    !has('router', 'switch') &&
    accepted(
      /\b(?:keep|reuse|retain|leave)\b.{0,30}\brouter\b.{0,25}\b(?:8|eight)[ -]port\b.{0,18}\bswitch\b/,
      /\b(?:remove|replace|new|retire|upgrade|swap|discard)\b.{0,28}\b(?:router|switch)\b/,
    )
  )
    add(
      'Wi-Fi Coverage',
      'We’ll keep your router and eight-port switch and check the available power for the access points.',
    );
  if (
    select('streamer').some((w) => w.owned && /Apple TV/i.test(w.line.name)) &&
    accepted(
      /\b(?:hardwire|wire) your apple tv\b.{0,28}\buse your (?:cable|cord|lead)\b/,
      /\b(?:wi[ -]?fi instead|no ethernet|wireless only|skip (?:the )?(?:wire|ethernet)|don't hardwire)\b/,
      true,
    )
  )
    add(
      'Testing and Handover',
      'We’ll use your existing Ethernet cable for the Apple TV and confirm it plays over the wired connection.',
    );
  if (
    has('bell') &&
    sum(select('bell')) === 1 &&
    /\b(?:video doorbell|doorbell call)\b.{0,85}\b(?:get|receive) the call too\?/i.test(transcript) &&
    accepted(/\bwe'll get you both set up\b/, /\b(?:just me|one phone|skip the call|no calls|no phones)\b/) &&
    accepted(/\b(?:test|try) the call\b/, /\b(?:skip|cancel|don't|do not)\b.{0,30}\bcall\b/)
  )
    add('Video Entry', 'We’ll set up the doorbell on both phones and place a test call with you.');
  if (
    has('panel') &&
    service('alarm-training') &&
    /\b(?:seasonal|staff|employee|alarm code|user code)\b/i.test(transcript) &&
    accepted(
      /\bshow you how to add (?:a user|somebody|someone|a person)\b.{0,35}\b(?:take them off|remove (?:them|a user))\b/,
      /\b(?:skip|no|don't|do not|without)\b.{0,24}\b(?:access codes?|user codes?|users?|adding|new code)\b/,
    )
  )
    add(
      'Testing and Handover',
      'We’ll show you how to give each person their own alarm access and remove it when they leave.',
    );
  if (
    service('radio-tuning') &&
    has('ap') &&
    accepted(
      /\b(?:check|test|make sure)\b.{0,30}\b(?:signal|coverage|wi-?fi)\b.{0,38}\bdoor (?:shut|closed)\b/,
      /\b(?:leave|keep) (?:that |the )?door open\b|\b(?:skip|omit|no) (?:the )?coverage test\b/,
    )
  )
    add('Wi-Fi Coverage', 'We’ll check the signal with the door closed as well as during the walk-through.');
  if (
    has('streamer') &&
    match(select('streamer'), /Apple TV/i) &&
    /\bapple remote\b/i.test(transcript) &&
    /\bpower and volume\b/i.test(transcript) &&
    accepted(
      /\bwe'll\b.{0,28}\b(?:try|test)\b.{0,28}\beverything (?:turned )?off\b/,
      /\b(?:skip|cancel|no|don’t|don't|do not)\b.{0,30}\b(?:remote|power test|startup)\b/,
    )
  )
    add(
      'Testing and Handover',
      'Starting with everything off, we’ll try the power and volume controls on the Apple remote.',
    );
  if (has('headsetKit', 'handheldKit')) {
    if (
      match(select('audioLead'), /\bXLR\b/i) &&
      accepted(
        /\bwe'll use (?:the |these )?(?:two |both )?(?:free |available )?xlr inputs?\b/,
        /\b(?:no|skip|don't use|avoid) (?:the )?xlr\b/,
      )
    )
      add(
        'Microphone Setup',
        'We’ll connect the receivers to the available mixer inputs and identify each channel so you can adjust them separately.',
      );
    if (
      sum(select('headsetKit')) === 1 &&
      has('headsetMic') &&
      /\b(?:belt transmitter|transmitter on (?:your|the) belt|body ?pack)\b/i.test(transcript) &&
      accepted(
        /\b(?:one for each|one person per|one at a time|one instructor at a time|swap (?:the |our )?headsets)\b/,
        /\b(?:simultaneous headsets|two headsets at once|no sharing|separate transmitters|skip the headsets|don't share)\b/,
      )
    )
      add(
        'Microphone Setup',
        'We’ll check that each headset works with the same belt transmitter and show you how to change headsets between sessions.',
      );
    if (
      accepted(
        /\bkeep the (?:old |existing )?(?:wired|corded) (?:one|mic|microphone)\b.{0,60}\b(?:backup|spare|in case)\b/,
        /\b(?:remove|discard|recycle) the (?:old |existing )?(?:wired|corded)\b/,
      )
    )
      add('Testing and Handover', 'We’ll keep the wired microphone available as a backup.');
  }
  if (
    has('presentation') &&
    has('headsetKit', 'handheldKit') &&
    accepted(
      /\b(?:let|have) (?:her|him|the staff|them|me) (?:try|run|practice) (?:it|the system|the setup)\b/,
      /\b(?:no practice|skip the training|no training)\b/,
    )
  )
    add(
      'Testing and Handover',
      'Before we leave, you’ll get a chance to run through a presentation and try the microphones yourself.',
    );
  if (
    has('presentation') &&
    sum(select('presentation')) === 1 &&
    has('hdmi') &&
    /\b(?:overhead |existing )?camera (?:goes|stays|is) in (?:the )?(?:first|one|1)\b/i.test(transcript) &&
    accepted(
      /\b(?:change|replace|use)\b.{0,40}\b(?:number two|second input|input (?:2|two))\b/,
      /\b(?:remove|disconnect|replace|skip|no)\b.{0,25}\bcamera\b|\b(?:skip|do not use|don't use) input (?:2|two)\b/,
    )
  ) {
    add(
      'Switching Sources',
      'We’ll keep the camera on the first input and use the second for presentations. We’ll check the picture when you switch from slides to the camera and back.',
    );
  }
  if (
    has('port') &&
    sum(select('port')) === 1 &&
    !pendingAudio &&
    /\bphono preamp\b/i.test(transcript) &&
    /\breceiver\b/i.test(transcript) &&
    select('audioLead').some(
      (lead) => !lead.owned && lead.room === select('port')[0].room && /\bRCA\b/i.test(lead.line.name),
    ) &&
    accepted(
      /\b(?:set|leave|keep)\b.{0,30}\boutput\b.{0,50}\bfixed (?:level|volume)\b/,
      /\b(?:remove|skip|do not use|don't use|replace|without) (?:the )?(?:phono preamp|receiver|port)\b|\b(?:variable output|variable volume|don't set|instead of fixed)\b/,
    )
  ) {
    add(
      'Music Playback',
      'We’ll check the new RCA lead, connect your phono preamp to the Sonos Port and feed the signal back to your receiver. We’ll check the input level before setting a fixed output so the receiver stays in charge of volume.',
    );
    if (
      select('speaker').some((s) => s.room !== select('port')[0].room) &&
      accepted(
        /\b(?:play|listen)\b.{0,72}\b(?:doors open|both rooms)\b/,
        /\b(?:one room only|no grouping|do not group|don't group)\b/,
      )
    )
      add(
        'Music Playback',
        'We’ll play a record in both rooms to check timing, then show you how to listen separately.',
      );
  }
  if (has('camera')) {
    if (!has('recorder') && service('camera-training') && /\b(?:recorder|nvr|unvr)\b/i.test(transcript)) {
      add('Camera Views', 'We’ll check capacity on your existing recorder, connect the new cameras and test playback.');
      add(
        'Testing and Handover',
        'We’ll have each staff member in the session find a recording by time and save a clip on their phone.',
      );
    }
    if (
      accepted(
        /\b(?:i|we)(?:'ll| will) (?:apply|put|set up|add) (?:a |the )?privacy mask\b.{0,100}\b(?:playback|recording|recorded video)\b/,
        /\b(?:skip|remove|omit|cancel|forget|don't (?:need|want|apply)|do not (?:need|want|apply)|no|without)\b.{0,50}\b(?:mask|masking)\b/,
      )
    )
      add(
        'Camera Views',
        'We’ll apply the agreed privacy mask and check a saved recording with you to confirm the area stays hidden.',
      );
    if (
      agreed(
        /\b(?:keep|want)\b.{0,25}\bcard reader\b.{0,28}\b(?:computer screen|monitor)\b.{0,25}\bout of (?:the )?(?:view|picture|frame)\b/,
        /\b(?:include|show|record|film|point at)\b.{0,40}\b(?:card reader|computer screen|monitor)\b/,
      )
    )
      add('Camera Views', 'We’ll keep the card reader and computer screen out of the picture.');
    else if (
      agreed(
        /\bkeep (?:your |the |our )?card reader out of (?:the )?(?:shot|view|picture|frame)\b/,
        /\b(?:include|show|record|film|point at)\b.{0,40}\bcard reader\b/,
      )
    ) {
      add('Camera Views', 'We’ll keep the card reader out of the picture.');
      if (
        agreed(
          /\bkeep (?:it|the cameras?|the view) away from (?:the |our )?desks?\b/,
          /\b(?:include|show|record|film|point at|cover)\b.{0,40}\bdesks?\b/,
        )
      )
        add(
          'Camera Views',
          'Before recording, we’ll check whether we can keep the desks out of view. If the angle won’t allow it, we’ll agree on a different position with you first.',
        );
    }
    const alerts =
      service('camera-training') &&
      ((has('recorder') && has('drive')) || (!has('recorder') && /\b(?:recorder|nvr|unvr)\b/i.test(transcript)))
        ? cameraAlertScope(transcript, rooms(select('camera')))
        : [];
    for (const detail of alerts) add('Camera Views', detail);
    if (
      !alerts.some((line) => line.includes('glare')) &&
      accepted(
        /\b(?:we'll|we will)\b.{0,70}\b(?:check|make sure|adjust|test)\b.{0,60}\bglare\b/,
        /\b(?:skip|ignore)\b.{0,20}\bglare\b/,
      )
    )
      add('Camera Views', 'We’ll check for glare from nearby lights and adjust the view where needed.');
    if (
      service('camera-training') &&
      accepted(
        /\bwe(?:'ll| will)\b.{0,55}\bon both (?:your |of your )?phones\b/,
        /\b(?:one phone|skip the phones|just my phone|no mobile access)\b/,
      )
    )
      add(
        'Camera Views',
        'We’ll practice saving a clip on both phones and review how to adjust notifications. We’ll confirm which views should send alerts on each phone.',
      );
    if (
      agreed(
        /\b(?:no (?:recording (?:audio|sound|conversations)|camera audio)|(?:do not|don't) (?:want (?:any )?conversations (?:getting )?recorded|record (?:audio|sound|conversations))|(?:disable|turn off) (?:the )?(?:camera )?microphones?|(?:leave|keep|turn) (?:the )?(?:camera )?audio off on all (?:\w+ )?(?:new )?(?:cameras|ones))\b/,
        /\b(?:(?:include|enable|turn on|we want|record with) (?:the )?(?:camera )?(?:audio|sound|microphones?)|(?:turn|leave|keep) (?:the )?(?:camera )?audio on|(?:don't|do not|never) (?:leave|keep) (?:the )?audio off)\b/,
      )
    )
      add('Camera Views', 'We’ll disable audio recording on the cameras and verify that the saved clips are silent.');
    if (has('recorder') && has('drive')) {
      // This is a target, never a promise of retention. Do not promote a
      // default calculator period or an unrelated warranty to a client goal.
      const goals = new Set(
        sentences.flatMap((s, i) => {
          const target =
            /\b(?:looking to get|aim for|target|want|need)\b/.test(s) &&
            /\b(?:motion|movement|footage|history|recording|hard drive)\b/.test(
              sentences.slice(i + 1, i + 4).join(' '),
            );
          if (
            (!target && !/\b(?:record\w*|history|storage|movement|motion|footage|hard drive|clips)\b/.test(s)) ||
            /\b(?:warranty|labor|delivery|shipping|returns?|payment|invoice|quote|valid|due|ago|example|not|skip|never|don't|used to|at our last|might|instead)\b/.test(
              s,
            )
          )
            return [];
          return [...s.matchAll(/\b(7|14|30|45|60|90|seven|fourteen|thirty|forty[- ]five|sixty|ninety) days\b/g)].map(
            (m) => m[0],
          );
        }),
      );
      if (
        goals.size === 1 &&
        !sentences.some((s) =>
          /\b(?:no motion|skip motion|continuous recording|record continuously|all day recording|24\/7 recording|do not record|don't record video)\b/.test(
            s,
          ),
        ) &&
        /\b(?:motion (?:clips|recording)|days of motion|just if there's movement|let's do motion)\b/.test(
          sentences.join(' '),
        )
      )
        add(
          'Camera Views',
          'We’ll aim for about ' +
            [...goals][0] +
            ' of motion history and show you how to check the oldest available clip. Activity affects how long recordings last.',
        );
    }
  }
  if (has('ap')) {
    const wireless = select('ap');
    const outdoor = wireless.filter((w) => /\boutdoor\b/i.test(w.line.name) || /^AN-\d+-AP-O$/i.test(w.line.sku));
    if (
      sum(outdoor) === 1 &&
      accepted(
        /\b(?:drip loop|down and back up)\b.{0,68}\b(?:weather seal|seal the connection)\b/,
        /\b(?:skip|no|without|leave out|don't|cannot|can't)\b.{0,34}\b(?:loop|slack|seal)\b/,
      )
    )
      add(
        'Wi-Fi Coverage',
        'At the outdoor access point, we’ll loop the cable below the connection so water drains away and fit the weather seal.',
      );
    if (
      service('roaming') &&
      service('radio-tuning') &&
      /\b(?:video|work|company) (?:call|laptop)|\blaptop\b.{0,50}\bcall\b/i.test(transcript) &&
      accepted(
        /\bwe(?:'ll| will) walk (?:that|the|this) (?:path|route)\b.{0,60}\b(?:see|check|test)\b/,
        /\b(?:skip|no|don't|do not|without|cannot|can't|cancel)\b.{0,44}\b(?:walk|test|laptop|video call|meeting)\b/,
      )
    )
      add(
        'Wi-Fi Coverage',
        'We’ll try a call on your laptop and check how it switches between access points. The laptop decides when to switch.',
      );
    if (
      service('radio-tuning') &&
      accepted(
        /\b(?:update|mark|correct)\b.{0,30}\blabels\b.{0,45}\b(?:drawing|sheet|binder)\b/,
        /\b(?:skip|no|leave|without|don't|do not)\b.{0,20}\b(?:labels|drawing|sheet|binder)\b/,
      )
    )
      add('Wiring and Connections', 'We’ll check the cable labels against your wiring record and update it.');
    if (
      agreed(
        /\b(?:i'll|we'll|i will|we will)\b.{0,56}\b(?:show|teach) you (?:which|what)\b.{0,26}\b(?:status |indicator )?light\b.{0,60}\b(?:offline|connection|online)\b/,
        /\b(?:skip|no|without|don't|do not|cancel|decline|forget)\b.{0,24}\b(?:lesson|training|indicator|status|light|show|that)\b/,
      )
    )
      add('Testing and Handover', 'We’ll show you where to check the connection status if a device goes offline.');
    if (
      service('cutover') &&
      accepted(
        /\b(?:turn|switch) (?:those |the |both )?(?:status |indicator )?lights? off\b|\bdisable (?:the )?(?:access point |wi-fi )?(?:status leds?|indicator lights?)\b/,
        /\b(?:leave|keep|turn) (?:those |the |both )?(?:status |indicator )?lights? on\b/,
      )
    )
      add('Wi-Fi Coverage', 'We’ll check the access point indicators and switch them off where the hardware allows.');
    if (
      service('radio-tuning') &&
      accepted(
        /\bkeep the same (?:network |wi-fi )?name\b/,
        /\b(?:new name|change (?:the )?(?:network |wi-fi )?name)\b/,
        true,
      )
    )
      add('Wi-Fi Coverage', 'We’ll keep the network name and check that your devices reconnect.');
    if (
      has('router') &&
      !service('segmentation') &&
      accepted(/\bseparate guest (?:network|one|wi[ -]?fi)\b/, /\b(?:skip|no|drop|remove)\b.{0,24}\bguest\b/, true)
    )
      add('Wi-Fi Coverage', 'We’ll set up a separate guest network and show you how to connect a visitor’s device.');
    if (
      agreed(
        /\b(?:change|switch|cut ?over|move|migrate|do)\b.{0,40}\bwi[ -]?fi\b.{0,26}\bafter lunch\b/,
        /\b(?:before lunch|in the morning instead|no changeover|do not change|don't change)\b/,
      )
    )
      add('Wi-Fi Coverage', 'We’ll schedule the Wi-Fi changeover for after lunch.');
    if (
      agreed(
        /\b(?:try|test|make|place)\b.{0,20}\b(?:video |wi[ -]?fi )?call\b.{0,42}\bdoor (?:shut|closed)\b/,
        /\b(?:no|skip|cancel|drop)\b.{0,20}\b(?:test |video )?call\b/,
      )
    )
      add('Wi-Fi Coverage', 'With the door closed, we’ll have you try a call from your usual work spot.');
  }
  if (
    has('router') &&
    sentences.some(
      (s) =>
        /\bwe(?:'d|'ll| will) (?:leave|keep|reuse) (?:the |your )?(?:existing )?fiber (?:box|terminal)\b/.test(s) &&
        !/\b(?:maybe|if|might|could|example|never|used to|other project|not sure)\b/.test(s),
    ) &&
    !sentences.some((s) => /\b(?:new|replace|remove|change|don't keep)\b.{0,20}fiber (?:box|terminal)\b/.test(s))
  )
    add('Wiring and Connections', 'We’ll retain your fiber terminal and check the connection to the new router.');
  if (
    has('panel') &&
    has('contact') &&
    accepted(
      /\b(?:turn|switch) (?:the |your )?(?:door )?chime on\b|\b(?:enable|test) (?:the )?door chime\b/,
      /\b(?:no|skip|disable)\b.{0,20}\bchime\b|\bchime off\b/,
    )
  )
    add('Alarm Sensors', 'We’ll demonstrate the door chime while the system is disarmed.');
  if (has('shade') && service('shade-scenes')) {
    if (
      agreed(
        /\b(?:forget|skip|no|without) (?:the |a )?(?:timer|automatic schedule)\b/,
        /\b(?:add|enable|set up|include) (?:the |a )?(?:timer|schedule)\b/,
      )
    )
      add('Shade Controls', 'You’ll control the shades on demand. We’ll leave automatic schedules off.');
    if (
      accepted(
        /\b(?:use|using) (?:the |your )?rechargeable motors?\b/,
        /\b(?:hardwired|line voltage|no rechargeable)\b/,
      ) &&
      /\b(?:charging leads?|chargers?)\b.{0,60}\bremote\b/i.test(transcript)
    )
      add(
        'Shade Controls',
        'We’ll verify the rechargeable motors, charging leads and local remote with the shade supplier before ordering.',
      );
    if (
      accepted(/\bon both (?:your |of your )?phones\b/, /\b(?:one phone|just my phone|no app|skip (?:the )?phone)\b/) &&
      /\b(?:phone.{0,48}remote|remote.{0,48}phone)\b/i.test(transcript)
    )
      add('Shade Controls', 'We’ll try the controls on both phones and check the handheld remote with you.');
  }
  if (
    service('playback') &&
    has('remote') &&
    accepted(
      /\b(?:disc|blu[ -]?ray)\b.{0,70}\b(?:play it|test it|reproduce|try it)\b/,
      /\b(?:remove|skip|cancel)\b.{0,20}(?:disc|blu[ -]?ray)\b/,
    )
  )
    add(
      'Testing and Handover',
      'We’ll use a disc that has given you trouble to check playback and sound through your existing speakers.',
    );
  if (
    service('audio-routing') &&
    accepted(
      /\bset (?:a |the )?(?:volume )?limit\b.{0,30}\b(?:app|volume)\b/,
      /\b(?:skip|no|forget|remove) (?:the |a )?(?:volume )?limit\b/,
      true,
    )
  )
    add('Music Playback', 'We’ll set a volume limit with you in the app.');
  if (
    service('burial') &&
    accepted(
      /\b(?:put|putting|replace|restore)\b.{0,42}\bmulch\b/,
      /\b(?:skip|no new|by others|landscaper handles)\b.{0,25}\bmulch\b/,
    )
  )
    add('Wiring and Connections', 'We’ll put the soil and mulch back over the finished cable route.');
  if (
    has('tv') &&
    match(select('amp'), /Sonos Amp/i) &&
    accepted(
      /\bvolume\b.{0,30}\b(?:television|tv) remote\b.{0,50}\bsonos\b/,
      /\b(?:skip|no|instead of) (?:the )?(?:tv|television) remote\b/,
    )
  )
    add(
      'Testing and Handover',
      'We’ll test the TV remote with the Sonos amplifier and show you how to adjust the TV sound.',
    );
  if (
    has('tv') &&
    service('relocation') &&
    accepted(/\b(?:we'll|we will)\b.{0,36}\bwi[ -]?fi\b.{0,38}\byoutube\b/, /\b(?:skip|no|without) (?:the )?youtube\b/)
  )
    add('Moving Your TV', 'We’ll connect the relocated TV to Wi-Fi and test YouTube using its own speakers.');
  if (
    has('panel', 'mount') &&
    sentences.some((s) =>
      /\b(?:open (?:up|anything|the wall)|holes? in the walls?|wall openings?)\b.{0,68}\b(?:we'll|we will) (?:show you where|check with you|ask you) first\b/.test(
        s,
      ),
    )
  )
    add('Before Installation', 'We’ll show you where we need access and get your approval before opening a wall.');
  if (
    has('panel', 'mount') &&
    sentences.some((s) =>
      /\b(?:paint|paint it)\b.{0,44}\byou(?:'d| are|'re| will|'ll) (?:take care of|doing|handle) that part\b/.test(s),
    ) &&
    !/\b(?:protech|we)(?:'ll| will| can)? (?:repair|patch|repaint|paint)\b/i.test(transcript.replace(/’/g, "'"))
  )
    add('Before Installation', 'You’ll handle any wall repairs and painting after installation.');
  if (
    has('speaker') &&
    accepted(
      /\b(?:get|send|give|deliver)\b.{0,32}\b(?:speaker covers|speaker grilles)\b.{0,18}\bpainter\b/,
      /\b(?:skip|cancel|no|without)\b.{0,24}\b(?:paint|painter)\b/,
    )
  )
    add(
      'Before Installation',
      'We’ll coordinate delivery of the speaker grilles to your painter before final fitting.',
    );
  if (
    has('bar') &&
    match(select('amp'), /Sonos Amp/i) &&
    !pendingAudio &&
    accepted(
      /\b(?:can group|group together|group the music)\b.{0,65}\b(?:music|kitchen|speakers|rooms)\b/,
      /\b(?:no grouping|do not group|don't group|skip grouping|keep (?:the )?rooms separate)\b/,
    ) &&
    /\b(?:control|adjust)\b.{0,36}\bvolumes? together\b/i.test(transcript)
  )
    add(
      'Music Playback',
      'We’ll show you how to group the soundbar, amplified speakers and ' +
        (setup.retained ? 'your existing ' + setup.retained + ' speaker' : 'compatible existing rooms') +
        ' for music, then adjust each room’s volume separately.',
    );
  if (
    has('router') &&
    service('segmentation') &&
    agreed(
      /\b(?:separate guest|their own guest|guest (?:network|wi-?fi) .{0,35}internet only)\b/,
      /\b(?:no|skip|remove) (?:the )?guest\b/,
    )
  )
    add('Wi-Fi Coverage', 'We’ll check that guests can use the internet without reaching staff or payment devices.');
  if (
    has('router', 'switch') &&
    service('pos') &&
    sentences.some((s) => /\b(?:wait|hold off)\b.{0,45}\b(?:till|until|after)\b.{0,45}\bshipments?\b/.test(s)) &&
    !sentences.some((s) =>
      /\b(?:before shipping|no need to wait|don't wait|do not wait|never mind|not necessary to wait)\b/.test(s),
    ) &&
    sentences.some((s) => /\b(?:check|test|verify)\b.{0,40}\bregisters?\b.{0,20}\bbefore (?:we )?(?:re)?open\b/.test(s))
  )
    add(
      'Network Changeover',
      'We’ll coordinate the changeover with your team so shipping can finish first and the registers can be checked before you reopen.',
    );
  if (
    has('motion') &&
    sum(select('motion')) === 1 &&
    /\b(?:stay (?:mode|you can)|arm (?:in )?stay)\b/.test(transcript.toLowerCase()) &&
    agreed(
      /\b(?:when we're away|away only|arm away.{0,45}motion)\b/,
      /\b(?:even in stay|motion in stay|skip the motion)\b/,
    )
  )
    add(
      'Alarm Sensors',
      'We’ll check that the motion sensor is active in Away mode and that you can move freely inside in Stay mode.',
    );
  if (
    has('contact') &&
    !has('panel') &&
    /\b(?:existing (?:alarm|panel)|leave your alarm in place)\b/i.test(transcript) &&
    agreed(/\b(?:chime when|test (?:the )?chime|want (?:the )?chime)\b/, /\b(?:no|skip|disable) (?:the )?chime\b/)
  )
    add(
      'Alarm Sensors',
      'We’ll identify each door separately on your existing panel, then check the chime while disarmed and test the zones while armed.',
    );
  if (
    has('simulatorPC') &&
    /\b(?:license|software)\b/i.test(transcript) &&
    agreed(
      /\b(?:hit (?:a|some)|try a shot|test (?:a |the )?(?:ball|shot))\b/,
      /\b(?:no|skip|without) (?:the )?(?:shot|test)\b/,
    )
  )
    add(
      'Testing and Handover',
      'After you sign in to the simulator software, we’ll check the picture and have you try a shot to verify tracking.',
    );
  if (pendingAudio || !has('speaker')) return;
  const owned = select('speaker').filter((s) => s.owned && s.units === 1);
  const pairs = owned.filter((s) =>
    select('speaker').some(
      (p) =>
        !p.owned && p.units === 1 && p.room === s.room && s.line.productId && p.line.productId === s.line.productId,
    ),
  );
  if (
    pairs.length === 1 &&
    agreed(
      /\b(?:stereo pair|left and right channels?|set (?:those|them|these) up as left and right)\b/,
      /\b(?:no|skip|don't|do not|undo the)\s+(?:the |make a |create a )?(?:stereo )?pair\b|\b(?:don't|do not) set (?:those|them|these) up as left and right\b|\bkeep (?:those|them|these) separate\b/,
    )
  )
    add(
      'Speakers and Sound',
      'We’ll pair the two speakers in ' + places([pairs[0].room]) + ' and check the left and right channels.',
    );
  if (
    !service('audio-routing') &&
    !service('audio-walk') &&
    !service('audio-training') &&
    rooms(select('speaker')).length > 1 &&
    (match(select('amp'), /\b(?:multi[- ]?zone|amp multi)\b/i) || pairs.length === 1) &&
    agreed(
      /\b(?:different music|different things|own volume|independent volume|separate music|group them)\b/,
      /\b(?:no grouping|single zone|same music only|do not group)\b/,
    )
  )
    add(
      'Music Playback',
      'We’ll show you how to change the volume in one room, bring rooms together for music and separate them again.',
    );
}

/** Rebuild the customer copy from the final priced plan, after engineering,
 * labor credits and wiring holds. Only for structured consultation estimates. */
export function installationScope(
  plan: DraftPlan,
  transcript: string,
  tasks: readonly Task[] = [],
  evidence: readonly Evidence[] = [],
  suggestion = '',
): 'verified-amp-reuse' | undefined {
  const verified = new Map(
    evidence.filter((e) => e.quote && transcript.includes(e.quote)).map((e) => [e.lineKey, e.quote]),
  );
  const work = installationWork(plan, transcript);
  const active = plan.lines.filter(
    (l) =>
      l.quantity > 0 &&
      Number.isFinite(l.quantity) &&
      !/^(?:optional|alternative|excluded|deferred|pending|future)\b/i.test(l.note.trim()),
  );
  const selected = active
    .map<Work>((line) => {
      const kind = role(line);
      const pair = kind === 'speaker' && (/\bpair\b/i.test(line.name) || /^(?:OS60|OS80|CIW65)$/i.test(line.sku));
      return {
        role: kind,
        room: location(line.room),
        owned: line.clientSupplied === true,
        units: (pair ? 2 : 1) * line.quantity,
        line,
        evidence: verified.get(line.key) ?? '',
      };
    })
    .filter(
      (w) =>
        w.role !== 'supplies' &&
        (!work.excluded.has(w.line) ||
          (work.wiringOnly && ['wallRack', 'patch', 'wire', 'termination'].includes(w.role))),
    );
  // The normal room descriptions include commissioning. Keep installation-only
  // lines separate so that they cannot generate a promise to program equipment.
  const installed = selected.filter(w => work.installOnly.has(w.line));
  const jobs = selected.filter(w => !work.installOnly.has(w.line));
  const supplied = unique(
    active.filter((l) => work.supplyLines.has(l) && role(l) !== 'supplies').map((l) => location(l.room)),
  );
  const visit = plan.labor[0];
  if (visit && verifiedOwnedPlayerVisit(plan,visit.hours)) {
    const room = location(visit.room);
    const signIn = /\bsign[- ]in (?:with you|together)\b/i.test(transcript) &&
      !/\b(?:skip|avoid|without|don't|do not|no)\b.{0,34}\bsign[- ]in\b/i.test(transcript);
    const holder = /\b(?:i|we) (?:already )?have (?:that |a |the )?(?:little )?holder behind (?:the )?(?:screen|display|TV)\b/i.test(transcript) &&
      /\b(?:existing|current) holder stays\b/i.test(transcript) && !/\b(?:new|replace|remove|change|order|buy|move)\b[^.!?]{0,26}\bholder\b/i.test(transcript);
    plan.title = 'Apple TV Setup';
    plan.summary = 'We’ll connect your Apple TV 4K to the existing display and check playback with you.';
    plan.scope = room+'\n\nWe’ll connect your Apple TV 4K using your HDMI and network cables. '+
      (holder?'We’ll use your existing holder behind the display. ':'')+'We’ll check the wired connection, '+(signIn ? 'sign in together, ' : '')+
      'and test playback on the existing display. No new equipment is included.';
    return;
  }
  const equipmentVisit = installed.length ? undefined : visitHandoff(plan, jobs, tasks, transcript, suggestion);
  const handoff = installed.length ? undefined : equipmentVisit ?? suppliedCableHandoff(plan, transcript, tasks);
  if (handoff) {
    // Route the evidence decision back to the gap review. Only the three
    // public copy fields belong on the saved plan.
    const { title, summary, scope } = handoff;
    Object.assign(plan, { title, summary, scope });
    return equipmentVisit?.verifiedAmpReuse ? 'verified-amp-reuse' : undefined;
  }
  const delegatedOnly = finishingByOthers(plan.prewire ?? [], tasks) > 0;
  if (!selected.length && !tasks.some((t) => t.newRuns) && !supplied.length && !delegatedOnly) {
    // Never carry a model-written promise of installation into an empty
    // renovation estimate. Keep the route evidence for the reviewer.
    if (!plan.lines.length && !tasks.some(t => (t.hours ?? 0) > 0) && !plan.labor.some(l => l.hours > 0) &&
        plan.prewire?.some(r => r.status === 'new' || r.status === 'unknown')) {
      plan.summary = 'Wiring layout pending review.';
      plan.scope = 'Wiring materials and installation are unpriced until the routes and cable quantities are confirmed.';
      plan.finished = false;
    }
    return;
  }
  // A tilt mount can already carry the full installation allowance. The
  // customer still needs the agreed work in scope when the top-up is zero.
  const coveredDisplay = sum(choose(jobs, 'mount')) === 1 && tasks.some(t =>
    t.hours === 0 && (t.credit ?? 0) >= 1.5 && /^Mount and check the existing \d{2,3}-inch TV$/.test(t.task ?? '') &&
    !/held for/i.test(t.basis ?? ''));
  const service: Service = (key) => (key === 'owned-screen' && coveredDisplay) ||
    tasks.some((t) => t.hours === 0 && t.basis === includedSetupBasis && t.task && t.task === setupTasks[key]) ||
    plan.labor.some((t) => t.key === 'task-' + key && t.hours > 0);
  const sections = new Map<string, Set<string>>();
  const add: Section = (title, paragraph) => {
    const name = /^[A-Z]/.test(title) && title.split(' ').length <= 10 ? title : 'Project Area';
    const block = sections.get(name) ?? new Set<string>();
    block.add(name === title ? paragraph : title + ' — ' + paragraph);
    sections.set(name, block);
  };
  for (const room of rooms(installed)) {
    const labels: Partial<Record<Role, string>> = {
      tv: 'TV', ap: 'access point', control: 'controller', switch: 'network switch', camera: 'camera',
      router: 'router', speaker: 'speaker', bar: 'soundbar', projector: 'projector', receiver: 'receiver',
    };
    const parts = installed.filter(w => w.room === room);
    const names = Array.from(new Set(parts.map(w => w.role)), role =>
      equipment(choose(parts, role), labels[role] ?? 'device'));
    add(room, 'We’ll install ' + list(names) + ' without programming.');
  }
  if (supplied.length) {
    const mixed = supplied.some((room) => selected.some((w) => w.room === room));
    add(
      'Equipment Supply',
      (mixed ? 'The supply-only items for ' : 'The equipment listed for ') +
        places(supplied) +
        ' ' +
        (mixed ? 'come' : 'is supplied') +
        ' without installation or programming.',
    );
  }
  if (service('transfer'))
    add(
      'Existing System',
      'We’ll confirm authorized access to your control system. If the transfer fails, we’ll stop and review the options with you before making changes.',
    );
  if (service('backup')) add('Existing System', 'We’ll back up the working project before editing it.');
  if (service('rack-map'))
    add('Existing System', 'We’ll trace the connections in use and leave you a map of the rack.');
  if (choose(jobs, 'headsetKit', 'handheldKit').length) {
    const check =
      'Design review · Confirm the wireless microphone bands for this site, available inputs and time for setup, coverage testing and staff practice.';
    if (!plan.openQuestions.includes(check)) plan.openQuestions.push(check);
    plan.finished = false;
  }
  const paid = tasks.filter((t) => !/held for/i.test(t.basis ?? ''));
  if (service('relocation'))
    add('Moving Your TV', 'We’ll disconnect and protect your existing TV before carrying it between floors.');
  const move = plan.labor.find((t) => t.key === 'task-display-reconnect' && t.hours > 0);
  if (move && !work.supply && !work.wiringOnly) {
    const size = /\b(\d{2})-inch TV\b/i.exec(move.description)?.[1];
    const screen = size && +size >= 50 && +size <= 65 ? size + '-inch TV' : 'TV';
    const room = location(move.room);
    add(room, 'We’ll move your existing ' + screen + ' onto the furniture, keeping it on its feet, and reconnect it.');
    if (/\bFire TV Stick\b/i.test(move.description)) {
      add(
        room,
        'We’ll connect your Fire TV Stick and check the apps, sound and remote volume. We’ll check whether the TV can start on the last input.',
      );
    }
  }
  // Checking moving obstructions is part of positioning a wall display.
  // No measurement, modification or removal is promised from a discussion.
  const screens = choose(jobs, 'tv');
  if (
    sum(screens) === 1 &&
    rooms(jobs).length === 1 &&
    sum(choose(jobs, 'mount')) === 1 &&
    choose(jobs, 'mount').some((m) => m.room === screens[0].room)
  ) {
    const atScreen = /\b(?:screen|tv|television|display|mount|center|centering|clearance|fit|between)\b/i;
    const nearby = (pattern: RegExp, text: string) =>
      text
        .split(/[.!?\n]/)
        .some(
          (s) =>
            atScreen.test(s) &&
            pattern.test(s) &&
            !/\b(?:internal|private|maybe|if|example|skip|cancel|removed?|ignore|later|elsewhere)\b/i.test(s),
        );
    const obstacles = [
      ['door', /\b(?:door|slider|doorway)\b/i],
      ['drawers', /\bdrawers?\b/i],
      ['trays', /\btrays?\b/i],
    ] as const;
    const limits = obstacles.filter(
      ([, pattern]) =>
        nearby(pattern, transcript) &&
        nearby(pattern, suggestion) &&
        !transcript
          .split(/[.!?\n]/)
          .some(
            (s) =>
              pattern.test(s) &&
              /\b(?:skip|ignore|remove|removed|no longer|elsewhere|forget|gone|taking out|demolish)\b/i.test(s),
          ),
    );
    if (limits.length)
      add(
        screens[0].room,
        'Before drilling, we’ll check clearance with the ' + list(limits.map(([noun]) => noun)) + ' fully open.',
      );
  }
  const pendingAudio = outstandingAmplification(plan);
  const setup = {
    ...commissioning(jobs, plan.prewire, transcript, suggestion, pendingAudio),
    replacement: takeoverHdmi(jobs, service, transcript),
  };
  const budget = work.supply ? 0 : wiring({ ...plan, lines: work.lines }, transcript, paid, jobs, add, setup);
  if (service('concealed-records'))
    add(
      'Wiring and Connections',
      'We’ll photograph the concealed speaker wiring and record measurements before the walls close.',
    );
  if (service('burial'))
    add(
      'Wiring and Connections',
      'The preliminary allowance covers the outdoor cable pull, burial and surface cleanup together. We’ll confirm the route, utility markings and ground conditions with you before digging.',
    );
  siteResponsibilities(jobs, add, service, transcript);
  for (const room of rooms(jobs))
    roomWork(
      room,
      jobs.filter((w) => w.room === room),
      jobs,
      add,
      service,
      pendingAudio,
      setup,
    );
  takeoverDetails(jobs, add, service, transcript);
  if (service('source-switching'))
    add(
      'Computer Playback',
      /\b(?:monitor|desk display)\b.{0,70}\bprojector\b/i.test(transcript) &&
        !/\b(?:remove|disconnect|skip|unplug|replace|no|without)\b.{0,24}\b(?:projector|monitor)\b/i.test(transcript)
        ? 'We’ll test the picture and sound from your computer on the TV, then switch back and check the original projector, monitor and speakers.'
        : 'We’ll test the picture and sound from your computer on the TV, then switch back and check your original display and speakers.',
    );
  if (
    budget &&
    service('room-tuning') &&
    choose(jobs, 'rack').length &&
    choose(jobs, 'router', 'switch').length &&
    acceptedHandoff(transcript)(
      /\b(?:we can|we'll|let's|we will) (?:save|leave|schedule) the (?:theater|theatre|cinema|movie room) for last\b/,
      /\b(?:theater|theatre|cinema|movie room) first\b|\b(?:everything together|one visit|single visit|no staging)\b/,
    ) &&
    /\b(?:network|wi[ -]?fi)\b.{0,45}\b(?:working|operational|running)\b/i.test(transcript)
  ) {
    const early = rooms(choose(jobs, 'speaker')).filter((room) => {
      const match =
        /\b(?:network|wi[ -]?fi) and (?:the |my |our )?([a-z ]{2,32}?) (?:working|operational|running)\b/i.exec(
          transcript,
        );
      return match && match[1].toLowerCase() === room.toLowerCase();
    });
    const stage = early.length === 1 ? 'rack, network and ' + early[0] + ' audio' : 'rack and network';
    add(
      'Installation Schedule',
      'We’ll confirm wiring and support locations before the walls close. We’ll plan the ' +
        stage +
        ' first, then finish the theater once the seats are in place.',
    );
    const timing =
      'Design review · Confirm power, backing, rough-in supports and return visits against the crew time for early network startup and final theater tuning.';
    if (!plan.openQuestions.includes(timing)) plan.openQuestions.push(timing);
    plan.finished = false;
  }
  const { headline, goals, handsOn } = systems(jobs, add, service, pendingAudio);
  // A fully credited task is still part of the agreed work. Held
  // allowances and unrelated manual labor never authorize client copy.
  const credited = (name: string) => paid.some((t) => t.task === name && (t.credit ?? 0) > 0);
  const video = videoSources(work.lines, transcript, suggestion);
  const supervised = service('video-training') || credited(videoLessonTask);
  if (video?.switching && (service('video-inputs') || credited(videoInputTask(video)))) {
    const room = location(video.room);
    const sources = [...(video.disc ? ['disc player'] : []), ...(video.camera ? ['document camera'] : [])];
    const goal = goals.indexOf('set up everyday viewing in ' + places([room]));
    if (goal >= 0)
      goals[goal] =
        'set up the TV in ' +
        places([room]) +
        ' for easy switching between ' +
        list(['streaming', ...sources.map((source) => 'your ' + source)]);
    add(
      room,
      'We’ll reconnect your ' +
        list(sources) +
        ' and check the picture and sound as we switch inputs.' +
        (video.wired ? ' We’ll test streaming over your existing Ethernet connection.' : ''),
    );
    if (supervised && video.practice) {
      const actions = ['change inputs', 'adjust the volume'];
      if (video.mirroring) actions.push('start and stop sharing photos from your phone');
      if (video.captions) actions.push('turn on captions where available');
      const large = /\b(?:large[ -]print|large type|big writing)\b/i;
      const print =
        video.card &&
        large.test(suggestion) &&
        /(?:^|\n)(?:\[[\d:.]+\] )?(?:[^:\n]{1,32}: )?(?:in |please use |use )?(?:large[ -]print|large type|big writing)(?: please)?[.!]?(?:\n|$)/i.test(
          transcript,
        ) &&
        !/\b(?:skip|cancel|no|without|don't|do not|instead|smaller|regular|normal|standard|fine)\b.{0,38}\b(?:print|type|writing)\b/i.test(
          transcript,
        );
      add(
        'Testing and Handover',
        'You’ll try the controls yourself while we show you how to ' +
          list(actions) +
          '.' +
          (video.card ? ' We’ll leave a ' + (print ? 'large-print ' : '') + 'guide to switching inputs.' : ''),
      );
      const routine = handsOn.indexOf('switch inputs and adjust the volume');
      if (routine >= 0) handsOn.splice(routine, 1);
    }
  }
  retainedAudioDetails(jobs, add, service, setup.retainedSources, transcript, suggestion, pendingAudio);
  if (!pendingAudio && setup.retainedSources?.turntable && setup.retainedSources?.cd && service('retained-sources')) {
    const music = goals.indexOf('balance the sound across your listening areas');
    if (music >= 0)
      goals[music] = 'connect your turntable and CD player so you can choose what plays in each listening area';
  } else if (setup.turntable && service('audio-training')) {
    const music = goals.indexOf('balance the sound across your listening areas');
    if (music >= 0)
      goals[music] = 'connect your turntable and set up music you can play together or separately in each room';
  } else if (!pendingAudio && service('audio-training') && guidedPhonePlayback(transcript)) {
    const music = goals.indexOf('balance the sound across your listening areas');
    if (music >= 0)
      goals[music] =
        'set up music you can play together or separately, with room-by-room volume control from either phone';
  }
  if (move && !work.supply && !work.wiringOnly)
    goals.push('get your existing TV working in ' + places([location(move.room)]));
  handoverDetails(jobs, add, service, transcript, pendingAudio, setup);
  const confirmedVisit=plan.labor.find(l=>l.key==='task-crew-total');
  const visitTime=confirmedVisit && paid.find(t=>t.task===confirmedVisit.description);
  fieldCommitments(jobs,service,add,transcript,(visitTime?.hours??0)+(visitTime?.credit??0));
  feedHandoff(jobs,plan.prewire??[],transcript,add);
  networkHandoff(plan, jobs, transcript, add);
  siteHandoff(plan, jobs, transcript, tasks, add);
  accessPhoneHandoff(plan, jobs, transcript, add);
  zoneScope(plan,transcript,add);
  if (installed.length && !jobs.length) goals.push('install the listed equipment without programming');
  const wiringOnly =
    (budget || delegatedOnly) && selected.every((w) => ['wire', 'wallRack', 'patch', 'termination', 'accessory'].includes(w.role));
  if (wiringOnly) {
    headline.push('Structured Wiring');
    goals.push(delegatedOnly && !budget ? 'finish and test the wiring your contractor pulls' : 'prepare the wiring now so you can add equipment later');
    const details = plan.prewire?.some((r) => r.status === 'new' && r.locations && r.cablesPerLocation)
      ? wiringHandover(transcript)
      : [];
    for (const text of details) add('Wiring Handover', text);
    add(
      'Wiring Handover',
      (details.some((s) => s.includes('test result'))
        ? ''
        : 'We’ll walk through the labels and test results with you. ') +
        'This phase covers wiring and connections only. Equipment setup is separate.',
    );
  } else if (handsOn.length) {
    const alarm = handsOn.indexOf('arm and disarm the alarm');
    if (alarm >= 0 && service('alarm-training')) handsOn.splice(alarm, 1);
    const music = handsOn.indexOf('play music');
    if (music >= 0 && service('audio-training') && !pendingAudio) handsOn.splice(music, 1);
    if (handsOn.length)
      add(
        'Testing and Handover',
        'We’ll test the system with you and show you how to ' +
          list(
            handsOn.length > 1
              ? handsOn.flatMap((t) =>
                  t === 'switch inputs and adjust the volume' ? ['switch inputs', 'adjust the volume'] : t,
                )
              : handsOn,
          ) +
          '.',
      );
    if (service('alarm-training'))
      add(
        'Testing and Handover',
        acceptedHandoff(transcript)(
          /\b(?:have|let) both of you (?:do it|practice|try it)\b/,
          /\b(?:only one|just (?:me|one)|no practice|skip the training)\b/,
        )
          ? 'You’ll each practice arming and disarming the alarm with us.'
          : 'You’ll practice arming and disarming the alarm with us.',
      );
    if (service('control-training'))
      add(
        'Testing and Handover',
        acceptedHandoff(transcript)(
          /\b(?:have you both here|both of you here|both owners present)\b/,
          /\b(?:just me|only one|can't be there|cannot be there|won't be there)\b/,
        )
          ? 'We’ll plan the walkthrough for a time when you can both try the controls.'
          : 'We’ll walk through the controls together so you can try each step yourself.',
      );
  } else if (
    !(supervised && sections.has('Testing and Handover')) &&
    jobs.some((w) =>
      ['screen', 'mount', 'touch', 'rack', 'recorder', 'streamer', 'projectorMount', 'lighting', 'lock'].includes(
        w.role,
      ),
    )
  ) {
    add('Testing and Handover', 'We’ll check the installation with you and walk through the finished work.');
  }
  if (service('extended-practice') && !wiringOnly &&
    !plan.labor.some(l => l.key.endsWith('-training') && l.hours)) {
    const music = /\b(?:group(?:ing)?|link)\b[^.\n]{1,95}\b(?:separate volumes?|split|ungroup)\b/i.test(transcript) &&
      jobs.some(w => ['speaker', 'amp', 'bar'].includes(w.role));
    if (!jobs.some(j => j.role === 'camera') || ![...(sections.get('Testing and Handover') ?? [])].some(s=>s.includes('saving a clip')))
      add('Testing and Handover', music
      ? 'You’ll practice grouping rooms, adjusting each room’s volume and separating them again.'
      : 'We’ll set aside time after setup for you to practice using the system with us.');
  }
  if (!sections.size) return;
  const provisional =
    budget &&
    /^Provisional cabling scope — (\d+) cable runs? (?:is|are) provisional\. Verify routes, access and any existing wiring before approval\.$/m.exec(
      plan.scope,
    );
  // Preserve room order while keeping prerequisites ahead of the work and
  // the walkthrough last, even when special instructions were added later.
  const order = (heading: string) => {
    if (heading === 'Installation Schedule') return -2;
    if (heading === 'Before Installation') return -1;
    return heading === 'Testing and Handover' || heading === 'Wiring Handover' ? 1 : 0;
  };
  const blocks = [...sections]
    .sort(([a], [b]) => order(a) - order(b))
    .map(([heading, body]) => {
      const paragraphs: string[] = [];
      for (const text of body) {
        const i = paragraphs.length - 1;
        if (i < 0 || paragraphs[i].length + text.length > 340) paragraphs.push(text);
        else paragraphs[i] += ' ' + text;
      }
      return [heading, ...paragraphs].join('\n\n');
    });
  if (provisional && Number(provisional[1]) <= budget) blocks.unshift(provisional[0]);
  const scope = blocks.join('\n\n');
  if (scope.length > 9800) {
    const message = 'Review and shorten the room-by-room scope before presenting this large installation.';
    if (!plan.openQuestions.includes(message)) plan.openQuestions.push(message);
    plan.finished = false;
    return;
  }
  const equipmentOnly = !selected.length && supplied.length;
  plan.title = headline.length ? list(headline) : equipmentOnly ? 'Equipment Supply' : 'Equipment Installation';
  if (plan.title.length > 150) plan.title = 'Equipment Installation and Setup';
  plan.summary = goals.length
    ? 'ProTech Audio & Video will ' + list(goals) + '.'
    : equipmentOnly
      ? 'ProTech Audio & Video will supply the selected equipment.'
      : 'ProTech Audio & Video will prepare the connections in ' + places(rooms(jobs)) + '.';
  if (plan.summary.length > 950)
    plan.summary = 'ProTech Audio & Video will complete the work described below by location.';
  plan.scope = scope;
  // The labor record retains the full calculation and internal review
  // instructions. Express data runs as a subset of the overall allowance
  // in customer copy. Never rewrite manually authored assumptions.
  if (provisional && Number(provisional[1]) === budget) {
    plan.assumptions = plan.assumptions.flatMap((note) => {
      const data =
        /^Preliminary data wiring covers (\d+) runs\. Confirm pathways, measured cable lengths and trade responsibilities before installation\.$/.exec(
          note,
        );
      if (data && Number(data[1]) > 0 && Number(data[1]) <= budget) {
        if (Number(data[1]) === budget) return [];
        return ['The cable total includes ' + counted(Number(data[1]), 'data run') + '.'];
      }
      const shade = /( The wiring estimate includes (\d+) dedicated shade runs\..+)$/.exec(note);
      const shades = Number(shade?.[2] ?? 0);
      const inferred = note === wiringAssumption(budget, true, shades);
      if (inferred || note === wiringAssumption(budget, false, shades)) {
        const terms = inferred
          ? 'Where wiring is missing, we’ve allowed for one new cable per network device unless specified otherwise. We’ll check the routes, lengths and who supplies each cable. Reusable wiring may reduce the cost.'
          : 'We’ve allowed for shared paths where several cables run together. We’ll confirm lengths, routes and who supplies each cable before installation.';
        return [terms + (shade?.[1] ?? '')];
      }
      return [note];
    });
  }
}
