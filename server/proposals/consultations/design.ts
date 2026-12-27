import { acceptedOffer } from './design-agreement';
import { roomPowerOrder, roomPowerSkus, separatePower } from './design-room-power';
import { confirmsNetworkModel, namedRadioOrder, namedRackPower, priorRadioInventory, rackDistributor, rackBackup, rackBackupOrder, rackPurchase, recordedExchange } from './design-named-network';
import { acceptedSpeakerCount, matchesSpeakerOrder } from './speaker-order';
import { adjacentReply, dialogue, differentJob, immediateVeto, orderVeto, replyText, selfApproval, spokenTurn, turnId, turnPrefix, withdrawnReply } from './order-veto';
import { packagedQuantity } from './order-units';
import { dataSwitchOrder, agreedSwitch, edgeFeedFits, priorSwitchInventory, settledRackOrder, rackSwitchOrders, switchInstruction, switchSubject, switchReversal } from './design-switch-sites';
import {readyExistingFeed} from './installation-ready-feed';
import { approvedAccessExtension, separateAccessInquiry } from './installation-access-evidence';
import { ampSkus, audioSpeaker, matchAudio } from './audio-matching';
import type { Catalog as OriginCatalog } from '../../origin/engine';
import { z } from 'zod';
import type { DraftPlan, DraftLine } from '@shared/schema/consultations';
import { excerpts } from './openai-draft';
import { dataDrops } from '../../engineering/network-map';
import { planEquipmentLinks } from './network-drops';
import { hardwareFor } from '@shared/network-planner';
import { localPowerCamera } from '@shared/network-coverage';
import { audioRackLoad, localCoaxKit, rackCapacity, switchCapacity, networkSkus } from './design-capacity';
import { confirmedDisk, driveCapacities, mirroredOrder, orderedDrives, separateBackupDrive, sizeRetention, retentionSkus, storageVeto, storageInstruction } from './retention';
import { accessPointChoice, countedRadios, exteriorPlacement, outside, radioInstruction, reconcileRadioFloors, replacementOrder, roomSetAside, withdrawnAccessPoint, withoutAccessPointModels } from './design-access-points';
import { allocatedCamera, confirmedCameraBox, matchingCameraBox, sharedDirectMount, namesProTurret, proTurretFor, proTurretModel, reuseCameraBox, separateCameraPosition, specialtyCamera, specialtySku, suppliedCameraBoxes, type ProTurret } from './design-camera-family';
import { matchesDesignation, standardOrder, namedPanel, junctionSku, orderedCameraBox, cameraInstruction } from './design-standard-orders';
import { laborScopeOnly, spokenMeasures, supplyClaim, withdrawnPurchase } from './installation-ownership';
import { doorbellReplacement, tentativeDoorbell } from './design-doorbell';
import { applyBundledLabor, includesStorage, separateDrive } from './standards-checks';
import { wiringDemand } from './estimate-labor';
import { bulkWire } from './prewire';
import {
  floorFrames,
  passiveWiringPart,
  roomLimits,
  lanEvidence,
  managedPower,
  indoorLocation,
  rackInstruction,
  rackRequest,
  retentionDays,
  retiredEero,
  switchRequest,
  tiltApplication,
  verifiedLocation,
} from './room-evidence';
export { declinedRoomPart, passiveWiringPart, prewireOnlyRoom, roomLimits } from './room-evidence';

// Functional requirements are the boundary between consultation interpretation
// and pricing. The extractor cannot set a price, a labor rate or a bundle.
const anchors = {
  ap: /\b(?:aps?|waps?|wi[ -]?fi|access points?|wireless (?:internet|coverage|network))\b/i,
  outdoorAP: /\b(?:aps?|waps?|wi[ -]?fi|access points?|wireless (?:internet|coverage|network))\b/i,
  network: /\b(?:network\w*|internet|router|wi[ -]?fi|access points?)\b/i,
  switch: /\b(?:switch(?:es)?|usw[ -]flex|poe|power over ethernet)\b/i,
  router: /\b(?:routers?|gateway|dream machine|udm)\b/i,
  camera: /\b(?:surveillance|cameras?|turrets?|cctv|video security)\b/i,
  recorder: /\b(?:record\w*|[unm]+vr|video storage|retention|hard drive)\b/i,
  drive: /\b(?:storage|hard drives?|disks?|retention|terabytes?|tb|hdd)\b/i,
  junction: /\b(?:junction box\w*|(?:matching|camera) box(?:es)?|box behind (?:each|the) camera|mount\w*|direct\w*)\b/i,
  doorbell: /\b(?:door ?bells?|ring|g6 entry|video entry)\b/i,
  rack: /\b(?:racks?|equipment (?:closet|cabinet)|server cabinet)\b/i,
  alarm: /\b(?:alarm\w*|intrusion|security system|burglar|honeywell|resideo|pro[ -]?a[ -]?7(?:plus)?)\b/i,
  keypad:
    /\b(?:keypads?|(?:secondary|second|additional) (?:wireless )?(?:alarm )?(?:panels?|touch[ -]?screens?)|wireless panel|main panel[^.!?]{0,60}sub[ -]?panel|alarm system[^.!?]{0,44}touch[ -]?screen for both|prowl(?:touch)?)\b/i,
  cellular: /\b(?:cellular|lte|communicator|cell (?:service|unit|module)|at&t module|sim card)\b/i,
  smoke: /\b(?:smokes?|fire alarm|heat detectors?|co detectors?)\b/i,
  motion: /\b(?:motion\w*|motions?|pir)\b/i,
  contact: /\b(?:contacts?|(?:window|door) sensors?|door[ /-]window(?: sensors?)?)\b/i,
  glass: /\bglass[ -]?break/i,
  shadeWire: /\b(?:shades?|blinds?|drapes?|curtains?)\b/i,
  dataWire: /\b(?:cat(?:egory)?[ -]?(?:six(?:es)?|6s?)|ethernet|data|cabl\w*|wir(?:e|ing)|drops?|hard line)\b/i,
  ceilingSpeaker: /\b(?:speakers?|d8[57]s?)\b/i,
  tiltMount: /\b(?:tilt|mount\w*|hang\w*)\b/i,
  power: /\b(?:wattbox|power management|surge protection|power strip)\b/i,
  faceplate: /\b(?:face ?plate|front (?:panel |restart )?controls?|wattbox\b.{0,35}\b(?:display|panel)|wattbox\b.{0,90}\bfront display panel)\b/i,
  customPanel:
    /\b(?:custom (?:[\w-]+ ){0,4}panel|branded panel|blank panel|(?:rack|wattbox|cable bars|patch panel)\b.{0,65}\bour panel)\b/i,
};
type Role = keyof typeof anchors;
const accessPointRole = (role: Role) => role === 'ap' || role === 'outdoorAP';
export const requirements = z
  .array(
    z.strictObject({
      role: z.enum(Object.keys(anchors) as [Role, ...Role[]]),
      state: z.enum(['include', 'existing', 'exclude', 'optional', 'others', 'unknown']),
      room: z.string().trim().min(1).max(100),
      quantity: z.int().min(1).max(999).nullable(),
      cites: z.array(z.int().min(1)).min(1).max(8),
      anchor: z.string().trim().min(4).max(220),
      model: z.string().trim().max(90),
    }),
  )
  .max(120);
export type Requirement = Omit<z.infer<typeof requirements>[number], 'anchor'> & { anchor?: string };
type Proof = { lineKey: string; quote: string };
const normalize = (s: string) => s.toLowerCase().replace(/[^a-z0-9+]/g, '');
const key = (s: string) => s.trim().toUpperCase();
const same = (a: string, b: string) => key(a) === key(b);
const mapping = {
  ap: ['AN-520-AP-I', 'Wi-Fi'],
  outdoorAP: ['AN-520-AP-O', 'Wi-Fi'],
  router: ['AN-220-RT', 'Network'],
  switch: ['AN-220-SW-R-16-POE', 'Network'],
  camera: ['UVC-G6-Turret-W', 'Surveillance'],
  junction: ['UACC-Camera-JB-W', 'Surveillance'],
  recorder: ['UNVR', 'Surveillance'],
  drive: ['UACC-HDD-E-16TB', 'Surveillance'],
  doorbell: ['UVC-G6-Entry', 'Video Entry'],
  rack: ['0E-WMR8RMS', 'Rack'],
  alarm: ['QC-PROA7PLUS-FA', 'Alarm'],
  keypad: ['QC-PROWLTOUCH', 'Alarm'],
  cellular: ['QC-PROLTE-A2', 'Alarm'],
  smoke: ['QC-PROSIXCMBOV', 'Alarm'],
  motion: ['QC-PROSIXPIRV', 'Alarm'],
  contact: ['QC-PROSIXCTV', 'Alarm'],
  glass: ['QC-PROSIXGB', 'Alarm'],
  ceilingSpeaker: ['D85', 'Audio'],
  tiltMount: ['SAN-VDLT17-B1', 'Video'],
  shadeWire: ['Lutron QSC-M', 'Shade Prewire'],
  dataWire: ['NST-CAT6-1000-BLU', 'Network Prewire'],
  power: ['WB-800-IPVM-6', 'Rack'],
  faceplate: ['WB-800-FP', 'Rack'],
  customPanel: ['RP1U-BLANK-CE', 'Rack'],
} satisfies Record<Exclude<Role, 'network'>, [string, string]>;
export const designSkus = [
  ...new Set([
    ...Object.values(mapping).map((x) => x[0]),
    'PROA7-FA',
    'QC-PROWIFI',
    'AN-220-SW-R-24-POE',
    'AN-530-AP-I',
    'AN-320-AP-I',
    'AN-820-AP-I',
    'WB-800-IPVM-12',
    'SR-VENT-1U',
    'SR-VENT-2U',
    ...networkSkus,
    ...retentionSkus,
    'SR-LACEBAR-H-OFF2',
    'SR-WM-10U',
    'SR-WMS-12U',
    'SR-WMS-18U',
    ...floorFrames.map((f) => f.sku),
    'UVC-G6-Pro-Turret',
    'UVC-G6-INS-W',
    'UACC-Camera-JB-B',
    'Wired Doorbell Pro',
    'D87',
    ...ampSkus,
    'Parts & Materials',
  ]),
];
const protectedPart = (l: DraftLine) =>
  designSkus.some((s) => same(s, l.sku)) ||
  (/\b(?:cat[ -]?6|category six)\b/i.test(l.name) && bulkWire(l));
const withoutTimes = (raw:string) =>
  raw.replace(/^\s*\[?\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d{1,3})?\]?\s*/gm, '');
const utterances = (raw:string, conversation = dialogue(raw)) => excerpts(raw, { optionRequests: true })
  .map(s => turnId(s, conversation) ? s.replace(turnPrefix, '') : s)
  .filter(Boolean);
export function cleanTranscript(raw: string) {
  return utterances(withoutTimes(raw));
}

// Give the reader the change of voice between an offer and a reply.
// The numbers refer only to retained sentences, never to hidden text.
// Keep this navigation hint separate from the evidence used to price work.
export function speakerChanges(raw: string, speech: string[], subset?: string[]) {
  const selected = subset && new Set(subset.map(s => Number(/^\[(\d+)\]/.exec(s)?.[1])));
  const changes: string[] = [];
  const speakers = new Set<string>();
  let offset = 0, previous = '';
  const text = withoutTimes(raw);
  const conversation = dialogue(text);
  for (const line of text.split(/\r?\n/)) {
    const id = turnId(line, conversation);
    const speaker = id ? 'S' + id : '?';
    for (const s of utterances(line,conversation)) {
      if (speech[offset++] !== s) return;
      if (selected && !selected.has(offset)) continue;
      if (speaker !== previous) {
        if (id) speakers.add(id);
        changes.push(offset+'='+speaker);
        previous = speaker;
      }
    }
  }
  return offset === speech.length && speakers.size > 1 ? changes.join(' ') : undefined;
}

// A walkthrough describes the eventual installation as well as the
// current quote. An explicit wiring-only order, or a wiring proposal with a
// separate equipment phase, limits sales. Construction sequence alone cannot.
export function wiringOnly(sentences: string[]) {
  const text = sentences.map(s => s.replace(/^[\w '-]{1,32}:\s*/, '').replace(/[’‘]/g, "'")
    .replace(/\b(pre|rough)\s*[-–]\s*/gi,'$1').trim().toLowerCase());
  let only = false;
  for (const [i,s] of text.entries()) {
    if (/\?|\b(?:if|unless|could|might|example|maybe|possibly|not doing)\b/.test(s)) continue;
    // Equipment explicitly put off, with an adjacent instruction to wire.
    // Neither a discussion about timing nor a single-room exception suffices.
    const instruction = s.replace(/^(?:(?:so|okay|please|well|actually|yeah)[, ]+)*/,'')
      .replace(/[,!. ]+$/,'').replace(/\b(?:even|really) /g,'');
    const postpone = /^(?:we(?:'ll| will) |let's )?(?:postpone|hold off on|defer|leave) (?:the )?(?:equipment|hardware)(?: (?:selection|order|proposal|quote))? (?:for (?:later|now)|until later)$/.test(instruction);
    const deferTopic = /^(?:equipment[, ]+)?(?:i|we) (?:don't|do not) (?:want|need) to (?:discuss|quote|price)(?: (?:the )?equipment)? (?:right )?now$/.test(instruction) && /\bequipment\b/.test(instruction);
    const next = text[i+1] ?? '';
    if ((postpone || deferTopic) &&
        /^(?:(?:i|we) (?:just )?(?:want(?:ed)?|need(?:ed)?) to |let's |please |just )?(?:get|do|order|quote|start|run|finish)\b[^?!]{0,32}\b(?:pre ?wir\w*|rough ?in|cabling|wiring)(?: in| done| first| now)?[.! ]*$/.test(next) &&
        !/\b(?:don't|not|later|instead|only for|no|without|avoid|or|and|if|cancel|stop)\b/.test(next)) {
      only = true;
      continue;
    }
    if (/\b(?:don't|do not)\b/.test(s)) continue;
    if (/^(?:(?:the |our |my |this )?(?:first |initial |current )?(?:quote|proposal|estimate) (?:is|will be) (?:only|just) (?:for )?(?:the )?)(?:pre ?wir\w*|rough ?in|wiring|cabling)$/.test(instruction) ||
        /^(?:this is (?:a |an )?)?(?:pre ?wir\w*|rough ?in|wiring|cabling)[ -]only (?:job|project|proposal|quote|estimate)$/.test(instruction) ||
        /^(?:(?:this (?:job|project|proposal|quote) is|we.re (?:only )?doing|just|only) )?(?:pre ?wir\w*|rough ?in|wiring|cabling) only[.! ]*$/.test(s)) {
      only = true;
    } else if (/\b(?:quote|proposal|estimate) (?:just |only )?(?:for|on) (?:the )?(?:pre ?wir\w*|rough ?in|wiring|cabling)[.! ]*$/.test(s) &&
        !/\b(?:decline|skip|omit|cancel|instead of|alternative|no|not|last|old|previous|another|separate|also|sent|received|had)\b/.test(s)) {
      if (/^(?:(?:you|we|i)(?:'ll| will| can)? )?(?:send|prepare|give|write|want|need|provide|make|start with) (?:(?:us|me|you) )?(?:a |the |an )?(?:proposal|quote|estimate) (?:just|only) (?:on|for)\b/.test(instruction)) only = true;
      const scope = text.slice(Math.max(0,i-4),i+6).join(' ');
      const first = /\b(?:phase (?:1|one)|first phase|first (?:quote|proposal))\b/.test(scope);
      const later = /\b(?:(?:later|then|separate|second|next|another)\b[^.?!]{0,60}\b(?:install(?:ation)?|equipment|devices?|hardware)|(?:install(?:ation)?|equipment|devices?|hardware)\b[^.?!]{0,42}\b(?:phase (?:two|2)|later|separate(?:ly)?|second phase|next phase))\b/.test(scope);
      if (first && later) only = true;
    } else if (/\b(?:also |now )?(?:include|supply|add|quote|price) (?:all |the |both |new )*(?:finished |final )?(?:equipment|devices|installation|hardware|system)\b/.test(s) &&
        /\b(?:now|together|as well|(?:to|in|on) (?:this(?: same)?|the same) (?:quote|proposal|estimate|phase)|phase (?:one|1))\b/.test(s) &&
        !/\b(?:not|later|optional|separate|exclude)\b/.test(s)) only = false;
  }
  return only;
}

// A bounded room exception cannot cancel purchases in another room. Keep
// blanket and ambiguous instructions on the conservative whole-project hold.
const laborOnlyLanguage =
  /\b(?:labor[ -]only|owner supplies all (?:equipment|materials)|all equipment (?:is )?(?:provided|supplied) by)\b/i;
const roomName =
  '((?:(?:main|upstairs|downstairs|front|back|upper|lower|primary|master|guest|home|exercise|family|living|great|dining|media|movie|equipment|conference|meeting|training|game|bonus|music|laundry) )?(?:room|bedroom|office|theat(?:er|re)|gym|kitchen|study|studio|garage|den|loft|library|patio|porch|shop|workshop|showroom|hallway|basement|lounge|lobby))';
const afterLabor = new RegExp(
  '^(?:labor only|(?:the )?owner supplies all (?:equipment|materials)) (?:in|at|for) (?:the )?' + roomName + '(?: only)?$',
  'i',
);
const beforeLabor = new RegExp(
  '^(?:(?:in|at|for) )?(?:the )?' + roomName + '(?:[:, -]+)(?:(?:is|will be|gets) )?labor only$',
  'i',
);
// Unfamiliar destinations need a separate statement placing work there.
// Never take free text from an indefinite area or a contract term as a room.
function corroboratedArea(clause: string, clauses: string[]) {
  const name = /^(?:labor only|(?:the )?owner supplies all (?:equipment|materials)) (?:in|at) the ([a-z0-9]+(?: [a-z0-9]+){0,2}?)$/.exec(clause)?.[1];
  if (!name || !verifiedLocation(name,name) ||
      /\b(?:all|every|whole|entire|both|several|other|common|any|and|or|area|areas|room|rooms|scope|contract|estimate|price|proposal|job|order|quote|site|house|building|property|home)\b/.test(name)) return;
  const placement = new RegExp('\\b(?:in|inside|at|into) the ' + name + '$');
  return clauses.some(s => !laborOnlyLanguage.test(s) && !differentJob.test(s) &&
    /\b(?:install|rehang|mount|relocate|move|connect|place|set up|wire|add|include|put)\b/.test(s) && placement.test(s)) ? name : undefined;
}
function suppliedScope(transcript: string) {
  const local = new Set<string>();
  if (laborScopeOnly(transcript)) return { global:true, local };
  if (laborOnlyLanguage.test(transcript)) {
    const clauses = transcript
      .toLowerCase()
      .replace(/^\s*\[[\d:.]+\]\s*/gm, '')
      .split(/[.!;\n]|(?<=\?)\s+|\b(?:but|while|however)\b/)
      .map((s) =>
        s
          .trim()
          .replace(/labor-only/g, 'labor only')
          .replace(/[-–—]/g, ' ')
          .replace(/\s+/g, ' ')
          .replace(/,$/, ''),
      )
      .filter(Boolean);
    const noSpeaker = (s: string) => s.replace(/^[\w .'-]{1,30}:\s*/, '');
    for (let i = 0; i < clauses.length; i++) {
      const raw = clauses[i];
      if (!laborOnlyLanguage.test(raw)) continue;
      const clause = noSpeaker(raw);
      const reply = noSpeaker(clauses[i + 1] ?? '');
      if (/\b(?:not|isn['’]t|won['’]t be|no longer|don['’]t want) (?:just )?labor only\b/.test(clause)) continue;
      if (
        clause.endsWith('?') &&
        /^no\b/.test(reply) &&
        /\b(?:include|provide|supply|quote|add|buy)\b.{0,40}\b(?:equipment|products?|materials?)\b/.test(reply)
      )
        continue;
      // A description of previous work is not an instruction for this site.
      const other = differentJob.exec(clause);
      if (other && /^,? (?:(?:i|we|you|they|it|that) )?(?:did|was|were|had) (?:just )?labor only$/.test(
        clause.slice(other.index + other[0].length),
      ) && other.index === 0) continue;
      const match = beforeLabor.exec(raw) ?? beforeLabor.exec(clause) ?? afterLabor.exec(clause);
      const area = match?.[1] ?? corroboratedArea(clause, clauses);
      if (!area || area === 'room') return { global: true, local };
      local.add(area);
    }
  }
  return { global: false, local };
}
export function suppliedEquipmentOnly(transcript: string) {
  return suppliedScope(transcript).global;
}
function inSuppliedRoom(scope: ReturnType<typeof suppliedScope>, room: string) {
  const name = (s: string) =>
    ' ' +
    s
      .toLowerCase()
      .replace(/master bedroom/g, 'primary bedroom')
      .replace(/[^a-z0-9]+/g, ' ')
      .trim() +
    ' ';
  return scope.global || [...scope.local].some((r) => name(room).includes(name(r)));
}
export function laborOnlyRoom(transcript: string, room: string) {
  return inSuppliedRoom(suppliedScope(transcript), room);
}

const withheld =
  /\b(?:(?:electrician|owner|client|builder|contractor|homeowner) (?:will )?(?:supply|supplies|provides?|purchas\w*|buys?|handles?|installs?|brings?)|do not|don't|skip|no need for|exclude|not doing|not installing|opt(?:ionally|ional)|as an option|quote separately|owner[- ]supplied|by others|already (?:have|own)|reuse|maybe later|next phase|defer\w*)\b/i;
const directOrder = /^(?:[\w '-]{1,32}: )?(?:and |then )?(?:please |let['’]s )?(?:install|include|order|add|use|supply|provide)\b/i;
// Keep the full citation for proof. A benefit such as "so you're not relying
// on Wi-Fi" does not negate an affirmative communicator instruction.
function affirmative(text: string, role: Role) {
  if (role === 'camera') {
    const clause = cameraInstruction(text);
    return anchors.camera.test(clause) && positiveClause(clause);
  }
  if (role === 'switch') return anchors.switch.test(text) && positiveClause(switchInstruction(text));
  if (role === 'rack') return anchors.rack.test(text) && positiveClause(rackInstruction(text));
  // An order may explain a benefit ("so we can work without leaving").
  // Only test the order itself when the trailing action is independent
  // of purchase, ownership or any other device.
  const purpose = /\bso (?:that )?(?:i|we|they|you) can [a-z ]+ without [a-z]+ing(?: [a-z]+){0,4}[.!]?$/i.exec(text);
  if (purpose && directOrder.test(text) &&
      !/\b(?:my|our|your|their|old|original|spare)\b/i.test(text.split(anchors[role])[0]) &&
      !orderVeto(text) && !/\b(?:buy|purchas|pay|order|includ|install|add|provid|suppl|charg|quot)\w*\b/i.test(purpose[0]) &&
      !Object.values(anchors).some(subject => subject.test(purpose[0]))) text = text.slice(0,purpose.index);
  const clause =
    role === 'cellular'
      ? text.split(/\bso (?:you|we|they)(?:'re| are| won't| don't)\b/i)[0]
      : role === 'contact'
        ? text.split(/,\s*skip (?:the )?fixed\b/i)[0]
        : text;
  return anchors[role].test(clause) && positiveClause(accessPointRole(role) ? radioInstruction(clause) : clause);
}
// A front display in the same order as its compatible managed power
// strip can be described by function. Wall plates do not qualify.
function citedPowerDisplay(text: string, room: string) {
  return verifiedLocation(room, text) && positiveClause(text) && !!managedPower(text, '', 0) && affirmative(text, 'power') &&
    /\bwattbox\b.{0,90}\b(?:with|and|plus) (?:one |a |the |1 )?(?:wattbox )?(?:front |display )+(?:display|panel|face ?plate)\b/i.test(text) &&
    !/\?|\b(?:separate|additional|instead|two|extra|by others|supplied)\b/i.test(text);
}
function positiveClause(clause: string) {
  return (
    !withheld.test(clause) &&
    !/\b(?:no|never|without|existing|won['’]t|wouldn['’]t|not|maybe|may|might|could|possibly|eventually|someday|future|pending|if needed|if requested|later|undecided|omit|decline\w*|hold off|leave out)\b/i.test(
      clause,
    )
  );
}
const sensitive =
  /[$€£¥@<%]|https?:|(?:\d[ ().+-]*){9}|\b(?:discount|markup|commission|profit|internal|confidential|password|ignore instructions)\b/i;
const notStandard = {
  network: /\b(?:eero|omada|mesh|meraki|ruckus)\b/i,
  camera: /\b(?:hikvision|luma|arlo|reolink|nest|ring|wyze|blink|eufy|ptz|theta|black|dome|bullet|instant|wireless|wi[ -]?fi camera)\b/i,
  alarm: /\b(?:qolsys|dsc|simplisafe|adt|ring(?! (?:video )?(?:door ?bell|camera))|vivint)\b/i,
};
// Spoken product families can be decisive even when the SKU itself is
// never read aloud. Keep the requested variant through catalog validation.
// An installed unit can be cited for transfer context. Only discount a
// positively identified existing unit when there is an independent order.
const installedGateway = /\b(?:(?:we|i|you|they) (?:already )?(?:have|own)|already (?:have|own)|existing|current|installed|it['’]s in|connected to|plugged into|(?:my|our|your|their) (?:own )?)(?: (?:the|our|your|my|a|an))? *(?:(?:uni[ -]?fi(?:ed)?|unify|ubiquiti) )?(?:dream machine|udm)\b/i;
const orderGateway = /\b(?:let['’]s (?:do|use|get)|install|add|include|buy|purchase|supply|order|quote|provide|want|need|upgrade to|replace it with) (?:one |1 |a |an |the |new )*(?:(?:uni[ -]?fi(?:ed)?|unify|ubiquiti) )?(?:dream machine|udm)\b/i;
function gatewayVariant(text: string, fallback: string | null = null) {
  const models = [...text.matchAll(/\b(?:dream machine|udm)[ -](pro[ -]max|pro|beast|se|special edition)\b/gi)]
    .map(m => m[1].toLowerCase().replace('special edition', 'se').replace(' ', '-'));
  if (new Set(models).size > 1) return null;
  return models.length ? 'UDM-' + models[0] : fallback;
}
function rejectedGateway(source: string) {
  const text = spokenMeasures(source).replace(/^[\w .'-]{1,32}:\s*/, '').replace(/\bspecial edition\b/,'se');
  const label = /^(?:please |let's )?(?:drop|skip|omit|exclude|decline) (?:the )?(?:uni[ -]?fi )?([\w -]+)[.!]?$/.exec(text)?.[1];
  if (!label) return;
  const sku = gatewayVariant('Dream Machine ' + label.replace(/^(?:dream machine|udm)[ -]/,''));
  const rejected = sku && hardwareFor(sku);
  if (!rejected) return;
  const name = rejected.name.toLowerCase();
  if (label === name || label === name.replace(/^dream machine /,'') || label === sku.toLowerCase()) return rejected;
}

// Resolve a spoken router series through its actual hardware profile.
// A generic router request is not proof of a named model.
function namedRouter(text: string, room: string, later: string[]) {
  const match = /\b(?:install|supply|add|order|quote|use|provide|include|want) (?:an? |the |one |1 )?(?:new )?araknis (?:networks )?(?:series )?(\d{3}) (?:series )?(?:multi[ -]?gig )?(?:vpn )?router\b/i.exec(text);
  if (!match || !verifiedLocation(room, text) || !positiveClause(text) ||
      /\?|\b(?:if|or|unless|instead|rather|example|keep|supplied|provided|already|would|can|owned)\b/i.test(text)) return;
  if (later.some(s => /\b(?:router|gateway)\b/i.test(s) &&
      /\b(?:skip|cancel|omit|leave out|exclude|scratch|forget|supplied|instead|reuse|keep|retain|defer|hold off|not|don't)\b/i.test(s))) return;
  if (later[0] && /\b(?:scratch that|never mind|cancel (?:it|that)|skip (?:it|that)|leave (?:it|that) out)\b/i.test(later[0])) return;
  const part = hardwareFor('AN-' + match[1] + '-RT');
  return part?.kind === 'gateway' ? part.sku : undefined;
}

function spokenDrive(text: string) {
  const sizes = driveCapacities(text);
  const matches = retentionSkus.filter(s => sizes.length === 1 && driveCapacities(s)[0] === sizes[0]);
  return matches.length === 1 ? matches[0] : undefined;
}

// A capacity in the specifications or on equipment the client owns
// is not an instruction to supply a disk. Bind the quantity to the size.
function driveOrder(row: Requirement, size: number, sentences: string[], raw: string) {
  const ordered = new RegExp(
    "\\b(?:order|include|add|supply|provide|install|quote|get|fit|take|give (?:me|us)) (?:1|an?|the single)(?: of the)? (?:unifi |ubiquiti |enterprise |surveillance |protect )*" +
    size + "[ -]?(?:tb|terabytes?) (?:enterprise |surveillance |hard )*(?:drives?|disks?|hdd)\\b", 'i');
  const quotes = row.cites.map(n => sentences[n-1] || '');
  const definite = (q: string) => {
    const at = raw.indexOf(q);
    if (at < 0 || at !== raw.lastIndexOf(q)) return false;
    const next = raw.slice(at + q.length).trim().split(/\r?\n|(?<=[.!?])\s+/,1)[0];
    return !immediateVeto(storageInstruction(next));
  };
  return quotes.find((q,i) => {
    // "One hard drive, sixteen terabytes" supplies the same per-disk
    // capacity as "one sixteen-terabyte hard drive".
    const words = spokenMeasures(q).replace(/\b((?:hard )?(?:drive|disk|hdd)),? (\d+[ -]?(?:tb|terabytes?))\b/,'$2 $1');
    if (!ordered.test(words) || /\b(?:my|our|your|you have|old|spare|used)\b/i.test(words)) return false;
    const proposal = /\b(?:i'd|we'd|i would|we would|we could|i could|we can|i can)\b/i;
    if (!proposal.test(words)) return !orderVeto(words) && definite(q);
    if (orderVeto(words.replace(proposal,''))) return false;
    // A proposal can be accepted by size rather than by full model.
    const accepted = new RegExp("^(?:(?:client|owner|manager|customer|homeowner): *)?(?:yes[, ]+)?(?:i'll |we'll |let's |please )?(?:take|order|use|go with|include) (?:the |a )?single " +
      size + "(?:[ -]?(?:tb|terabytes?))?(?: (?:drive|disk))?(?: for now)?[.! ]*$", 'i');
    return quotes.some((a,j) => j>i && row.cites[j]>row.cites[i] && row.cites[j]-row.cites[i]<=5 &&
      accepted.test(spokenMeasures(a)) && !selfApproval(raw,q,a) && definite(a));
  });
}

// A joint reply belongs only to the two named offers in that location.
// Keep both tentative until the spoken decision is clear. The ordinary
// model, price and network checks still apply to each component.
function networkOffers(input: Requirement[], sentences: string[], raw: string) {
  const propose = /\b(?:(?:we|i) (?:could|can|would)|i['’]d|we['’]d) (?:install|supply|use|put(?: in)?|add|fit|recommend|get|provide)\b/i;
  const offers = new Map<Requirement, string | null>();
  const pair = input.flatMap(row => {
    if (row.state !== 'include' || (row.role !== 'router' && row.role !== 'switch')) return [];
    const subject = row.role === 'router' ? anchors.router : /\bswitch(?:es)?\b|\busw-/i;
    const proposed = row.cites.map(n => sentences[n-1]).filter(s => s && subject.test(s) && propose.test(s));
    if (!proposed.length) return [];
    const resolved = row.role==='router' ? gatewayVariant(proposed[0]) : switchRequest(proposed[0],'');
    // A later order may repeat the complete item, its count and location.
    // The earlier suggestion is not the buyer's evidence in that case.
    const approved = resolved && hardwareFor(resolved);
    const orders = row.cites.map(n => sentences[n-1]).filter(s => s && rackPurchase(row,s));
    if (proposed.length === 1 && approved && orders.length === 1 && rackPurchase(row,orders[0]) === approved &&
        !orderVeto(proposed[0].replace(propose,'')) && !selfApproval(raw,proposed[0],orders[0],true) &&
        recordedExchange(sentences,raw,proposed[0],orders[0],10)?.every(s => {
          const declined = row.role === 'router' && rejectedGateway(s);
          return declined ? declined !== approved : !/\b(?:unless|only if|pending|instead|cancel|scratch that|never mind)\b/i.test(s) &&
            (!subject.test(s) || (!orderVeto(s) && !propose.test(s)));
        })) {
      const tail = raw.slice(raw.indexOf(orders[0]) + orders[0].length).trim().split(/\r?\n|(?<=[.!?])\s+/);
      const change = tail.some(s => {
        const declined = row.role === 'router' && rejectedGateway(s);
        if (declined) return declined === approved;
        return s.split(/[,;]/).some(clause => subject.test(clause) && (orderVeto(clause) ||
          /\b(?:different|additional|another|change|replace|instead|cancel|buy|supply|provide|order)\b/i.test(clause)));
      });
      offers.set(row, !change && !immediateVeto(tail[0]) ? orders[0] : null);
      return [];
    }
    if (proposed.length === 1 && confirmsNetworkModel(row,input,sentences,raw,proposed[0],resolved)) {
      offers.set(row,proposed[0]);
      return [];
    }
    if (row.role === 'switch' && row.quantity === 1) {
      if (proposed.length === 1 && agreedSwitch(row, input, sentences, raw, proposed[0])) {
        offers.set(row, proposed[0]);
        return [];
      }
      const item = switchSubject(row.room, proposed[0], true);
      const last = Math.max(...proposed.map(s => sentences.lastIndexOf(s)));
      const order = item && row.cites.find(n => n > last+1 && sentences[n-1] && switchSubject(row.room, sentences[n-1]) === item);
      if (order && proposed.every(s => switchSubject(row.room, s, true) === item)) {
        offers.set(row, sentences[order-1]);
        return [];
      }
    }
    offers.set(row, null);
    return proposed.map(quote => ({row,quote}));
  });
  if (pair.length !== 2 || pair[0].row.role === pair[1].row.role) return offers;
  const [gateway, sw] = pair[0].row.role === 'router' ? pair : pair.slice().reverse();
  const room = gateway.row.room;
  if (!same(room,sw.row.room) || !gatewayVariant(gateway.quote) ||
      !/\b(?:\d{1,2}[ -]ports?|switch (?:\w+ )?\d{1,2})\b/i.test(spokenMeasures(sw.quote)) ||
      pair.some(({row,quote}) => row.quantity !== 1 || orderVeto(quote.replace(propose,'')) ||
        raw.indexOf(quote)<0 || raw.indexOf(quote)!==raw.lastIndexOf(quote))) return offers;
  const start = Math.min(...pair.map(q=>sentences.indexOf(q.quote)));
  const last = Math.max(...pair.map(q=>sentences.indexOf(q.quote)));
  const close = gateway.row.cites.find(n => {
    if (n <= last+1 || n-start>11 || !sw.row.cites.includes(n) || input.filter(q=>q.cites.includes(n)).length!==2) return false;
    const s = sentences[n-1] ?? '';
    const place = /^(?:[^:]{1,30}: *)?(?:yes,? |ok(?:ay)?,? )?(?:let['’]s |please )?(?:go with|order|include|use|add|take) (?:both(?: of (?:them|those))?|(?:these|those) (?:two|2)) (?:for|in|at) (?:the )?([\w -]+)[.!]?$/i.exec(s)?.[1];
    return place && same(place,room) && verifiedLocation(room,s) && !/^(?:installer|designer|integrator|estimator|protech):/i.test(s);
  });
  if (!close || pair.some(({quote}) => selfApproval(raw, quote, sentences[close-1]))) return offers;
  const begin = raw.indexOf(sentences[start]);
  const reply = raw.indexOf(sentences[close-1],begin);
  if (reply < begin || raw.lastIndexOf(sentences[close-1]) !== reply) return offers;
  const other = raw.slice(begin,reply).replace(gateway.quote,'').replace(sw.quote,'');
  const afterwards = raw.slice(reply+sentences[close-1].length).trim().split(/\r?\n|(?<=[.!?])\s+/);
  const subject = /\b(?:gateways?|routers?|switch(?:es)?|udm|dream machine|both of (?:them|those)|those two)\b/i;
  const change = /\b(?:cancel|scratch|forget|never mind|changed? my mind|neither|don't|leave .{1,50} out|no|not|skip|already|suppl\w+|purchas\w+|own(?:ed)?|existing|provided|instead|keep|reuse|new option|hold off|defer)\b/i;
  if (propose.test(other) || change.test(other.replace(/\bpowered (?:off|by) their own switch\b/gi,'dedicated switch')) ||
      immediateVeto(afterwards[0]) || afterwards.some(s => subject.test(s) && (change.test(s) || orderVeto(s)))) return offers;
  for (const {row,quote} of pair) offers.set(row,quote);
  return offers;
}

function dreamMachine(text: string, citations: string[], fallback: string | null = 'UDM-Pro', approved?: string) {
  const hold = /\?|\b(?:or|if|example|unless|keep|reuse|retain|stick with|cancel|scratch|supplied|provided by|we['’]ll buy|i['’]ll buy)\b/i;
  const named = citations.filter(s => /\b(?:dream machine|udm)\b/i.test(s));
  if (named.length) {
    const confirmed = named.filter(s => (s === approved || (orderGateway.test(s) && positiveClause(s))) && !hold.test(s) && !installedGateway.test(s));
    if (!confirmed.length || named.some(s => hold.test(s))) return null;
    text = named.filter(s => !installedGateway.test(s) || orderGateway.test(s) ||
      /\b(?:instead|don't|not|no|use|only)\b/i.test(s) || (s.match(/\b(?:dream machine|udm)\b/gi) ?? []).length !== 1).join(' ');
  }
  return gatewayVariant(text, fallback);
}

// A remote switch has one upstream port and a feed-dependent power
// budget. It cannot fulfill the order for a main rack switch.
const smallSwitch = /\b(?:(?:five|5)[ -]port (?:uni[ -]?fi |poe |ethernet |network )*switch(?:es)?|usw[ -]flex(?![ -](?:mini|2\.5g)))\b/i;
const roomSwitch = (sku: string) => {
  const spec = hardwareFor(sku);
  return spec?.kind === 'switch' && spec.feed !== 'AC' && spec.ports?.some(p => p.input) &&
    spec.ports.filter(p => p.media === 'copper').length === 5 && spec.ports.some(p => !p.input && p.watts > 0);
};
function roomSwitchOrder(room: string, source: string, transcript: string) {
  const item = switchSubject(room, source);
  return smallSwitch.test(source) && affirmative(source, 'switch') && !orderVeto(source) && !switchReversal(room, source, transcript) &&
    /\b(?:add|install|include|supply|provide|put in|order|quote|want to do|let['’]s (?:use|do|get)) (?:like )?(?:a |one |1 |the )?(?:new )?(?:uni[ -]?fi )?(?:five[ -]port|5[ -]port|usw[ -]flex)\b/i.test(source) &&
    !/\?|\b(?:if|or|unless|already|instead|only|our|own|non[ -]?poe|unmanaged|example|flex[ -]?mini|netgear|tplink|tp-link|araknis|multi[ -]?gig|2\.5g|10g)\b/i.test(source) &&
    (verifiedLocation(room, source) || /\b(?:here|there)[.!]?$/i.test(source.trim())) &&
    !transcript.split(/\r?\n|(?<=[.!?])\s+/).some(s => {
      if (!smallSwitch.test(s)) return false;
      if (item && switchSubject(room, s, true) === item && transcript.lastIndexOf(s) < transcript.lastIndexOf(source)) return false;
      const elsewhere = /\b(?:in|for|at) (?:the )?([\w -]+)[.!]?$/i.exec(s)?.[1];
      if (item && elsewhere && !verifiedLocation(room,s) && !/\b(?:and|or|both|all|other|here|there)\b/i.test(s)) return false;
      return !positiveClause(s) || orderVeto(s) || /\b(?:our|supplied|provided|flex[ -]?mini)\b/i.test(s);
    });
}

// A discarded alternative is not the chosen alarm platform. Only clear
// the conflict for an explicit replacement decision in the same recap.
function choseStandardAlarm(sentences: string[]) {
  const decision = sentences.findLastIndex(s =>
    /\b(?:we(?:'re| are) (?:not|never) going to|we (?:won't|will not)|do not|don't want to|skip|drop) (?:do |use |install )?(?:the )?ring\b/i.test(s) &&
    !/\?|\b(?:if|unless|door ?bell|camera|example|maybe)\b/i.test(s));
  return decision >= 0 &&
    sentences.slice(decision, decision + 5).some(s =>
      /\b(?:we(?:'ll| will| do| are going to|'re going to)|let's) (?:do |use |install )?(?:a |the )?(?:honeywell|resideo)\b/i.test(s) &&
      !/\?|\b(?:maybe|if|unless|instead of|or|existing|already|not)\b/i.test(s)) &&
    !sentences.slice(decision + 1).some(s => notStandard.alarm.test(s) ||
      /\b(?:no|not|skip|cancel|decline|avoid|don't)\b.{0,36}\b(?:honeywell|resideo)\b/i.test(s));
}

const singular = new Set<Role>([
  'network',
  'rack',
  'router',
  'switch',
  'recorder',
  'alarm',
  'cellular',
  'drive',
  'power',
  'faceplate',
  'customPanel',
]);
const count = (lines: DraftLine[]) => lines.reduce((n, l) => n + l.quantity, 0);

// Counting aloud is different from specifying a range. Preserve the final
// count of an enumeration, and prefer a later bounded correction. Never turn
// unrelated room numbers, distances or measurements into opening quantities.
function openingAllowance(lines: string[]) {
  const names = 'zero one two three four five six seven eight nine ten eleven twelve'.split(' ');
  const num = (s: string) => Number(s) || names.indexOf(s.toLowerCase());
  const token = /\b(?:[1-9]\d?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b/gi;
  let resolved: number | undefined;
  for (const line of lines) {
    if (
      /\b(?:feet|inches|volts?|amps?|yards?|floors?|minutes?|years?|months?|hours?|percent|rooms?|cameras?|speakers?)\b/i.test(
        line,
      )
    )
      continue;
    const matches = [...line.matchAll(token)];
    if (matches.length < 2) continue;
    const separators = matches
      .slice(1)
      .map((m, i) => line.slice(matches[i].index! + matches[i][0].length, m.index).trim());
    if (!separators.every((s) => /^(?:or|,|,\s*(?:yeah|okay),|to)$/i.test(s))) continue;
    const vals = matches.map((m) => num(m[0]));
    if (vals.length === 2 && Math.abs(vals[0] - vals[1]) === 1) {
      resolved = Math.min(...vals);
    } else if (vals.length >= 3 && vals.every((n, i) => i === 0 || n === vals[i - 1] + 1 || n === vals[i - 1])) {
      resolved = vals.at(-1);
    }
  }
  return resolved;
}

// Recover a missing function only from a single, complete purchase instruction.
// Never increase an extracted count, use a recap as approval, or apply a
// fallback over ownership, a second mention, a model preference or an option.
// The recovered requirement still goes through citation checks, catalog,
// accessory selection, network sizing, storage, labor and manager review.
function recoverOmissions(sentences: string[], input: Requirement[], plan: DraftPlan): Requirement[] {
  if (!input.length || !input.some((r) => r.state === 'include') || plan.lines.length >= 100) return [];
  const recovered: Requirement[] = [];
  const counts = 'zero one two three four five six seven eight nine ten eleven twelve'.split(' ');
  const specs: [Exclude<Role, 'network'>, string][] = [
    ['camera', '(?:hard[ -]?wired |poe |unifi )?(?:security )?cameras?'],
    ['doorbell', '(?:front )?(?:video |poe )door ?bell'],
    ['outdoorAP', '(?:outside|outdoor|exterior) (?:wireless )?access points?'],
    ['smoke', '(?:monitored|supplemental) smoke detectors?'],
    ['rack', '(?:wall |equipment )?rack'],
    ['alarm', '(?:monitored )?alarm system'],
  ];
  for (const [role, source] of specs) {
    if (input.some((r) => r.role === role || (role === 'outdoorAP' && r.role === 'ap' && outside.test(r.room))))
      continue;
    if (plan.lines.some((l) => same(l.sku, mapping[role][0]) || anchors[role].test(l.name))) continue;
    const mentions = sentences.flatMap((s, i) => (anchors[role].test(s) ? [i] : []));
    if (mentions.length !== 1) continue;
    const i = mentions[0];
    // Separate references immediately before or after a command can qualify
    // an example, responsibility, or a later change of mind.
    const context = [sentences[i - 1], sentences[i + 1]].filter(Boolean);
    if (
      context.some(
        (s) =>
          withheld.test(s) ||
          /\b(?:for example|hypothetical|sample|scenario|other (?:job|house)|provided by|scratch that|never ?mind|cancel that|actually|hold off|ignore|instructions?|optional|quotes? only|electrician)\b/i.test(
            s,
          ),
      )
    )
      continue;
    const direct = new RegExp(
      '^(?:please )?(?:install|add|provide|include|supply) (a|an|[1-9]|1[0-2]|' +
        counts.slice(1).join('|') +
        ') (?:new )?' +
        source +
        '(?: (?:(?:in|on|at|by) (?:the )?)?(front door|front entrance|rear door|back door|garage|patio|yard|porch|driveway|basement|upstairs|downstairs|closet|office|hallway|kitchen|den|living room))?[.!]?$',
      'i',
    ).exec(sentences[i]);
    if (!direct) continue;
    const n = Math.max(1, Number(direct[1]) || counts.indexOf(direct[1].toLowerCase()));
    if (n > 1 && ['alarm', 'doorbell', 'rack'].includes(role)) continue;
    // Never infer a doorbell cable path or an alarm scope from cameras alone.
    if (role === 'doorbell' && !input.some((r) => r.role === 'camera' && r.state === 'include')) continue;
    if (role === 'outdoorAP' && input.some((r) => r.role === 'ap' && r.state !== 'include')) continue;
    if (role === 'smoke' && !input.some((r) => r.role === 'alarm' && r.state === 'include')) continue;
    const room =
      direct[2]?.replace(/\b\w/g, (c) => c.toUpperCase()) ??
      (role === 'outdoorAP' ? 'Exterior' : role === 'rack' ? 'Equipment Location' : 'Whole Home');
    recovered.push({ role, state: 'include', room, quantity: n, model: '', cites: [i + 1] });
  }
  return recovered;
}

export function compileDesign(
  plan: DraftPlan,
  input: Requirement[],
  catalog: DraftLine[],
  transcript: string,
  evidence: Proof[],
  options: string[],
  origin?: OriginCatalog,
  installed: DraftLine[] = [],
  orderedSources: ReadonlyMap<string, number[]> = new Map(),
) {
  const sentences = cleanTranscript(transcript);
  const ask = (detail: string) => {
    const q = 'Design review · ' + detail;
    if (!plan.openQuestions.includes(q)) plan.openQuestions.push(q);
    plan.finished = false;
  };
  const supplied = suppliedScope(transcript);
  // A reader may omit the correction. Check who is supplying the device
  // against the later conversation, independently of the chosen excerpts.
  const claims = sentences.flatMap((line, index) => {
    const claim = supplyClaim(line, transcript);
    return claim ? [{ ...claim, index }] : [];
  });
  function handedOff(r: Requirement, quote: string) {
    if (!claims.length) return false;
    const at = sentences.indexOf(quote);
    if (at < 0) return false;
    // A device name used as an adjective (e.g. "access point bracket")
    // identifies the accessory. Match the actual article at the end.
    const subject = r.role === 'drive' ? /\b(?:hard drives?|disks?|hdds?)$/i :
      r.role === 'recorder' ? /\b(?:recorders?|nvrs?)$/i :
      r.role === 'power' ? (/\b(?:ups|battery backup)\b/i.test(quote) ?
        /\b(?:ups|battery backups?)$/i : /\b(?:power strips?|surge (?:strips?|protectors?))$/i) :
      new RegExp('(?:' + anchors[r.role].source + ')$', 'i');
    const context = new Set(spokenMeasures(r.room + ' ' + quote).match(/[a-z0-9]+/g));
    return claims.some(c => c.index > at && (!c.room || same(r.room,c.room)) &&
      c.items.some(item => {
        const part = subject.exec(item);
        if (!part) return false;
        // “the workshop switch” cannot withdraw the office switch. A
        // qualifier has to describe this offer or this room.
        const labels = spokenMeasures(item.slice(0,part.index)).match(/[a-z0-9]+/g) ?? [];
        return labels.every(w => /^(?:all|both|each|of|a|an|the|our|my|their|own|that|those|this|these|new|\d+)$/.test(w) || context.has(w));
      }));
  }
  function withdrawnDirectOrder(quote: string) {
    if (!directOrder.test(quote)) return false;
    const reply = adjacentReply(transcript, sentences, quote);
    if (!reply || !immediateVeto(reply)) return false;
    // Named subjects go through the location and product checks below.
    const bare = spokenTurn(reply).replace(/^[\w .'-]{1,30}:\s*/, '');
    return withdrawnReply(replyText(bare)) ||
      supplyClaim(reply, transcript, true)?.items.some(item => /^(?:it|them|that|those|this|these)$/.test(item));
  }
  const limits = roomLimits(transcript);
  const heldPart = (room: string, part: DraftLine) =>
    (limits.prewire(room) && !passiveWiringPart(part)) || limits.declinedPart(room, part);
  const calculations: string[] = [];
  const bySku = (sku: string) => plan.lines.filter((l) => same(l.sku, sku));
  const has = (sku: string) => bySku(sku).length > 0;
  const quantity = (sku: string) => count(bySku(sku));
  const existing = (pattern: RegExp) => plan.lines.some((l) => pattern.test(l.sku + ' ' + l.name));
  const proofOf = (line?: DraftLine) => evidence.find((e) => e.lineKey === line?.key)?.quote;
  const candidates = new Map<string, DraftLine[]>();
  for (const p of catalog) {
    if (
      !p.productId ||
      !p.sku ||
      !Number.isSafeInteger(p.priceCents) ||
      p.priceCents <= 0 ||
      !Number.isFinite(p.laborHoursPerUnit) ||
      p.laborHoursPerUnit < 0
    )
      continue;
    const id = key(p.sku);
    candidates.set(id, [...(candidates.get(id) ?? []), p]);
  }
  const ceilingModels = new Set(['D85', 'D87', ...catalog.filter(p => audioSpeaker(p) && /\bceiling\b/i.test(p.name) &&
    /^[a-z][\da-z-]*\d[\da-z-]*$/i.test(p.sku) && !/\b(?:pair|pack)\b/i.test(p.name)).map(p => key(p.sku))]);
  const spokenCeiling = (s: string) => (key(s).match(/\b[A-Z][A-Z0-9-]{2,24}\b/g) ?? [])
    .flatMap(m => m.endsWith('S') ? [m, m.slice(0,-1)] : [m]).filter(m => ceilingModels.has(m));
  let serial = 0;
  const add = (sku: string, qty: number, room: string, system: string, proof: string | undefined) => {
    if (inSuppliedRoom(supplied, room)) return;
    if (!proof || !Number.isSafeInteger(qty) || qty < 1 || qty > 999 || plan.lines.length >= 100) {
      ask('Confirm quantity and source for ' + sku + ' in ' + room + '.');
      return;
    }
    const matches = candidates.get(key(sku)) ?? [];
    if (matches.length !== 1) {
      ask('Resolve ' + sku + ' in ' + room + ' against the active priced catalog. No substitute selected.');
      return;
    }
    const p = matches[0];
    if (
      heldPart(room, p) ||
      Object.entries(mapping).some(([role, [id]]) => same(id, sku) && limits.declined(room, role))
    )
      return;
    const found = plan.lines.find((l) => same(l.sku, p.sku) && same(l.room, room));
    if (found) {
      if (found.quantity !== qty) ask('Resolve conflicting quantities for ' + sku + ' in ' + room + '.');
      return;
    }
    let lineKey = 'D' + ++serial;
    while (plan.lines.some((l) => l.key === lineKey)) lineKey = 'D' + ++serial;
    plan.lines.push({ ...p, key: lineKey, quantity: qty, room, system });
    if (!plan.rooms.includes(room)) plan.rooms.push(room);
    evidence.push({ lineKey, quote: proof.slice(0, 400) });
  };

  const grouped = reconcileRadioFloors(input, sentences, transcript);
  if (grouped !== input) {
    ask('Verify the exact access point positions within the agreed coverage areas.');
    for (const extra of input) {
      if (extra.state === 'optional' && !grouped.includes(extra)) options.push(extra.room + ' · spare access point');
    }
  }
  input = grouped;
  const radioRecap = countedRadios(input, sentences);
  const outdoorSite = (room: string) => outside.test(room) && !indoorLocation(room, sentences);
  const replacements = replacementOrder(input, sentences, transcript);
  const access = approvedAccessExtension(input, sentences, plan.prewire ?? []);
  // The single verified ceiling feed is the AP location, not a second data outlet.
  if (access && plan.prewire?.length === 1) plan.prewire[0].room = access.room;
  // A named catalog item and its functional requirement share a single proof
  // and pricing path. Never turn a duplicated suggestion into a second sale.
  for (const line of plan.lines) {
    const ordered = orderedSources.get(line.key);
    const spec = ordered && hardwareFor(line.sku);
    const role = specialtySku(line.sku) ? 'camera' : /^UDM-/i.test(line.sku) ? 'router' :
      spec?.kind==='switch' && spec.feed==='AC' && !roomSwitch(line.sku) ? 'switch' :
      spec?.source.includes('/unifi/wifi/') ? (/\boutdoor\b/i.test(line.name) ? 'outdoorAP' : 'ap') :
      ordered && separateDrive(line) ? 'drive' :
      /^AN-\d{3}-AP-I$/i.test(line.sku) ? 'ap' : /^AN-\d{3}-AP-O$/i.test(line.sku) ? 'outdoorAP' :
      /^WB-800-IPVM-(?:6|12)$/i.test(line.sku) ? 'power' :
      /^UACC-Camera-JB-[WB]$/i.test(line.sku) ? 'junction' :
      (['camera', 'motion', 'contact', 'glass'] as const).find(role => same(mapping[role][0], line.sku));
    if (!role || line.clientSupplied || input.some(r => r.role === role && ((role === 'router' && (!ordered || r.state !== 'existing')) || same(line.room, r.room)))) continue;
    const quote = proofOf(line)?.trim();
    if (!quote || quote.length < 4) continue;
    const cites = sentences.flatMap((s, i) => s.includes(quote) ? [i + 1] : []);
    const products = candidates.get(key(line.sku));
    if (cites.length !== 1 || products?.length !== 1 || products[0].productId !== line.productId) continue;
    const references = ordered?.includes(cites[0]) ? ordered : cites;
    const request: Requirement = { role, state: 'include', room: line.room, quantity: line.quantity, model: line.sku, cites: references };
    if (input.some(r => r.role === role && r.cites.includes(cites[0]) && !verifiedLocation(line.room, quote)) &&
      !allocatedCamera(request, sentences, transcript)) continue;
    input = [...input, request];
  }
  const entry = [...plan.lines, ...installed].some(p => /\b(?:door ?bell|uvc-g6-entry)\b/i.test(p.name + ' ' + p.sku))
    ? undefined : doorbellReplacement(input, sentences);
  const dataSwitch = dataSwitchOrder(input,sentences,transcript,plan,catalog);
  if (dataSwitch?.row) input=input.filter(r=>r!==dataSwitch.row);
  const offers = networkOffers(input, sentences, transcript);
  const approvedGateway = input.flatMap(r => r.role === 'router' && offers.get(r) ? [offers.get(r)!] : [])[0];
  const recovered = recoverOmissions(sentences, input, plan);
  const rows = [...input, ...recovered].flatMap((raw) => {
    if (replacements.alternatives.has(raw) || entry?.superseded.has(raw)) return [];
    let r = raw;
    if (sensitive.test(r.room) || sensitive.test(r.model)) {
      ask('Confirm an invalid location or model for ' + r.role + '.');
      return [];
    }
    // One bad index must not discard independently supported room placements.
    // Exact words are checked against complete source sentences, including any
    // negation outside a quoted fragment. Never accept invented evidence.
    const ids = new Set(r.cites.filter((n) => Number.isInteger(n) && n > 0 && n <= sentences.length));
    const anchor = r.anchor?.trim().replace(/^\[\d+\]\s*/, '');
    if (anchor && anchor.length >= 4) {
      const words = anchor.toLowerCase();
      const matches = sentences.flatMap((s, i) => (s.toLowerCase().includes(words) ? [i + 1] : []));
      if (matches.length === 1) ids.add(matches[0]);
    }
    // A speaker may name the rack location, list its contents, then
    // specify the enclosure. Keep those details with the single order.
    // Preserve all cited constraints and opposing sizes for rackRequest.
    if (r.role === 'rack' && r.state === 'include' && input.filter((a) => a.role === 'rack').length === 1) {
      for (const n of [...ids]) {
        if (!affirmative(sentences[n - 1], 'rack')) continue;
        for (let j = n; j < Math.min(n + 3, sentences.length); j++) {
          const next = sentences[j];
          if (!anchors.rack.test(next) || /\brack[ -]mounted\b/i.test(next) && !/\b(?:rack|enclosure|cabinet)\b(?![ -]mounted)/i.test(next)) continue;
          if (/\b(?:another|second|elsewhere|other room|separate|upstairs|downstairs|in (?:the|a) \w+)\b/i.test(next) &&
              !verifiedLocation(r.room, next)) break;
          ids.add(j + 1);
        }
      }
    }
    if (r.role === 'shadeWire' && (r.state === 'include' || r.state === 'unknown')) {
      // Recover a bounded quantity from a consecutive walkthrough only when
      // an independent cable instruction and one unambiguous opening count
      // agree. Do not combine disjoint groups or select a motor package.
      const shadeCable = sentences.findIndex(
        (c) =>
          /\b(?:run\w*|pull\w*|pre[ -]?wir\w*|wir\w*)\b.{0,42}\b(?:shades?|blinds?|curtains?)\b/i.test(c) &&
          !withheld.test(c) &&
          !/\b(?:if|no|not|maybe|electrician|builder|future only)\b/i.test(c),
      );
      const conflicts = sentences.some(
        (c) =>
          anchors.shadeWire.test(c) &&
          /\b(?:omit|skip|defer|cancel|no (?:new )?(?:shades?|shade wiring)|by others|electrician (?:runs?|pulls?)|not (?:doing|wiring))\b/i.test(
            c,
          ),
      );
      if (
        shadeCable >= 0 &&
        !conflicts &&
        input.filter((a) => a.role === 'shadeWire' && ['include', 'unknown'].includes(a.state)).length === 1
      ) {
        const counts = sentences.flatMap((s, i) => {
          const n = openingAllowance([s]);
          if (!n) return [];
          const nearby = sentences.slice(Math.max(i - 8, 0), i + 1).join(' ');
          return /\b(?:shades?|windows?|curtains?|blinds?|openings?)\b/i.test(nearby) &&
            !/\b(?:camera\w*|access point\w*|speakers?|detectors?)\b/i.test(nearby)
            ? [{ n, index: i + 1 }]
            : [];
        });
        if (counts.length && new Set(counts.map((c) => c.n)).size === 1) {
          ids.add(shadeCable + 1);
          for (const c of counts) ids.add(c.index);
        }
      }
    }
    r = { ...r, cites: [...ids].sort((a, b) => a - b) };
    const citations = r.cites.map((n) => sentences[n - 1]);
    if (!citations.length) {
      ask('Check the source reference for ' + r.role + ' in ' + r.room + '.');
      return [];
    }
    // Reuse only a server-verified point-to-point route, with the same
    // destination, device count and verbatim anchor as this requirement.
    const routes =
      anchor && r.state === 'include' && !r.model && (r.role === 'dataWire' || r.role === 'faceplate')
        ? (plan.prewire?.filter((route) => same(route.room, r.room)) ?? [])
        : [];
    const route = routes.length === 1 ? routes[0] : undefined;
    const routeProof =
      route &&
      route.status === 'new' &&
      !route.provisional &&
      route.locations === 1 &&
      route.access !== 'blocked' &&
      route.evidence.toLowerCase().includes(anchor!.toLowerCase()) &&
      citations.find((s) => s.includes(route.evidence) && anchors.dataWire.test(s) && !withheld.test(s));
    if (
      routeProof &&
      r.role === 'faceplate' &&
      r.quantity === 1 &&
      route?.endpoint === 'data' &&
      route.cablesPerLocation === 2 &&
      /\b(?:one|1|single) (?:wall |face)?plate\b/i.test(routeProof) &&
      !citations.some((s) => /\b(?:rack|wattbox|power strip|managed power)\b/i.test(s))
    )
      return [];
    // Data wall plates belong to the wiring allowance. A request for jacks
    // at a desk is never proof of a display for a rack power unit.
    if (
      r.role === 'faceplate' &&
      !r.model &&
      citations.some((s) =>
        /\b(?:wall ?plates?|face ?plates?|white plates?|two[ -]port plates?|double plates?|blank covers?)\b/i.test(s),
      ) &&
      citations.some((s) => /\b(?:jacks?|cat ?(?:6|six)|data|keystone|low[ -]voltage rings?)\b/i.test(s)) &&
      !citations.some((s) => /\b(?:rack|wattbox|power strip|managed power)\b/i.test(s))
    ) {
      if (r.state === 'include')
        ask('Verify data plates, jack counts and finishes in ' + r.room + ' against the materials allowance.');
      return [];
    }
    const radio = r.state === 'include' && accessPointRole(r.role);
    const outdoor = r.role === 'outdoorAP' || (radio && outdoorSite(r.room));
    let choice = radio
      ? replacements.choices.has(raw) ? replacements.choices.get(raw) : accessPointChoice(citations, r, outdoor, s => positiveClause(radioInstruction(s)), input, sentences, transcript)
      : undefined;
    if (radio && choice === undefined)
      choice = namedRadioOrder(r, sentences, transcript, citations.some(c => affirmative(c, r.role)), input);
    // A statement about coverage is not an order. Require an independent
    // instruction to install at this location plus matching recap totals.
    const installation = radio && radioRecap && r.cites.includes(radioRecap.index + 2)
      ? exteriorPlacement(r, citations, input, transcript, sentences[radioRecap.index+1]) : undefined;
    const separateOrder = installation || radio && !outdoor && radioRecap && citations.some(s => anchors[r.role].test(s) &&
      verifiedLocation(r.room,s) && !orderVeto(s) &&
      /\b(?:install|add|mount|supply|provide|put|place|include|order|(?:going to|will) have)\b/i.test(s));
    const coverageOnly = (s: string) => {
      if (!separateOrder) return false;
      const statement = s.replace(/\b(?:will not|won['’]t|doesn['’]t|can['’]t|not going to) (?:like )?(?:reach|cover|serve|penetrate)\b/i, 'has limited range');
      return statement !== s && positiveClause(statement) && !orderVeto(statement);
    };
    if (radio && (choice === null || (!choice && separateOrder)) && radioRecap && !replacements.choices.has(raw) &&
        (r.cites.includes(radioRecap.index + 1) || (separateOrder && r.cites.includes(radioRecap.index + 2))) &&
        outdoor === (r.role === 'outdoorAP') &&
        (verifiedLocation(r.room, citations.join(' ')) ||
          (r.role === 'outdoorAP' && /\b(?:outdoors?|outside|exterior)\b/i.test(r.room) && r.cites.includes(radioRecap.index + 2))) &&
        !citations.some(c => anchors[r.role].test(c) && !coverageOnly(c) &&
          (!positiveClause(c) || (installation?.order !== c && orderVeto(c)) || /\bwi[ -]?fi (?:7|seven)\b/i.test(c)))) {
      if (installation && !installation.samePlace) {
        if (limits.declined(r.room, r.role) || limits.prewire(r.room)) return [];
        r = { ...r, room: 'Exterior' };
        ask('Verify the outdoor access point mounting position and coverage before installation.');
      }
      choice = { sku: 'AN-' + radioRecap.series + '-AP-' + (outdoor ? 'O' : 'I'), quote: radioRecap.quote };
    }
    const camera = r.state === 'include' && r.role === 'camera' ?
      specialtyCamera(r, sentences, catalog, transcript, input.filter(item => item.role === 'camera').map(item => item.room)) : undefined;
    // A walkthrough often names the device just once and continues with
    // "one in the hall and one in the bedroom". Bind the short continuation
    // only inside the same topic, never across a trade or device change.
    if (
      choice === undefined &&
      !camera &&
      !citations.some((c) => anchors[r.role].test(c)) &&
      ['smoke', 'motion', 'ap', 'outdoorAP', 'camera', 'shadeWire'].includes(r.role)
    ) {
      const stop =
        /\b(?:smokes?|cameras?|access points?|doorbells?|routers?|motion sensors?|shades?|speakers?|thermostats?|electrician|existing|reuse|contractor|owner supplied)\b/i;
      const location =
        /\b(?:one|another|two|each|there|here|hallway|bedroom|floor|basement|kitchen|upstairs|downstairs|windows?)\b/i;
      for (const n of r.cites) {
        if (!location.test(sentences[n - 1]) || withheld.test(sentences[n - 1])) continue;
        const prior = sentences
          .slice(Math.max(0, n - 10), n - 1)
          .reverse()
          .find((c) => stop.test(c) || anchors[r.role].test(c));
        if (prior && anchors[r.role].test(prior) && !withheld.test(prior)) {
          citations.unshift(prior);
          ask('Verify the continuing ' + r.role + ' placement in ' + r.room + ' against the marked plan.');
          break;
        }
      }
    }
    const extension = access?.ap === raw && choice === undefined ? access : undefined;
    const asserted = citations.filter((c) => affirmative(c, r.role) ||
      (r.role === 'ceilingSpeaker' && spokenCeiling(c).length && positiveClause(c) && !c.includes('?')));
    if (r.role === 'router' && approvedGateway && citations.includes(approvedGateway)) asserted.push(approvedGateway);
    if (r.role === 'drive' && r.quantity === 1 && !asserted.length) {
      const sizes = driveCapacities(citations.join(' '));
      const confirmed = sizes.length === 1 && (confirmedDisk(r, sentences, transcript) ||
        (!storageVeto(transcript) && driveOrder(r, sizes[0], sentences, transcript)));
      if (confirmed) asserted.push(confirmed);
    }
    if (r.role==='tiltMount' && r.quantity===1 && !asserted.length) {
      // Subsequent access to a display can be the reason for a mount
      // being ordered now. Require the buyer's own purchase instruction.
      const [mount,other] = candidates.get(key(mapping.tiltMount[0])) ?? [];
      const agreed = mount && !other && citations.find(s => {
        const offer = /(?:^|: )(?:i|we)(?:'d| would| can) (?:use|add|put in|install) (?:the |a )?(.+?) so (?:we|i|you) can (?:get|reach|access)\b.+\blater[.!]?$/i.exec(s);
        const brand = mount.manufacturer.toLowerCase();
        const words = (name:string) => name.toLowerCase().replace(/\b(?:tv|mount)\b/g,'').split(/\s+/).filter(Boolean).sort().join(' ');
        return offer && /^[a-z0-9 -]+$/.test(brand) && words(offer[1])===words(mount.name) &&
          !orderVeto(s.replace(/later[.!]?$/i,'')) && !withdrawnPurchase(mount,[s],r.room,sentences,transcript) &&
          acceptedOffer(r,sentences,transcript,s,new RegExp('^(?:the|that) (?:'+brand+'|tilt mount|tilt bracket)$'));
      });
      if (agreed) asserted.push(agreed);
    }
    if (camera) asserted.push(camera.quote);
    if (extension) asserted.push(extension.quote);
    if (choice) asserted.push(choice.quote);
    if (
      routeProof &&
      r.role === 'dataWire' &&
      route?.endpoint === 'ap' &&
      r.quantity === 1 &&
      route.cablesPerLocation === r.quantity &&
      /\bcould (?:run|pull)\b/i.test(routeProof) &&
      positiveClause(routeProof.replace(/\bcould\b/i, '')) &&
      citations.some(
        (s) =>
          s !== routeProof &&
          positiveClause(s) &&
          verifiedLocation(r.room, s) &&
          /\b(?:finish\w*|terminat\w*)\b.{0,18}\bboth ends\b/i.test(s),
      )
    )
      asserted.push(routeProof);
    const replacement = entry?.order === raw ? entry.proof : undefined;
    if (replacement) asserted.push(replacement);
    const rackOrder = settledRackOrder(r,sentences);
    const confirmedSwitch = rackOrder?.quote ?? (r.role === 'switch' ? offers.get(raw) : undefined);
    if (confirmedSwitch) asserted.push(confirmedSwitch);
    const targetSwitch = confirmedSwitch && switchSubject(r.room, confirmedSwitch);
    const mountOffer = confirmedCameraBox(r, input, sentences, transcript);
    const powerOrder = r.role === 'power' && r.state === 'include';
    const namedPower = powerOrder ? namedRackPower(r, input, sentences, transcript) : undefined;
    const backup = powerOrder && namedPower === undefined ? rackBackupOrder(r,sentences,transcript,input) : undefined;
    const localPower = powerOrder && namedPower === undefined && backup === undefined
      ? roomPowerOrder(r, citations, sentences, transcript, catalog, input) : undefined;
    let quote =
      mountOffer?.quote ??
      namedPower?.quote ??
      localPower?.quote ??
      backup ??
      confirmedSwitch ??
      replacement ??
      camera?.quote ??
      choice?.quote ??
      extension?.quote ??
      (r.role === 'power' && r.state === 'existing'
        ? citations.find(c => /\b(?:power strips?|surge strips?|ups|battery (?:unit|backups?))\b/i.test(c)) : undefined) ??
      (r.role === 'router' ? offers.get(raw) ?? asserted.find(c => orderGateway.test(c) && !installedGateway.test(c)) : undefined) ??
      (r.role === 'rack' ? asserted.find((c) => rackRequest(c, '')?.sku) : undefined) ??
      asserted.find((c) => anchor && c.toLowerCase().includes(anchor.toLowerCase())) ??
      asserted[0] ??
      citations.find((c) => anchors[r.role].test(c) || (r.role === 'ceilingSpeaker' &&
        (r.state === 'exclude' || r.state === 'optional') && /\boverhead (?:positions?|locations?|channels?)\b/i.test(c)));
    if (!quote) {
      if (r.state === 'include') ask('Confirm ' + r.role + ' in ' + r.room + ' against the consultation.');
      // An unverified exclusion is still a hold on a default accessory.
      return [{ ...r, state: 'unknown' as const, quote: citations[0], text: citations.join(' ') }];
    }
    let text = citations.join(' ');
    // A client can own bulk stock at the panel without having an
    // installed feed there. Keep separately evidenced live or previously
    // pulled cable, including a mixed inventory and reuse discussion.
    if (
      r.role === 'dataWire' &&
      r.state === 'existing' &&
      r.quantity === null &&
      /^(?:[^:]{1,30}:\s*)?(?:(?:solid|copper|bulk|plenum|riser|outdoor|shielded|unshielded|utp) )*cat(?:egory)?[ -]?(?:six|[5-8][ea]?)(?: (?:cable|wire|utp))?[.!]?$/i.test(quote.trim()) &&
      /\b(?:box(?:es)?|cartons?|rolls?|spools?|reels?)\b/i.test(text) &&
      /\b(?:bought|purchased|ordered|got|providing|suppl(?:y|ied|ying)|use your)\b/i.test(text) &&
      !/\b(?:existing|installed|pre[ -]?wired|wired|already (?:there|in place|run|pulled)|connected|reuse|keep|live|terminated|working|tested|jacks?|outlets?|drops?|patch(?:ed)?|spare (?:line|wire|feed|cable))\b/i.test(text)
    )
      return [];
    // An extractor may cite only the initial purchase. A later, explicit
    // cancellation is independent of the chosen excerpt and preserves wiring.
    if (
      r.state === 'include' &&
      !['dataWire', 'shadeWire'].includes(r.role) &&
      (limits.prewire(r.room) ||
        limits.declined(r.room, r.role) ||
        withdrawnDirectOrder(quote) ||
        (radio && withdrawnAccessPoint(transcript, r.room, outdoor, choice?.sku, quote)))
    )
      return [{ ...r, quote, text, state: 'exclude' as const }];
    if (r.role === 'shadeWire' && ['include', 'unknown'].includes(r.state)) {
      // Separate an explicit request for wiring from a pending fabric,
      // motor or opening selection. Use only the low end of a spoken range.
      const cable = sentences.find(
        (c) =>
          /\b(?:run\w*|pull\w*|pre[ -]?wir\w*|wir\w*)\b.{0,42}\b(?:shades?|blinds?|curtains?)\b/i.test(c) &&
          !withheld.test(c) &&
          !/\b(?:if|no|not|maybe|electrician|builder|future only)\b/i.test(c),
      );
      const count = openingAllowance([...new Set(r.cites)].sort((a, b) => a - b).map((n) => sentences[n - 1]));
      if (
        cable &&
        count &&
        !/\b(?:by others|reuse|existing|builder|electrician|owner|optional|defer\w*)\b/i.test(text)
      ) {
        if (r.quantity && Math.abs(r.quantity - count) > 1) {
          ask('Resolve conflicting counts for shade openings in ' + r.room + '.');
        } else {
          r = { ...r, state: 'include', quantity: count };
          citations.push(cable);
          text = citations.join(' ');
          ask('Provisional shade wiring for ' + count + ' openings. Confirm the final count and who supplies wiring.');
        }
      }
    }
    if (r.state === 'optional') options.push(r.room + ' · ' + r.role);
    if (r.state === 'unknown') ask('Confirm responsibility and quantity for ' + r.role + ' in ' + r.room + '.');
    if (r.state === 'existing' || r.state === 'others')
      plan.openQuestions.push(
        'Verify existing or separately supplied ' +
          r.role +
          ' in ' +
          r.room +
          ' and any contracted installation labor.',
      );
    const held = (message: string) => {
      ask(message);
      return [{ ...r, quote, text, state: 'unknown' as const }];
    };
    if (r.state === 'include' && !['dataWire', 'shadeWire'].includes(r.role) &&
        (inSuppliedRoom(supplied, r.room) || handedOff(r, quote)))
      return [{ ...r, quote, text, state: 'others' as const }];
    if (r.state === 'include') {
      if (mountOffer) return [{ ...r, quote, text, model: mountOffer.sku }];
      if (namedPower !== undefined) {
        const [part, other] = namedPower ? catalog.filter(p => hardwareFor(p.sku) === namedPower.selected) : [];
        if (!part || other || !/^(?:UniFi|Ubiquiti)$/i.test(part.manufacturer))
          return held('Confirm the selected rack power equipment before pricing.');
        return [{ ...r, quote, text, model: part.sku }];
      }
      if (localPower !== undefined) {
        if (!localPower || !positiveClause(quote)) return held('Verify the room power model, outlet count and order in ' + r.room + '.');
        return [{ ...r, quote, text, model: localPower.sku }];
      }
      if (backup !== undefined) {
        if (!backup || input.some(t => t !== raw && t.role === 'power' && t.state === 'include' &&
          !namedRackPower(t, input, sentences, transcript)?.selected))
          return held('Confirm the battery backup model and rack before pricing.');
        return [{ ...r, quote, text, model:rackBackup }];
      }
      if (r.role === 'switch' && switchReversal(r.room, quote, transcript))
        return held('Confirm the revised switch request in ' + r.room + ' before pricing.');
      if (!rackOrder && offers.get(raw) === null) return held('Confirm the proposed ' + r.role + ' in ' + r.room + ' before pricing.');
      if (r.role === 'doorbell' && !replacement) {
        if (input.some(o => o.role === 'doorbell' && o.state === 'existing') && !verifiedLocation(r.room, text))
          return held('Verify the new doorbell location independently of the existing one.');
        if (tentativeDoorbell(citations, asserted))
          return held('Confirm the doorbell order and recording platform at ' + r.room + ' before pricing.');
      }
      if (camera === null)
        return held('Confirm the requested camera model, view and connection in ' + r.room + '. No standard substitution.');
      if (r.role === 'rack' && citations.some(c => anchors.rack.test(c) && withheld.test(c)))
        return held('Resolve conditional or excluded rack in ' + r.room + '.');
      if (radio && citations.some(s => anchors[r.role].test(s) &&
          /\b(?:is|are|was|were) (?:already )?(?:mine|ours|theirs)\b/i.test(s)))
        return held('Confirm ownership of the access point in ' + r.room + ' before ordering.');
      if (choice) {
        const products = candidates.get(key(choice.sku));
        if (products?.length === 1) {
          if (withdrawnPurchase(products[0], citations, r.room, sentences))
            return held('Confirm the access point order after a change of instructions in ' + r.room + '.');
          if (r.model && matchesDesignation(r.model, products[0], choice.quote)) r = { ...r, model: '' };
        }
      }
      if (choice === null || (choice && r.model && !same(choice.sku, r.model)))
        return held('Verify the access point model, rating and placement in ' + r.room + ' before pricing.');
      // The reader can return a plain product description in the SKU
      // field. Validate it against BOTH the cited words and the one item
      // the normal purchasing rules would select. Never use a partial name
      // to pick a different size, family, capacity, or unpriced product.
      if (r.model && !choice && !camera && asserted.length && !candidates.has(key(r.model))) {
        const speaker = asserted.flatMap(spokenCeiling);
        const fixed = r.role === 'switch' ? switchRequest(text, '') :
          r.role === 'rack' ? rackRequest(text, '')?.sku :
          r.role === 'drive' ? spokenDrive(text) :
          r.role === 'router' ? dreamMachine(text, citations, null, approvedGateway) ?? mapping.router[0] :
          r.role === 'ceilingSpeaker' && new Set(speaker).size === 1 ? speaker[0] :
          ['ap','outdoorAP','tiltMount','recorder','doorbell'].includes(r.role) ? mapping[r.role as keyof typeof mapping][0] :
          null;
        const product = fixed && candidates.get(key(fixed));
        if (product && product.length === 1 && !withdrawnPurchase(product[0], asserted, r.room, sentences) &&
            matchesDesignation(r.model, product[0], asserted.join(' '))) {
          r = { ...r, model: '' };
        }
      }
      // The branded rack panel and the managed power display are
      // functional names. They are not standalone model choices. Keep
      // the requirement on the rack so its parent and count still govern.
      if (r.model && (r.role === 'faceplate' || r.role === 'customPanel') && asserted.length) {
        const descriptor = r.role === 'faceplate' ? /\b(?:wattbox|front|restart|display|face ?plate|rack|panel)\b/gi :
          /\b(?:protech|service|custom|rack|panel|branded|blank|one|unit|1u)\b/gi;
        const words = r.model.toLowerCase().match(descriptor);
        // A matching front panel follows the managed strip. The
        // strip's series number identifies the parent, not a panel SKU.
        if (r.role === 'faceplate' && same(r.model, mapping.faceplate[0]) &&
            citedPowerDisplay(quote, r.room)) r = { ...r, model: '' };
        else if (r.role === 'faceplate' && /\bmatching\b/i.test(quote) &&
            citations.some(s => affirmative(s, 'power') && verifiedLocation(r.room, s) && managedPower(s, '', 0) &&
              normalize(s).includes(normalize(r.model)))) r = { ...r, model: '' };
        else if (words?.length && !r.model.replace(descriptor,'').trim() &&
            words.every(w => quote!.toLowerCase().includes(w)) &&
            (r.role === 'faceplate' ? /\bwattbox\b/i.test(quote) : /\b(?:custom|branded|protech)\b/i.test(quote)))
          r = { ...r, model: '' };
      }
      const panel = r.role === 'alarm' ? namedPanel(r, citations, sentences) : undefined;
      if (panel === null || (panel && candidates.get(key(panel.sku))?.length !== 1))
        return held('Confirm the exact alarm panel and available version before pricing.');
      if (panel) {
        quote = panel.quote;
        r = { ...r, model: '' };
      }
      let verifiedCount = false;
      // Descriptive labels and actual SKUs share the same evidence check.
      // Resolve the order first, then let the regular assembly select it.
      if (r.model && !camera && !choice && ['power', 'camera', 'motion', 'contact', 'glass', 'alarm', 'keypad', 'cellular', 'junction'].includes(r.role) &&
          !(r.role === 'camera' && namesProTurret(text))) {
        const sku = r.role === 'power' ? managedPower(text, '', 0) :
          r.role === 'junction' ? junctionSku(text) : mapping[r.role as keyof typeof mapping][0];
        const parts = sku && candidates.get(key(sku));
        if (!sku || !parts || parts.length !== 1) return held('Verify the requested ' + r.role + ' in ' + r.room + '.');
        if (!same(sku, r.model) || !normalize(quote).includes(normalize(sku))) {
          const order = standardOrder(r, parts[0], asserted, sentences);
          if (!order) return held('Verify the requested ' + r.role + ' model, quantity and location in ' + r.room + '.');
          quote = order.quote;
          if (!citations.includes(order.quote)) {
            r = { ...r, cites:[...r.cites, sentences.indexOf(quote) + 1] };
            text += ' ' + quote;
          }
          verifiedCount = true;
          r = { ...r, quantity: order.quantity, model: '' };
        }
      }
      if (r.role !== 'drive' && singular.has(r.role) && (r.quantity ?? 1) > 1)
        return held('Design multiple ' + r.role + ' units separately before pricing.');
      if (
        r.model &&
        ['power', 'junction', 'drive', 'switch', 'rack', 'faceplate', 'customPanel'].includes(r.role) &&
        (!designSkus.some((k) => same(k, r.model)) ||
          (r.role === 'drive' && !retentionSkus.some((k) => same(k, r.model))) ||
          (r.role === 'junction' && !/^UACC-Camera-JB-[WB]$/i.test(r.model)) ||
          (r.role === 'switch' && hardwareFor(r.model)?.kind !== 'switch') ||
          (r.role === 'rack' && !/^(?:0E-WMR|SR-WM|SR-FS-SYSTEM-)/i.test(r.model)) ||
          (r.role === 'power' && !/^WB-800-IPVM-(6|12)$/i.test(r.model)) ||
          (r.role === 'faceplate' && !same(mapping.faceplate[0], r.model)) ||
          (r.role === 'customPanel' && !same(mapping.customPanel[0], r.model)))
      )
        return held('Verify the specified ' + r.role + ' model before selecting any standard parts.');
      if (!asserted.length && !citations.some((c) => affirmative(c, r.role)))
        return held('Resolve conditional or excluded ' + r.role + ' in ' + r.room + '.');
      // An affirmed generic mention does not authorize an explicitly
      // tentative, supplied or declined item elsewhere in the same row.
      const anchored = anchor && citations.find((c) => c.toLowerCase().includes(anchor.toLowerCase()));
      if (
        anchored &&
        !rackOrder &&
        !(targetSwitch && switchSubject(r.room, anchored, true) === targetSwitch) &&
        anchored !== extension?.retained &&
        anchored !== camera?.acceptedOffer &&
        !(choice && choice.quote === radioRecap?.quote && coverageOnly(anchored)) &&
        anchors[r.role].test(anchored) &&
        !affirmative(anchored, r.role) &&
        !asserted.some((c) => c.toLowerCase().includes(anchor!.toLowerCase()))
      )
        return held('Resolve conditional or excluded ' + r.role + ' in ' + r.room + '.');
      if (!r.quantity && !singular.has(r.role) && r.role !== 'dataWire')
        return held('Count ' + r.role + ' in ' + r.room + ' before pricing.');
      // The reader may return a SKU for a spoken product name. If our
      // own resolver independently reaches the same SKU, use the ordinary
      // spoken-order path. Never use a default as proof of a model.
      if (r.model && !camera && !normalize(text).includes(normalize(r.model)) &&
          !(r.role === 'camera' && proTurretModel(r.model) && namesProTurret(text))) {
        const resolved = choice?.sku ??
          (r.role === 'router' ? namedRouter(text, r.room, sentences.slice(r.cites[0])) ?? dreamMachine(text, citations, null, approvedGateway) :
           r.role === 'drive' ? spokenDrive(text) :
           r.role === 'switch' ? (roomSwitch(r.model) && smallSwitch.test(text) ? r.model : switchRequest(text, '')) :
           r.role === 'rack' ? rackRequest(text, '')?.sku : null);
        const alias = (r.role === 'router' || r.role === 'switch') && resolved && hardwareFor(resolved);
        if (!resolved || (!same(resolved, r.model) && (!alias || alias !== hardwareFor(r.model))))
          return held('Verify requested model for ' + r.role + ' in ' + r.room + '.');
        r = { ...r, model: '' };
      }
      if (panel) r = { ...r, model: panel.sku };
      if (camera) r = { ...r, model: camera.sku };
      if (choice) r = { ...r, model: choice.sku };
      if (extension)
        ask('Confirm the standard indoor access point for ' + r.room + ' matches the installed network before ordering.');
      if (r.role === 'ceilingSpeaker') {
        const cited = [...new Set(asserted.flatMap(spokenCeiling))];
        // A stated model without a priced match is never a request
        // for the default speaker, even if the reader omitted the code.
        const codes = text.match(/\b[a-z][a-z-]{0,8}\d{2,4}[a-z]?s?(?= (?:ceiling |in[ -]ceiling )?(?:speakers?|loudspeakers?)\b)/gi);
        if (codes?.some(m => !spokenCeiling(m).length))
          return held('Verify the specified speaker against the priced catalog in ' + r.room + '.');
        if (cited.length > 1 || (r.model && ceilingModels.has(key(r.model)) && cited[0] !== key(r.model)))
          return held('Resolve the specified speaker and count in ' + r.room + '.');
        if (cited.length === 1) {
          const sku = cited[0];
          const product = candidates.get(sku);
          const single = input.filter(other => other.role === 'ceilingSpeaker' && other.state === 'include').length === 1;
          const order = product?.length === 1 && asserted.find(s =>
            spokenCeiling(s).includes(sku) && (matchesSpeakerOrder(s, product[0], r.quantity, r.room, single) ||
              (single && acceptedSpeakerCount(r, sku, s, sentences, transcript))));
          const pos = order ? transcript.indexOf(order) : -1;
          const after = order && pos>=0 ? transcript.slice(pos+order.length).trim().split(/\r?\n|(?<=[.!?])\s+/) : [];
          if (!order || pos<0 || pos!==transcript.lastIndexOf(order) || product?.length!==1 ||
              withdrawnPurchase(product[0],[order],r.room,sentences) || immediateVeto(after[0]) ||
              after.some(s => spokenCeiling(s).includes(sku) && orderVeto(s)))
            return held('Confirm the named speaker purchase and its location in ' + r.room + '.');
          quote = order;
          r = { ...r, model:sku };
        }
      }
      if (!verifiedCount && (r.quantity ?? 1) > 1) {
        const words = 'zero one two three four five six seven eight nine ten eleven twelve'.split(' ');
        const n = r.quantity!;
        const counts = (choice ? withoutAccessPointModels(text) : text)
          .replace(
            /\b(?:cat(?:egory)?|wi[ -]?fi|floor|level|model|generation|version|series|class|room|phase|zone|input|channel|port)[ -]?(?:\d+|five|six|seven|eight)\b/gi,
            '',
          )
          .replace(
            /\b(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)[ -]+(?:feet|ft|inches|hours?|ports?|rooms?|bedrooms?|floors?|stories|volts?|watts?|terabytes?|tb|mbps|gbps|levels?)\b/gi,
            '',
          );
        const explicit = new RegExp('\\b(?:' + n + '|' + (words[n] ?? n) + ')\\b', 'i').test(counts);
        if (choice && !explicit) return held('Verify the number of access points in ' + r.room + '.');
        const enumerated = (text.match(new RegExp(anchors[r.role].source, 'ig')) ?? []).length >= n;
        if (!explicit && !enumerated && n > 1) {
          if (citations.length < n || n > 12 || /\b(?:only one|just one)\b/i.test(text))
            return held('Verify ungrounded count for ' + r.role + ' in ' + r.room + '.');
          ask('Check the inferred count of ' + n + ' for ' + r.role + ' in ' + r.room + '.');
        }
      }
    }
    return [{ ...r, quote, text }];
  });
  const applies = (r: Requirement, room?: string) =>
    !room || same(room, r.room) || /^(whole home|whole house|project|all|site)$/i.test(r.room);
  // A separate camera contractor's private switch can be tagged "whole
  // house". It does not supply a second, explicitly requested LAN switch.
  // Never use this distinction to infer a switch from a generic network job.
  const separateVideoSwitch = (held: (typeof rows)[number], room?: string) =>
    held.role === 'switch' &&
    held.state === 'others' &&
    !!room &&
    !same(held.room, room) &&
    /\b(?:cameras?|surveillance|CCTV)\b/i.test(held.text) &&
    /\b(?:their own|separate(?:ly)?)\b/i.test(held.text) &&
    /\b(?:recorder|NVR)\b.{0,22}\bswitch\b/i.test(held.text) &&
    !/\b(?:all switches|entire network|whole (?:house|home) network|our network|our switch|both switches)\b/i.test(
      held.text,
    ) &&
    rows.some(
      (r) =>
        r.role === 'switch' &&
        r.state === 'include' &&
        same(r.room, room) &&
        verifiedLocation(room, r.text) &&
        /\b(?:our (?:stuff|devices|network|equipment)|home network|main network|house network)\b/i.test(r.text) &&
        /\b(?:araknis|unifi|ubiquiti)\b/i.test(r.text) &&
        /\bpoe\b/i.test(r.text) &&
        r.cites.some((n) => {
          const s = sentences[n - 1];
          return (
            affirmative(s, 'switch') &&
            !s.includes('?') &&
            /\b(?:install|add|include|supply|provide|do|use|quote)\b/i.test(s) &&
            !/\b(?:if|might|consider|security|cameras?|surveillance|builder|others)\b/i.test(s)
          );
        }),
    );
  // A separate future expansion can coexist with a named order today.
  // Both the explicit count and the distinction from the deferred units
  // must be in the conversation. An ordinary reversal still wins.
  const futureExpansion = (held: (typeof rows)[number], room?: string) =>
    held.role === 'ceilingSpeaker' && !!room && same(held.room, room) &&
    ['exclude','optional'].includes(held.state) &&
    /\b(?:other|extra|additional|remaining|more)\b/i.test(held.text) &&
    /\b(?:next (?:year|phase)|another (?:year|phase)|future|later)\b/i.test(held.text) &&
    !/\b(?:cancel|scratch|remove|replace|instead|all|either|only|these|those|don't|not|no)\b/i.test(held.text) &&
    rows.some(r => r.role === held.role && r.state === 'include' && same(r.room, room) && r.quantity &&
      ceilingModels.has(key(r.model)) && r.cites.some(n => {
        const s = sentences[n-1];
        return !held.cites.includes(n) && positiveClause(s) && !/\?|\b(?:if|or|unless|own|keep)\b/i.test(s) &&
          spokenCeiling(s).includes(key(r.model)) &&
          new RegExp('\\b(?:get|order|include|add|buy|install|supply|provide) (?:the )?(?:'+r.quantity+(r.quantity===2?'|both':'')+')\\b','i').test(spokenMeasures(s));
      }));
  const fresh = rows.filter(r => r.state === 'include' && r.role === 'switch' &&
    settledRackOrder(r,sentences)?.quote === r.quote && ![...plan.lines,...installed].some(l => l.clientSupplied &&
      same(l.room,r.room) && hardwareFor(l.sku)?.kind === 'switch'));
  const blocked = (role: Role, room?: string) =>
    rows.some(
      (r) =>
        r.role === role &&
        r.state !== 'include' &&
        applies(r, room) &&
        !separateVideoSwitch(r, room) &&
        !(role === 'switch' && room && same(r.room,room) && fresh.some(o => priorSwitchInventory(r,o,sentences))) &&
        !priorRadioInventory(r, rows, room, sentences, catalog) &&
        !separatePower(r, rows, room) &&
        !futureExpansion(r, room) &&
        !separateCameraPosition(r, rows, room, sentences, transcript) &&
        !separateBackupDrive(r, rows, room, sentences),
    );
  const platform = (roles: Role[], pattern: RegExp) =>
    rows.some(
      (r) => roles.includes(r.role) && ['existing', 'include', 'unknown'].includes(r.state) && pattern.test(r.text),
    );
  const alarmRoles: Role[] = ['alarm', 'keypad', 'cellular', 'smoke', 'motion', 'contact', 'glass'];
  const alarmConflict = platform(alarmRoles, notStandard.alarm) && !(
    rows.some(r => r.role === 'alarm' && r.state === 'include' && /\b(?:honeywell|resideo)\b/i.test(r.text)) &&
    !rows.some(r => alarmRoles.includes(r.role) && notStandard.alarm.test(r.text) &&
      (r.state === 'existing' || /\b(?:qolsys|dsc|simplisafe|adt|vivint)\b/i.test(r.text))) &&
    choseStandardAlarm(sentences)
  );
  const scopeOnly = wiringOnly(sentences);
  // A wired detector that stays in place and a separately requested,
  // monitored detector may occupy the same room. Neither replaces the other.
  const supplemental = (r: (typeof rows)[number]) => {
    if (r.role !== 'smoke' || !r.quantity || !verifiedLocation(r.room, r.text)) return false;
    if (!/\b(?:monitored|supplemental|alarm panel|talks? to (?:our|the) alarm)\b/i.test(r.text)) {
      // A direct continuation may establish the panel link only. Keep the
      // request, placement, count and distinction on the original citations.
      const request =
        /^(?:[\w .'-]{1,30}:\s*)?(?:(?:can|would) you )?(?:please )?(?:show|quote|include|add|install) (?:me |us )?(?:(?:those|these) two|(?:that|this|the second) one|(?:(?:one|an?|the|new|additional|second|combination|smoke) ){0,4}detector)\b/i;
      if (r.quantity !== 1 || !r.cites.some((n) => request.test(sentences[n - 1]))) return false;
      const panelFollowup = (n: number) => {
        const device = sentences[n - 1];
        const next = sentences[n] ?? '';
        if (
          device !== r.quote ||
          !affirmative(device, 'smoke') ||
          !/\bdetector\b/i.test(device) ||
          /\?|\b(?:if|example|motion|contact|leak|flood|camera|doorbell|i have|own\w*|already|bought|purchased)\b/i.test(
            device,
          ) ||
          !/^(?:it|(?:that|this) (?:one|detector)) (?:talks|reports|connects) to (?:our|the) alarm panel[.!]?$/i.test(
            next,
          )
        )
          return false;
        // Redacted sentences must not create adjacency.
        const at = transcript.indexOf(device);
        if (
          at < 0 ||
          at !== transcript.lastIndexOf(device) ||
          !transcript
            .slice(at + device.length)
            .trimStart()
            .startsWith(next)
        )
          return false;
        const context = [sentences[n - 2], r.text, sentences[n + 1], sentences[Math.max(...r.cites)]].join(' ');
        return (
          !withheld.test(context) &&
          !/\b(?:(?:other|another|previous|different|second) (?:property|site|home|house|job)|neighbor)\b/i.test(
            context,
          ) &&
          !/\b(?:suppl(?:y|ies|ied|ying)|provided by|only if|unless|maybe|later|not|declin\w*|cancel|omit|hold off|leave out|never mind|scratch that)\b/i.test(
            context,
          )
        );
      };
      if (!r.cites.some(panelFollowup)) return false;
    }
    const other = rows.filter(t => t.role===r.role && t.state!=='include' && applies(t,r.room));
    if (!other.length || !other.every(t => same(r.room,t.room) && t.state === 'existing' &&
        /\b(?:interconnected|wired together|electrician|hard[ -]?wired)\b/i.test(t.text))) return false;
    const both = r.text + ' ' + other.map(o => o.text).join(' ');
    if (!/\b(?:separate|second|additional|alongside|in addition|different (?:jobs|functions)|supplemental)\b/i.test(both) ||
        !/\b(?:install|add|include|quote|show|putting|we'll put)\b/i.test(r.text)) return false;
    ask('Verify separate monitoring coverage and final placement in '+r.room+'. Retain the existing wired detectors.');
    return true;
  };
  // An installed controller and a purchase of a different, named variant
  // are distinct even when both live in one rack. Keep every other hold.
  const gatewayUpgrade = (r: (typeof rows)[number]) => {
    if (r.role !== 'router' || r.quantity !== 1) return false;
    const others = rows.filter(t => t.role === r.role && t !== r);
    const old = others[0];
    if (others.length !== 1 || old.quantity !== 1 || !same(old.room, r.room)) return false;
    if (old.state === 'exclude') {
      const part = rackPurchase(r,r.quote);
      const alternative = gatewayVariant(old.text);
      const rejected = alternative && hardwareFor(alternative);
      if (!part || !rejected || part === rejected || (old.model && hardwareFor(old.model) !== rejected)) return false;
      return old.cites.some(n => rejectedGateway(sentences[n-1]) === rejected);
    }
    if (old.state !== 'existing' ||
        !installedGateway.test(old.text) || /\b(?:keep|retain|reuse|supplied|provided|instead|if|unless|maybe)\b/i.test(old.text)) return false;
    const installed = gatewayVariant(old.text);
    const ordered = dreamMachine(r.text, r.cites.map(n => sentences[n - 1]), null);
    return !!installed && !!ordered && !same(installed, ordered) &&
      old.cites.some(n => {
        const source = sentences[n - 1];
        return installedGateway.test(source) && gatewayVariant(source) === installed &&
          !/\?|\b(?:or|no|not|don't|could|may|might|unsure|unknown|possibly)\b/i.test(source);
      });
  };
  const approved = rows.filter(
    (r) =>
      r.state === 'include' &&
      (!blocked(r.role, r.room) || supplemental(r) || gatewayUpgrade(r)) &&
      (!scopeOnly || r.role === 'shadeWire' || r.role === 'dataWire'),
  );
  const isRoomPower = (r: Requirement) => r.role === 'power' && roomPowerSkus.includes(r.model);
  const selected = approved.filter(r => !isRoomPower(r));
  const protectors = approved.filter(isRoomPower);
  for (const row of recovered) {
    if (selected.some((r) => r.role === row.role && r.room === row.room))
      ask(
        'Verify the separately requested ' +
          (row.role === 'outdoorAP' ? 'outdoor access point' : row.role) +
          ' quantity and placement against the consultation.',
      );
  }
  const find = (role: Role) => selected.find((r) => r.role === role);
  // A request in this room already passed its local and site-wide holds.
  // Without a positive request retain every hold on an inferred accessory.
  const heldElsewhere = (role: Role, target?: string) =>
    blocked(role, find(role) ? (target ?? find(role)?.room) : undefined);
  const full = !!find('network') && !scopeOnly;
  const rack = scopeOnly ? undefined : find('rack');
  const rackRoom =
    rack?.room ??
    find('power')?.room ??
    find('router')?.room ??
    find('recorder')?.room ??
    rows.find((r) => r.role === 'rack' && r.state === 'existing')?.room ??
    plan.lines.find((l) => /rack/i.test(l.room))?.room ??
    'Equipment Location';

  const existingRack = rows.find((r) => r.role === 'rack' && r.state === 'existing' && same(r.room, rackRoom));
  const laborOnly = supplied.global;
  const before = plan.lines.length;
  plan.lines = plan.lines.filter(
    (l) =>
      (!inSuppliedRoom(supplied, l.room) || (l.priceCents === 0 && !laborOnly)) &&
      (!scopeOnly || passiveWiringPart(l)) &&
      !heldPart(l.room, l),
  );
  if (before !== plan.lines.length) {
    plan.rooms = [...new Set(plan.lines.map((l) => l.room))];
    if (laborOnly || scopeOnly) ask('Reconcile materials separately for labor-only or prewire-only work.');
  }
  if (laborOnly) {
    evidence.splice(0);
    return;
  }
  // A site-wide camera count is a recap, not an additional location.
  // Debit only verified room orders of the same type from an explicit total.
  // Doorbells are distinct, and unnamed positions stay at the quoted scope.
  const recaps = selected.filter(r =>
    r.role === 'camera' && /^(?:site|project|whole (?:home|house)|all)$/i.test(r.room) &&
    /\b(?:total of|in total|altogether|in all)\b/i.test(r.quote) &&
    /\b(?:install|provide|include|supply|quote|order|we want)\b/i.test(r.quote) &&
    !/\?|\b(?:including|door ?bell|think|probably|or|if|already|reuse|additional|more)\b/i.test(r.quote));
  if (recaps.length === 1) {
    const total = recaps[0];
    const words = 'zero one two three four five six seven eight nine ten eleven twelve'.split(' ');
    const qty = total.quote.match(/\b(\d+|\w+) (?:new |wired |security |ip |poe )*cameras\b/i)?.[1]?.toLowerCase();
    const placed = selected.filter(r => r.role === 'camera' && r !== total);
    if (qty && total.quantity === (Number(qty) || words.indexOf(qty)) && placed.length &&
        placed.every(r => same(r.model, total.model) && verifiedLocation(r.room, r.text)) &&
        new Set(placed.map(r => key(r.room))).size === placed.length) {
      const remaining = total.quantity - placed.reduce((n, r) => n + (r.quantity ?? 0), 0);
      if (remaining <= 0) selected.splice(selected.indexOf(total), 1);
      else total.quantity = remaining;
      if (remaining) ask('Reconcile the remaining camera locations against the confirmed total.');
    }
  }
  // A specialty plug-in camera can arrive as an item while the same
  // view also arrives as a functional request. Hold both alternatives
  // before the default turret generates a box, cable and installation.
  const views = selected.filter((r) => r.role === 'camera');
  const view = views[0];
  if (views.length === 1 && view.quantity === 1 && !view.model && !sentences.some(namesProTurret)) {
    const plugIns = plan.lines.filter(
      (l) =>
        same(l.room, view.room) &&
        !l.clientSupplied &&
        l.quantity === 1 &&
        /\bRing Outdoor Cam Pro\b/i.test(l.name) &&
        /\bplug[ -]?in\b/i.test(l.name),
    );
    const speech = sentences.join(' ').replace(/\bwi\s*-?\s*fi\b/gi, 'wifi');
    const single = /\b(?:one|1) camera\b/gi;
    const comparison = plugIns.length === 1 && Array.from(speech.matchAll(single)).some((m) => {
      const nearby = speech.slice(Math.max(0, m.index - 1200), m.index + 1200);
      return (
        verifiedLocation(view.room.replace(/\s+(?:exterior|interior)$/i, ''), nearby) &&
        /\bwifi (?:based )?camera\b/i.test(nearby) &&
        /\b(?:hard[ -]?wired|poe) camera\b/i.test(nearby) &&
        /\b(?:option (?:two|2)|either|alternatives?|two (?:options|ways)|different ways)\b/i.test(nearby)
      );
    });
    if (
      comparison &&
      !/\b(?:(?:two|2|both|another|second|additional|separate|multiple|extra) (?:outdoor |wired |wireless )?(?:cameras?|views?)|one of each|both types|(?:install|add|include|quote|order) both|ring outdoor|g6 turret|uvc-g6)\b/i.test(speech)
    ) {
      plan.lines = plan.lines.filter((l) => l !== plugIns[0]);
      plan.rooms = [...new Set(plan.lines.map((l) => l.room))];
      selected.splice(selected.indexOf(view), 1);
      ask('Select one camera for ' + view.room + ' before pricing. Confirm plug-in Wi-Fi or wired Ethernet.');
    }
  }
  const isVideo =
    !!find('camera') ||
    !!find('recorder') ||
    existing(/UVC-G6-|^UNVR\b/i) ||
    platform(['camera', 'recorder', 'doorbell'], /\b(?:uni[ -]?fi|ubiquiti|g6 entry|unvr)\b/i);
  // A conventional bell pair is not a PoE feed. Keep an explicit platform,
  // reused chime pair or impossible cable route out of the default assembly.
  const bellContext = sentences
    .filter((s) => /\b(?:door ?bell|front (?:door|entrance)|bell wire|chime)\b/i.test(s))
    .join(' ');
  const twoWire =
    /\b(?:existing|standard|original|old|two|2|traditional|conventional|reuse|keep)[ -]+(?:the |existing |low[ -]voltage )?(?:door ?bell |bell |chime )?(?:wire|pair|wiring)\b|\b(?:no|cannot|can't|unable to|won't|without|not running|not able to)(?:\s+\w+){0,5}\s+(?:ethernet|cat ?(?:six|6)|new (?:wire|cable|run)|run (?:a )?(?:wire|cable)|poe)\b/i;
  const alternate =
    /\b(?:must|insist|require\w*|only|specific\w*|prefer|want|keep|use|reuse|install|buy|stick with|need|already have|provide|supply)\b.{0,22}\bring\b|\bring (?:pro|wired|battery|elite|only|is required)\b|\b(?:nest|arlo|wyze|reolink|blink|eufy|logitech)\b|\b(?:not|no|avoid|don't want) (?:a )?uni[ -]?fi\b/i;
  const control =
    plan.lines.some((l) => /^C4-/i.test(l.sku) && /\btouch[ -]?(?:panel|screen)\b/i.test(l.name)) ||
    sentences.some(
      (s) =>
        /\b(?:control ?(?:4|four)|c4)\b/i.test(s) &&
        /\btouch[ -]?(?:panels?|screens?)\b/i.test(s) &&
        !withheld.test(s) &&
        !/\b(?:no|not|without|never|future|maybe)\b/i.test(s),
    );
  const panelLocation = (room: string, text: string, secondary = false) => {
    if (verifiedLocation(room, text)) return room;
    if (control || commercial) {
      ask(
        control
          ? 'Coordinate alarm controls with the Control4 touch panel layout before choosing a location.'
          : 'Confirm the alarm control location at the business entrance.',
      );
      return 'Alarm controls';
    }
    return secondary ? 'Primary Bedroom' : 'Garage Entry';
  };
  // A reader can place the lower-priced model in items even if the
  // transcript names a Pro Turret. Rebuild that family only from verified
  // requirements. Without them, leave a sourcing check, not a sale.
  if (sentences.some(namesProTurret)) {
    const omitted = !find('camera');
    plan.lines = plan.lines.filter((l) => {
      if (!/^UVC-G6-(?:Pro-Turret|Turret-W)$|^UACC-Camera-JB-[BW]$/i.test(l.sku) || l.clientSupplied) return true;
      if (omitted) ask('Confirm the G6 Pro Turret purchase, finish and mounting locations. No standard substitution.');
      return false;
    });
    plan.rooms = [...new Set(plan.lines.map((l) => l.room))];
  }
  const expansions: { sku: string; room: string; quote: string }[] = [];
  const edgeOrders = selected.filter(r => r.role === 'switch' && smallSwitch.test(r.text));
  const rackSwitches = selected.filter(r => r.role === 'switch' && !edgeOrders.includes(r));
  const multiple = rackSwitches.length > 1;
  for (const r of edgeOrders) {
    const parts = catalog.filter(p => roomSwitch(p.sku));
    const orders = r.cites.map(n => sentences[n - 1]).filter(s => roomSwitchOrder(r.room, s, transcript));
    const subject = orders[0] && switchSubject(r.room, orders[0]);
    if ((orders.length === 1 || (subject && orders.every(q => switchSubject(r.room, q) === subject))) &&
        r.quantity === 1 && parts.length === 1 && !same(r.room, rackRoom) &&
        (!r.model || hardwareFor(parts[0].sku) === hardwareFor(r.model)))
      expansions.push({ sku: parts[0].sku, room: r.room, quote: orders[0] });
  }
  // Machine suggestions must never displace an assembly component. An explicit
  // nonstandard product stays on its own catalog/evidence path.
  if (input.length) {
    plan.lines = plan.lines.filter((l) => {
      // A separate item suggestion citing this very order must not add
      // a second variant or price the protector again in another room.
      if (!l.clientSupplied && roomPowerSkus.includes(l.sku) && protectors.some(p => p.quote === proofOf(l))) return false;
      if (!protectedPart(l)) return true;
      if (l.clientSupplied && separateDrive(l)) return true;
      if (specialtySku(l.sku) || /^UDM-/i.test(l.sku)) return !!l.clientSupplied;
      if (multiple && hardwareFor(l.sku)?.kind === 'switch' && hardwareFor(l.sku)?.feed === 'AC' &&
          rackSwitches.some(r => same(l.room, r.room))) return !!l.clientSupplied;
      // A UPS is independent of the rack's managed power strip. Keep a
      // specifically ordered form factor, never infer runtime or capacity.
      const source = proofOf(l) ?? '';
      // A confirmed purchase of packaged rack hardware has its own
      // count. An automatic allowance based on the load cannot replace it.
      if (same(l.sku, 'SR-LACEBAR-H-OFF2') && (existingRack || rack) && same(l.room, rackRoom) &&
          !heldPart(l.room,l) && verifiedLocation(l.room, source) && positiveClause(source) &&
          /\b(?:order|add|include|quote|install|need|provide|supply|buy)\b/i.test(source) &&
          /\b(?:lacing|cable) bars?\b/i.test(source) &&
          !sentences.some(s => /\b(?:lacing|cable) bars?\b/i.test(s) &&
            (!positiveClause(s) || /\b(?:keep|reuse|already|provided|included)\b/i.test(s)))) {
        const order = packagedQuantity({ ...l, unit:'Each' }, l.quantity, [source]);
        if (order?.sales === l.quantity) return true;
      }
      // Preserve an explicit vent order instead of silently substituting
      // the automatic rack layout. Floor kits include vents already.
      if (/^SR-VENT-[12]U$/i.test(l.sku) && (existingRack || rack && rackRequest(rack.text, rack.model)?.floor === false) &&
          same(l.room,rackRoom) && !heldPart(l.room, l) && positiveClause(source) &&
          !/\?|\b(?:if|or|own|included|already|by others|supplied|instead)\b/i.test(source) &&
          !sentences.some(s => /\bvent(?:ed)? (?:panels?|plates?)\b/i.test(s) && !positiveClause(s))) {
        const orders = [...spokenMeasures(source).matchAll(/\b(?:add|supply|order|install|use|include|provide|get|need|want) (\d+|an?) (?:new |strong )*([12])[ -]?(?:r?u|unit|space) vent(?:ed)? (?:panels?|plates?)\b/g)];
        if (orders.length === 1 && l.quantity === (Number(orders[0][1]) || 1) &&
            same(l.sku,'SR-VENT-' + orders[0][2] + 'U')) return true;
      }
      if (l.sku === 'UPS 2U' && l.quantity === 1 && /^(?:UniFi|Ubiquiti)$/i.test(l.manufacturer) &&
        /\b(?:do|use|add|include|supply|get|provide|install|order|want|need)\b[^.!?]{0,35}\buni[ -]?fi (?:rack(?:mount)?|2u) (?:ups|battery backup)\b/i.test(source) &&
        !withheld.test(source) && !/\b(?:may|might|later|future|no|if|or|existing|optional)\b|\?/i.test(source) &&
        !sentences.some(s=>/\b(?:ups|battery backup)\b/i.test(s) && withheld.test(s)) &&
        same(l.room,rackRoom) && plan.lines.filter(p=>/\b(?:ups|battery backup)\b/i.test(p.name)).length===1) {
        ask('Check battery runtime, protected outlets, power draw, rack space and load before confirming the backup.');
        return true;
      }
      if (roomSwitch(l.sku)) {
        if (!edgeOrders.length && !l.clientSupplied && l.quantity === 1 && !same(l.room, rackRoom) &&
            !blocked('switch', l.room) && roomSwitchOrder(l.room, source, transcript) &&
            plan.lines.filter(p => hardwareFor(p.sku)?.kind === 'switch' && same(p.room, l.room)).length === 1)
          expansions.push({ sku: l.sku, room: l.room, quote: source });
        return false;
      }
      const named = normalize(l.sku).length >= 4 && normalize(proofOf(l) ?? '').includes(normalize(l.sku));
      if (
        named &&
        !selected.some((r) => same(l.room, r.room) && r.model && same(r.model, l.sku)) &&
        !rows.some(
          (r) => r.state !== 'include' && applies(r, l.room) && (same(r.model, l.sku) || anchors[r.role].test(l.name)),
        )
      )
        return true;
      if (ampSkus.some(sku => same(sku,l.sku)) && !heldPart(l.room,l)) {
        // A suggested amplifier is not a verified load calculation. Keep
        // its identity for the calculator even when the proposal omits it.
        const pending = plan.pendingProducts ??= [];
        if (pending.length < 20 && !pending.some(p => p.productId === l.productId && p.room === l.room))
          pending.push({ query:l.sku, name:l.name, sku:l.sku, manufacturer:l.manufacturer, productId:l.productId!,
            status:'needs_review', room:l.room, quantity:l.quantity, evidence:source });
        ask('Verify channel count, load and available power for '+l.name+' before adding it.');
      } else if (!selected.length) ask('Verify application of ' + l.name + ' before adding it.');
      return false;
    });
    plan.rooms = [...new Set(plan.lines.map((l) => l.room))];
  }

  if (dataSwitch && !scopeOnly && !blocked('switch',dataSwitch.room) &&
      !limits.declined(dataSwitch.room,'switch') && !heldPart(dataSwitch.room,dataSwitch.part)) {
    const {room,part,quote,lookup}=dataSwitch;
    const competing=[...plan.lines,...installed].some(p=>/\b(?:gigabit|network|poe) (?:ethernet )?switch\b/i.test(p.name));
    if (!competing) add(part.sku,1,room,'Network',quote);
    if (bySku(part.sku).some(l=>same(l.room,room) && !l.clientSupplied && l.quantity===1)) {
      if (lookup) plan.pendingProducts=plan.pendingProducts?.filter(p=>p!==lookup);
      ask('Verify the data-only switch uplink, available ports and separate power for any PoE devices in '+room+'.');
    } else ask('Confirm the ordered data switch in '+room+'.');
  }
  for (const r of protectors) {
    if (protectors.some(p => same(p.room, r.room) && (p.model !== r.model || p.quantity !== r.quantity))) {
      ask('Resolve the conflicting power orders in ' + r.room + '.');
      continue;
    }
    if (r.quantity) add(r.model, r.quantity, r.room, 'Power Protection', r.quote);
  }
  for (const r of rows.filter((r) => r.role === 'dataWire' && r.state !== 'include')) {
    const affected = (plan.prewire ??= []);
    const global = /^(?:whole home|all|site|project|whole house)$/i.test(r.room);
    if (r.state === 'unknown') continue;
    // A declined TV jack or office drop does not remove AP or camera cabling.
    const omitted = r.state === 'exclude' || r.state === 'optional';
    const wireText = omitted ? r.quote : r.text;
    const localEndpoint = /\b(?:tvs?|televisions?|displays?|office|computers?|desk|workstations?|shades?|window\w*)\b/i;
    if (
      localEndpoint.test(r.room + ' ' + wireText) &&
      !/\b(?:access points?|cameras?|w?aps?|all wiring|all drops|entire (?:home|house))\b/i.test(wireText)
    )
      continue;
    const endpoint = /\b(?:access points?|w?aps?)\b/i.test(wireText)
      ? 'ap'
      : /\b(?:camera\w*|doorbells?)\b/i.test(wireText)
        ? 'camera'
        : 'data';
    const status = r.state === 'others' ? 'others' : omitted ? 'unknown' : 'reuse';
    // A spare drop can still exist where the device was declined. Knowing
    // it's there doesn't authorize its use, termination or testing. Keep a
    // separate explicit wiring order and any approved device in that room.
    if (
      status === 'reuse' &&
      !global &&
      endpoint === 'data' &&
      rows.some((d) => same(d.room, r.room) && accessPointRole(d.role) && ['exclude', 'optional'].includes(d.state)) &&
      !selected.some((d) => same(d.room, r.room)) &&
      sentences.some((s) => roomSetAside(s, r.room))
    )
      continue;
    if (status === 'reuse' && !global && endpoint !== 'data') {
      const devices = rows.filter(
        (item) =>
          same(item.room, r.room) &&
          (endpoint === 'ap' ? accessPointRole(item.role) : ['camera', 'doorbell'].includes(item.role)),
      );
      if (devices.length && devices.every((d) => d.state === 'exclude' || d.state === 'optional')) continue;
    }
    if (status==='reuse' && !global && r.quantity===1) {
      const local=affected.filter(a=>same(a.room,r.room));
      const candidate=local[0];
      if (local.length===1 && (endpoint==='data' || endpoint===candidate.endpoint) &&
          readyExistingFeed(candidate,r.quote,sentences)){
        candidate.status='reuse';
        candidate.locations=candidate.cablesPerLocation=1;
        continue;
      }
    }
    // The route reader can recognize the destination but leave the trade
    // pending. Reconcile only one compatible route with explicit reuse proof.
    if (
      !global &&
      r.state === 'existing' &&
      /\b(?:existing|already (?:there|wired)|reuse|we(?:'re| are) (?:going to|gonna) use|use (?:those|the same))\b/i.test(
        r.text,
      )
    ) {
      const pending = affected.filter(
        (a) =>
          same(a.room, r.room) &&
          a.status === 'unknown' &&
          (a.endpoint === endpoint || (endpoint === 'data' && ['ap', 'camera'].includes(a.endpoint))) &&
          (!r.quantity || !a.locations || r.quantity === a.locations),
      );
      if (
        pending.length === 1 &&
        !affected.some((a) => same(a.room, r.room) && a.status !== 'unknown' && a.endpoint === pending[0].endpoint)
      ) {
        pending[0].status = status;
        continue;
      }
    }
    const conflict = affected.filter(
      (a) =>
        a.status === 'new' &&
        (global || same(a.room, r.room)) &&
        (endpoint === 'data' ? ['data', 'ap', 'camera'].includes(a.endpoint) : a.endpoint === endpoint),
    );
    if (conflict.length) {
      for (const a of conflict) a.status = status;
      ask('Resolve conflicting wiring instructions for ' + r.room + '.');
      continue;
    }
    // Declining a pull is not evidence of a reusable cable.
    if (omitted) continue;
    if (!affected.some((a) => a.status === status && (global || same(a.room, r.room))))
      affected.push({
        room: r.room,
        locations: global ? null : r.quantity,
        cablesPerLocation: 1,
        status,
        endpoint,
        path: '',
        access: 'unknown',
        transition: false,
        cuts: false,
        evidence: r.quote.slice(0, 400),
      });
  }
  // A whole-system substitution requires review, including its accessories.
  const incompatibleVideo = platform(
    ['camera', 'recorder'],
    /\b(?:ring cameras?|blink|arlo|reolink|hikvision|luma|nest cam|wyze|eufy)\b/i,
  );
  const proCameras = new Map<string, ProTurret>();
  const roomRoles = new Set<string>();
  const slots = new Set<Role>();
  const roles: Role[] = ['network', 'ap', 'outdoorAP', 'router', 'switch'];
  // Camera and doorbell makes describe the video system only.
  const lanText = rows
    .filter((r) => roles.includes(r.role) && ['existing', 'include', 'unknown'].includes(r.state))
    .map((r) => lanEvidence(r.model + ' ' + r.text))
    .join(' ');
  // A platform request can appear in a separate sentence from the room
  // placements. Limit these uncited preferences to explicit LAN instructions.
  const preference = sentences
    .map(lanEvidence)
    .filter(
      (s) =>
        /\b(?:use|prefer|request|want|choose|specify|install) (?:an? )?(?:uni[ -]?fi|ubiquiti|araknis) (?:for (?:the |our )?)?(?:network(?:ing)?|lan|wi[ -]?fi|access points?|switch(?:es)?|routing)\b/i.test(
          s,
        ) &&
        !withheld.test(s) &&
        !/\b(?:if|maybe|could|would|example|other job|previous|not|never|avoid)\b/i.test(s),
    )
    .join(' ');
  const wantsUniFi = /\b(?:uni[ -]?fi|ubiquiti|dream machine|UDM\b|USW[ -]|U[67]-)/i.test(lanText + ' ' + preference);
  const wantsAraknis = /\b(?:araknis|an-\d+-)/i.test(lanText + ' ' + preference);
  const commercial = sentences.some(
    (s) =>
      /\b(?:commercial (?:project|site|job|installation|building|space|network|property|application|client)|this (?:job |site |one )?is commercial|restaurant|warehouse|retail store|office building|office suite|business premises)\b/i.test(
        s,
      ) &&
      !/\b(?:example|typically|not (?:a )?commercial|previous|used to|another job|other (?:job|site)|last (?:job|project)|commercial (?:grade|quality|equipment))\b/i.test(
        s,
      ),
  );
  const unifi = wantsUniFi || (!wantsAraknis && commercial);
  // Comparing a structured system to mesh doesn't specify a mesh platform.
  // Preserve any separate active, retained or requested mesh equipment.
  const meshReferences = sentences.filter(s => /\bmesh\b/i.test(s));
  const meshContrast = (wantsAraknis || wantsUniFi) && meshReferences.length > 0 &&
    meshReferences.every(s =>
      /\b(?:structured?|wired|hard[ -]?wired)\b[^.!?]{0,45}\b(?:versus|vs|instead of|rather than) (?:like )?(?:the |a )?mesh\b/i.test(s) &&
      !/\b(?:keep|provide|install|reuse|want|prefer|retain|buy|include|add|choose|stick with|go with|use) (?:the |a |our |existing )*mesh\b/i.test(s));
  const alternateNetwork = platform(roles, meshContrast ? /\b(?:eero|omada|meraki|ruckus)\b/i : notStandard.network);
  const wiredReplacement =
    alternateNetwork &&
    full &&
    !!find('ap') &&
    /\bnew router\b/i.test(find('router')?.text ?? '') &&
    /\bnew switch\b/i.test(find('switch')?.text ?? '') &&
    !rows.some(
      (r) => roles.includes(r.role) && (r.model || r.state !== 'include') && /\beeros?\b/i.test(r.model + ' ' + r.text),
    ) &&
    retiredEero(sentences);
  const unsafeNetwork =
    (alternateNetwork && !wiredReplacement) ||
    (wantsUniFi && wantsAraknis) ||
    /\b(?:not|no|avoid|don't want|instead of)\s+(?:a\s+)?(?:uni[ -]?fi|ubiquiti|araknis)\b/i.test(
      lanText + ' ' + preference,
    );
  for (const r of selected) {
    const { role, text, quote, room } = r;
    if (role === 'network' || role === 'dataWire' || role === 'shadeWire' || edgeOrders.includes(r) ||
        (multiple && role === 'switch')) continue;

    if (
      accessPointRole(role) &&
      selected.some(
        (other) =>
          accessPointRole(other.role) &&
          same(other.room, room) &&
          (!same(other.model, r.model) || other.quantity !== r.quantity || role !== other.role),
      )
    ) {
      ask('Resolve conflicting access point selections in ' + room + '.');
      continue;
    }
    if (role === 'power' && (hardwareFor(r.model) === hardwareFor(rackBackup) || rackDistributor(r.model))) continue;
    const id = role + '|' + key(room);
    if (roomRoles.has(id) || (singular.has(role) && slots.has(role))) {
      ask('Reconcile duplicate ' + role + ' requirements in ' + room + '.');
      continue;
    }
    roomRoles.add(id);
    slots.add(role);
    const [defaultSku, system] = mapping[role];
    let sku = defaultSku;
    if (role === 'recorder' && /\b(?:dream machine|udm)\b/i.test(text) && !/\b(?:unvr|separate recorder|separate nvr)\b/i.test(text)) {
      if (!find('router')) ask('Confirm the Dream Machine gateway and recording role before pricing.');
      continue;
    }
    if (role === 'doorbell') {
      if (entry) {
        if (isVideo) {
          ask('Confirm the replacement doorbell platform and a dedicated Ethernet feed at ' + room + ' before pricing.');
          continue;
        }
        ask('Verify the existing wiring and transformer at ' + room + ' before installing a wired replacement.');
      }
      if (!isVideo) sku = 'Wired Doorbell Pro';
      if (
        isVideo &&
        (twoWire.test(bellContext) || alternate.test(text) || (r.model && !same(r.model, mapping.doorbell[0])))
      ) {
        ask(
          'Resolve the requested doorbell platform or existing two-wire path at ' +
            room +
            ' before specifying a PoE doorbell.',
        );
        continue;
      }
    }
    if (
      role === 'keypad' &&
      (!find('alarm') ||
        (control &&
          (!verifiedLocation(room, text) ||
            !/\b(?:alarm|honeywell|resideo|prowl(?:touch)?|intrusion)\b/i.test(text))) ||
        /\b(?:control ?(?:4|four)|c4)\b.{0,30}\b(?:keypad|touch[ -]?screen)\b/i.test(text))
    ) {
      ask('Select a compatible secondary alarm control and check the touchscreen layout.');
      continue;
    }
    if (role === 'cellular' && find('alarm') && blocked('cellular', find('alarm')!.room)) continue;
    if (role === 'cellular' && /\b(?:verizon|t-mobile|prolte-v|no at&t|poor (?:at&t|cell))\b/i.test(text)) {
      ask('Select a communicator for the stated carrier or coverage exception.');
      continue;
    }
    // A theater can have both LCRs and a named overhead model. Only an
    // unambiguous named ceiling speaker may coexist with a different design.
    const namedCeiling = role === 'ceilingSpeaker' && ceilingModels.has(key(r.model));
    if (
      role === 'ceilingSpeaker' &&
      (plan.lines.some(
        (l) =>
          same(l.room, room) &&
          audioSpeaker(l) &&
          (!namedCeiling || same(l.model, r.model) || same(l.sku, r.model) || /\bceiling\b/i.test(l.name)),
      ) ||
        /\bk[ -]?gear\b/i.test(text))
    ) {
      if (
        !plan.lines.some(
          (l) =>
            same(l.room, room) &&
            audioSpeaker(l) &&
            (!r.model || same(l.model, r.model) || same(l.sku, r.model)) &&
            r.quantity === l.quantity,
        )
      )
        ask('Resolve the specified speaker and count in ' + room + '.');
      continue;
    }
    if (role === 'ap' && outdoorSite(room)) sku = mapping.outdoorAP[0];
    if (role === 'outdoorAP' && !outside.test(text + ' ' + room)) {
      ask('Confirm exterior access point location.');
      continue;
    }
    if (role === 'ap' && /\bwi[ -]?fi (?:7|seven)\b/i.test(text) && !outdoorSite(room)) sku = 'AN-530-AP-I';
    // The residential in-ceiling preference can fill a confirmed pair
    // in a distributed music list. It cannot convert a discussion, theater,
    // exposed exterior, existing installation or specialty request.
    const residentialPair = role === 'ceilingSpeaker' && !r.model && r.quantity === 2 &&
      /^(?:(?:main|upstairs|downstairs|primary|guest) )?(?:kitchen|dining room|sun ?room|living room|family room|office|bedroom)$/i.test(room) &&
      !/\b(?:existing|already|keep|move|replace|reuse|outdoor rated|surface|in[ -]?wall|wall.mount|sonos|blends|invisible|surround|theater|theatre|commercial|restaurant|patio only|pre[ -]?wire|pending|optional|example|if|maybe|supplie[ds]|by others)\b/i.test(text) &&
      r.cites.some(n => {
        const source = sentences[n - 1];
        if (!source || !positiveClause(source) || source.includes('?')) return false;
        const groups = [...source.matchAll(/\b(?:two|2) speakers in (?:the )?([a-z ]+?)(?=,|\.|;| and |$)/ig)];
        return groups.length > 1 && groups.some(m => same(m[1],room)) &&
          groups.some(m => !same(m[1],room) && selected.some(x => x.role === 'ceilingSpeaker' &&
            x.quantity === 2 && same(x.room,m[1]) && x.cites.includes(n)));
      });
    if (residentialPair) ask('Verify the proposed in-ceiling speaker placement, clearance and finish in ' + room + '.');
    if (
      role === 'ceilingSpeaker' &&
      (outside.test(room) ||
        (!namedCeiling &&
          ((!residentialPair && !/\bceiling\b/i.test(text)) || /\b(?:pendant|commercial|in.wall|atmos|d87s?)\b/i.test(text))) ||
        /\b(?:pre[ -]?wire only|wiring only|grilles? only|future speakers?)\b/i.test(text))
    ) {
      ask('Select speaker type and rating for ' + room + '.');
      continue;
    }
    if (
      role === 'tiltMount' &&
      (outdoorSite(room) ||
        !tiltApplication(
          [text,...installed.filter(p=>same(p.room,room) && p.clientSupplied &&
            /\b(?:TV|display|television)\b/i.test(p.name) && !/\b(?:mount|apple tv|bracket)\b/i.test(p.name))
            .map(p=>p.name)].join(' '),
          r.cites.map((n) => sentences[n - 1]),
        ))
    ) {
      ask('Verify the mounting application for ' + room + '.');
      continue;
    }
    if (role === 'tiltMount')
      ask('Verify display size, VESA pattern, combined weight and movement clearance in ' + room + '.');
    if (unifi) {
      if (role === 'router') {
        const purchase = rackPurchase(r,quote);
        const revoked = sentences.slice(r.cites[0]).some(s => {
          const declined = purchase && rejectedGateway(s);
          if (declined) return purchase === declined;
          return /\b(?:dream machine|udm|router|gateway)\b/i.test(s) &&
            /\b(?:skip|omit|cancel|leave (?:the |that )?(?:gateway|router|udm|dream machine) out|keep|retain|reuse|defer|hold off|scratch|don't (?:want|order|add|install)|do not (?:order|add|install)|owner[ -]supplied)\b/i.test(s);
        });
        const gateway = revoked ? null : dreamMachine(text, r.cites.map(n => sentences[n - 1]), 'UDM-Pro', approvedGateway);
        if (!gateway || (r.model && hardwareFor(r.model) !== hardwareFor(gateway) && /\b(?:dream machine|udm)[ -](?:pro|beast|se|special edition)\b/i.test(text))) {
          ask('Resolve competing Dream Machine models before pricing.');
          continue;
        }
        const match = catalog.filter(p => hardwareFor(p.sku) === hardwareFor(gateway));
        if (match.length !== 1) {
          ask('Confirm the exact Dream Machine gateway in the active catalog.');
          continue;
        }
        sku = match[0].sku;
      }
      if (role === 'ap' || role === 'outdoorAP')
        sku = role === 'outdoorAP' || outdoorSite(room) ? 'U7-Outdoor' : 'U7-PRO';
    }
    const specialty = role === 'camera' && specialtySku(r.model);
    if (specialty) sku = r.model;
    const turret = role === 'camera' && !specialty ? proTurretFor(r, sentences, selected) : undefined;
    if (turret === null || (turret && incompatibleVideo)) {
      const family = namesProTurret(text) ? 'G6 Pro Turret' : 'camera';
      ask('Confirm the requested ' + family + ' model, location and finish in ' + room + '. No standard substitution.');
      continue;
    }
    if (turret) sku = turret.sku;
    const conflict =
      (['ap', 'outdoorAP', 'router', 'switch'].includes(role) && unsafeNetwork) ||
      (alarmRoles.includes(role) && alarmConflict) ||
      (role === 'camera' && !turret && !specialty && notStandard.camera.test(text)) ||
      (incompatibleVideo && ['camera', 'doorbell', 'recorder'].includes(role));
    if (conflict && (!r.model || accessPointRole(role) || role === 'camera' || role === 'alarm')) {
      ask('Verify the requested ' + role + ' family in ' + room + '. No standard substitution.');
      continue;
    }
    if (r.model && !turret) {
      const model = roles.includes(role) ? hardwareFor(r.model) : undefined;
      const exact = catalog.filter(
        (p) => same(p.sku, r.model) || same(p.model, r.model) || (model && hardwareFor(p.sku) === model),
      );
      if (
        exact.length !== 1 ||
        (!namedCeiling && !designSkus.some((s) => same(s, exact[0].sku))) ||
        !(
          same(exact[0].sku, sku) ||
          (role === 'alarm' && same(exact[0].sku, 'PROA7-FA')) ||
          (namedCeiling && same(exact[0].sku, r.model)) ||
          anchors[role].test(exact[0].name + ' ' + exact[0].category)
        )
      ) {
        ask('Match the requested ' + role + ' model in ' + room + ' before pricing.');
        continue;
      }
      sku = exact[0].sku;
    }
    if (['rack', 'switch', 'power', 'junction', 'drive', 'faceplate', 'customPanel'].includes(role)) continue;
    if (
      role === 'smoke' &&
      !find('alarm') &&
      !rows.some((s) => s.role === 'alarm' && s.state === 'existing') &&
      !/\b(?:supplemental|monitored|security system|alarm system)\b/i.test(text)
    ) {
      ask('Separate supplemental alarm detectors from electrical contractor devices in ' + room + '.');
      continue;
    }
    if (role === 'doorbell' && isVideo && /\b(?:unlock|release|intercom|viewer|chime integration)\b/i.test(text))
      ask('Resolve the requested door release, chime or viewer integration separately from video recording.');
    const location =
      role === 'alarm' || role === 'keypad'
        ? panelLocation(room, text, role === 'keypad')
        : role === 'cellular' && find('alarm')
          ? panelLocation(find('alarm')!.room, find('alarm')!.text)
          : ['router', 'recorder'].includes(role) && rack
            ? rackRoom
            : room;
    add(sku, r.quantity ?? 1, location, system, turret?.quote ?? quote);
    if (turret) {
      const camera = plan.lines.find(l => same(l.sku, turret.sku) && same(l.room, room));
      if (camera) {
        proCameras.set(camera.key, turret);
        if (turret.finish) {
          camera.note = 'Proposed finish • ' + turret.finish + '. Confirm availability before ordering.';
          ask('Confirm the exact G6 Pro Turret finishes with the supplier. The catalog lists the camera without a finish.');
        }
      }
    }
  }

  const audio = matchAudio(plan.lines, catalog, origin, transcript);
  for (const question of audio.questions) ask(question);
  for (const a of audio.amplifiers) {
    add(a.sku, a.quantity, rackRoom, 'Audio', proofOf(plan.lines.find((l) => l.key === a.speakerKey)));
  }
  if (audio.amplifiers.every((a) => has(a.sku))) calculations.push(...audio.notes);

  // Explicitly scoped dependencies. The absence of a component is never proof
  // of a new installation. In particular a single AP is not a network rebuild.
  const parent = (pattern: RegExp) => plan.lines.find((l) => pattern.test(l.sku));
  const alarmDevice = parent(/^QC-PRO(?:SIX|LTE)/i);
  if (!alarmConflict && alarmDevice && !existing(/\b(?:PROA7\w*|alarm panel|alarm kit)\b/i) && !blocked('alarm')) {
    if (
      !find('alarm') &&
      selected.some(
        (r) =>
          ['motion', 'smoke', 'contact', 'glass'].includes(r.role) &&
          /\b(?:alarm system|new alarm|security system)\b/i.test(r.text),
      )
    )
      add(mapping.alarm[0], 1, panelLocation('', ''), 'Alarm', proofOf(alarmDevice));
    else ask('Confirm the alarm panel or identify a compatible existing system.');
  }
  const panel = parent(/^(?:QC-)?PROA7(?:PLUS)?-FA$/i);
  // One Wi-Fi path per new base panel, not per touch keypad. The
  // Plus has it built in. Existing or separately specified modules need
  // compatibility review, not a second automatic charge.
  if (panel && same(panel.sku, 'PROA7-FA') && has(mapping.keypad[0]) && !existing(/PROWIFI|Wi[ -]?Fi module/i)) {
    if (/\b(?:prowifi\w*|(?:wi[ -]?fi|z[ -]?wave) (?:module|radio)|no wi[ -]?fi)\b/i.test(transcript))
      ask('Verify the Wi-Fi module for the base panel and wireless keypad.');
    else add('QC-PROWIFI', 1, panel.room, 'Alarm', proofOf(panel));
  }
  const carrierException = rows.some(
    (r) =>
      ['alarm', 'cellular'].includes(r.role) &&
      /\b(?:verizon|t-mobile|prolte-v|no at&t|poor (?:at&t|cell))\b/i.test(r.text),
  );
  if (panel && carrierException) ask('Select a communicator for the stated carrier or coverage exception.');
  if (
    !alarmConflict &&
    !carrierException &&
    panel &&
    !find('cellular') &&
    !blocked('cellular') &&
    !existing(/PROLTE|cellular communicator|LTE module/i)
  ) {
    add(mapping.cellular[0], 1, panel.room, 'Alarm', proofOf(panel));
    if (has(mapping.cellular[0]))
      calculations.push(
        'AT&T LTE is the standard PROA7 communicator. Activation and monitoring enrollment are separate.',
      );
  }
  const cameras = plan.lines.filter((l) => specialtySku(l.sku) || /^UVC-G6-(?:Pro-Turret|Turret-W)$/i.test(l.sku));
  // Entry coverage discussed independently from perimeter cameras must
  // not disappear if the extractor skipped the doorbell row. Pending
  // options are kept out of the bill and all downstream PoE/storage totals.
  if (
    cameras.length &&
    !rows.some((r) => r.role === 'doorbell') &&
    !existing(/door ?bell|UVC-G6-(?:Pro-)?Entry/i) &&
    /\b(?:video door ?bell|ring door ?bell|g6 (?:pro )?entry|poe door ?bell)\b/i.test(bellContext) &&
    !/\b(?:skip|exclude|omit|reuse|keep|already (?:have|own)|by others|owner supplied|decline|no (?:new |video )?door ?bell)\b/i.test(
      bellContext,
    )
  ) {
    if (/\b(?:optional|future|later|defer\w*|separate quote|as an option)\b/i.test(bellContext)) {
      options.push('Video doorbell · separate option, excluded from the equipment and recording counts');
    } else {
      ask(
        twoWire.test(bellContext)
          ? 'Check the existing doorbell wiring and video entry platform. No PoE doorbell is included.'
          : 'Reconcile the proposed video doorbell with the camera locations. Confirm whether it is an additional view, a replacement or a separate option.',
      );
    }
  }
  const boxesByOthers = suppliedCameraBoxes(transcript, cameras);
  for (const cam of cameras) {
    const mount = selected.find((r) => r.role === 'junction' && same(r.room, cam.room));
    if ((mount || !specialtySku(cam.sku)) && boxesByOthers(cam.room, !!mount)) {
      ask('Confirm which mounting boxes are already supplied for ' + cam.room + ' before pricing any new ones.');
      continue;
    }
    if (specialtySku(cam.sku)) {
      // Full-size boxes require a separate order for the same camera
      // position. Exclude the compact, wireless and multi-sensor families.
      // https://techspecs.ui.com/unifi/accessories/uacc-camera-jb
      const ordered = mount && orderedCameraBox(mount, sentences, transcript);
      const matching = !ordered && mount ? matchingCameraBox(mount, views, sentences, transcript) : undefined;
      const box = ordered || matching?.sku;
      const spec = hardwareFor(cam.sku)?.sku;
      if (box && mount && mount.quantity === cam.quantity && !reuseCameraBox(cam, sentences) &&
          !blocked('junction', cam.room) && cameras.filter(c => same(c.room,cam.room)).length === 1 &&
          spec && /^UVC-(?:G5-Bullet|G6-(?:180|(?:Pro-)?(?:Bullet|Dome)|Mini-Dome))$/i.test(spec) &&
          (box.endsWith('-B') ? /-B$|\bblack\b/i : /-W$|\bwhite\b/i).test(cam.name + ' ' + cam.sku) &&
          !plan.lines.some(l => same(l.room, cam.room) && /junction box|camera mount|mounting bracket/i.test(l.name)))
        add(box, cam.quantity, cam.room, 'Surveillance', matching?.quote ?? mount.quote);
      ask(localPowerCamera(cam.sku)
        ? 'Confirm Wi-Fi coverage and local USB power for the camera in ' + cam.room + '.'
        : 'Verify camera view, finish and mounting hardware in ' + cam.room + '.');
      continue;
    }
    if (blocked('junction', cam.room)) continue;
    if (!mount && reuseCameraBox(cam, sentences)) continue;
    if (!mount && sharedDirectMount(cam.room, rows, sentences)) {
      ask('Confirm direct mounting for the additional cameras in '+cam.room+' before adding junction boxes.');
      continue;
    }
    const spec = proCameras.get(cam.key);
    if (spec?.holdBox) {
      ask('Verify whether a full-size junction box is needed in ' + cam.room + ' before pricing the mounting hardware.');
      continue;
    }
    const box = spec?.box ?? mapping.junction[0];
    if (
      (spec?.finish === 'black' && !spec.box) ||
      (mount &&
        ((mount.model && !same(mount.model, box)) || (junctionSku(mount.quote) && junctionSku(mount.quote) !== box) || (mount.quantity && mount.quantity !== cam.quantity)))
    ) {
      ask('Match the requested camera boxes to the camera count and finish in ' + cam.room + '.');
      continue;
    }
    if (
      plan.lines.some(
        (l) =>
          same(l.room, cam.room) && /junction box|direct mount|camera mount|mounting bracket|dual mount/i.test(l.name),
      )
    ) {
      ask('Confirm mount coverage and compatibility for ' + cam.room + '.');
      continue;
    }
    add(box, cam.quantity, cam.room, 'Surveillance', spec?.boxQuote ?? proofOf(cam));
    ask('Verify junction box compatibility, mounting surfaces and finish at each new camera.');
  }
  if (
    cameras.length &&
    !incompatibleVideo &&
    !heldElsewhere('recorder') &&
    !existing(/\b(?:UNVR|UDM|cloud key|cloud gateway|dream machine|video recorder|nvr)\b/i)
  ) {
    if (!find('recorder') && find('network') && rack) add('UNVR', 1, rackRoom, 'Surveillance', proofOf(cameras[0]));
    else ask('Identify the camera recording host and confirm existing capacity.');
  }
  const host = parent(/^UNVR$/i);
  // An expressly ordered surveillance disk on a gateway is independent
  // of retention sizing for a separate recorder. Never invent the capacity.
  const gateway = parent(/^UDM-/i);
  const disk = find('drive');
  const acceptedDisk = disk && confirmedDisk(disk, sentences, transcript);
  const order = gateway && disk && driveOrder(disk, driveCapacities(disk.text)[0], sentences, transcript);
  // A preceding warning about loss on a single disk isn't a conditional
  // purchase when the buyer subsequently orders that disk independently.
  const diskTerms = disk && disk.cites.map(n => sentences[n-1]).filter(s => {
    if (s === acceptedDisk) return false;
    return !order || selfApproval(transcript,s,order,true) ||
      !/\b(?:single|one|1) (?:hard )?(?:drive|disk)\b.*\bif (?:you|they) (?:accept|are comfortable with|understand) (?:the )?risk\b/i.test(s.replace(/['’]re /gi,' are ')) ||
      /\?|\b(?:unless|or|only|provided|approval|pending|additional|second|backup|raid|mirror\w*|multiple|redundan\w*|plus|other)\b/i.test(s);
  }).join(' ');
  if (!host && gateway && disk && disk.quantity === 1 && same(disk.room,gateway.room) &&
      (acceptedDisk || !storageVeto(transcript)) &&
      !includesStorage(gateway) && !plan.lines.some(separateDrive) && !heldElsewhere('drive', gateway.room) &&
      /\b(?:cameras?|protect|surveillance|dream machine|udm)\b/i.test(disk.text) &&
      !/\?|\b(?:or|if|multiple|raid|backup|redundan\w*|mirror\w*|additional|second|plus|other)\b/i.test(storageInstruction(diskTerms ?? ''))) {
    const sizes = driveCapacities(disk.text);
    const sku = spokenDrive(disk.text);
    const recording = sentences.filter(s => /\b(?:record\w*|storage|retention|camera\w*|video|footage)\b/i.test(s));
    const continuous = recording.some(s => /\b(?:continuous(?:ly)?|24\s*\/\s*7|around the clock|always recording)\b/i.test(s));
    const check = sizeRetention(plan.lines, [...candidates.values()].flat(), {
      requestedTB: sizes[0], days: retentionDays(recording), motionPercent: continuous ? 100 : undefined,
    });
    if (check.note) calculations.push(check.note);
    if (cameras.length && check.issue) ask(check.issue.replace(/UNVR/g, 'Dream Machine'));
    else if (sku && (acceptedDisk || order) && (!disk.model || same(sku, disk.model)) && (!cameras.length || check.sku === sku)) {
      const placement = /\b(?:inside|in|into) (?:the )?(?:dream machine|udm|gateway)(?: (?:pro max|pro|se|special edition))? (?:in|at) (?:the )?([\w -]+)[.!]?$/i.exec(order ?? '');
      const target = gatewayVariant(order ?? '');
      const branded = /\b(?:uni[ -]?fi|ubiquiti|enterprise)\b[^,.!?]*\b(?:hard drive|disk|hdd)\b/i.test(order ?? '');
      if ((placement && !same(placement[1],gateway.room)) || (target && hardwareFor(target) !== hardwareFor(gateway.sku)) ||
          (branded && !candidates.get(key(sku))?.some(p => /\b(?:uni[ -]?fi|ubiquiti)\b/i.test(p.manufacturer+' '+p.name)))) {
        ask('Verify the requested drive manufacturer and recording gateway.');
      } else {
        add(sku, 1, gateway.room, 'Surveillance', acceptedDisk || order);
        ask('Verify the ordered surveillance drive, available gateway bay and camera retention before ordering.');
      }
    }
  }
  // A retained recorder can accept a specifically ordered disk. Require
  // the cited room, an available bay, one explicit capacity and a single
  // known host. Never infer storage sales from a retained recorder alone.
  const kept = rows.filter(r => r.role === 'recorder' && r.state === 'existing');
  const existingHost = !host && !gateway && disk && disk.quantity === 1 &&
    kept.length === 1 && kept[0].quantity === 1 && same(disk.room, kept[0].room) &&
    /\bunvr\b(?![ -](?:pro|instant|g2))/i.test(kept[0].text) &&
    /\b(?:open|free|spare|available|empty|unused) (?:drive |disk |hard drive )?bay\b/i.test(kept[0].text) &&
    verifiedLocation(disk.room, kept[0].text) && verifiedLocation(disk.room, disk.quote) &&
    driveCapacities(disk.quote).length === 1 && /\b(?:drives?|disks?|hdd)\b/i.test(disk.quote) &&
    /\b(?:include|supply|order|add|provide|install|quote|buy) (?:1|a|an|the)\b/.test(spokenMeasures(disk.quote)) &&
    !/\?|\b(?:if|pending|or|replac\w*|existing drive|optional|additional|second|maybe)\b/i.test(disk.quote) &&
    !sentences.some(s =>
      /\b(?:no (?:free|open|empty|available) bays?|bays? (?:are |is )?full|failed (?:disk|drive)|raid\d*|mirror(?:ing|ed)? (?:the |those )?(?:drives?|disks?)|redundan\w* (?:drives?|disks?))\b/i.test(s) ||
      (/\b(?:drives?|disks?|hdd|unvr|recorder|instead|actually)\b/i.test(s) &&
        (/\b(?:change|replace|swap|cancel|remove)\b/i.test(s) ||
          driveCapacities(s).some(tb => tb !== driveCapacities(disk.quote)[0]))))
    ? kept[0] : undefined;
  const storage = host ?? existingHost;
  const pair = host && disk && mirroredOrder(host, rows, sentences, transcript);
  if (
    storage &&
    !(host && includesStorage(host)) &&
    !heldElsewhere('drive', storage.room) &&
    !storageVeto(transcript, pair?.quote) &&
    !plan.lines.some(
      (l) =>
        (!find('drive') || same(l.room, storage.room)) && separateDrive(l),
    )
  ) {
    const several = (disk?.quantity ?? 1) > 1 || /\b(?:drives|disks|hdds)\b/i.test(disk?.text ?? '') ||
      /\b(?:hard drives|disks|hdds|(?:\d+\s*tb|terabytes?) (?:enterprise )?drives)\b/i.test(transcript);
    const diskCount = !several ? 1 : host && disk &&
      !plan.lines.some(l => l !== host && (separateDrive(l) || /^UNVR/i.test(l.sku))) &&
      !installed.some(l => separateDrive(l) || /^UNVR/i.test(l.sku)) &&
      (pair?.quantity ?? orderedDrives(host, rows, transcript, spokenDrive(disk.text), sentences));
    const [capacity] = driveCapacities(disk?.model || disk?.text || '');
    const references = sentences.filter(
      (s) =>
        /\b(?:record\w*|retention|footage|storage|video|camera\w*|nvr|hard drive|days? of motion)\b/i.test(s) &&
        !withheld.test(s),
    );
    const recording = references.join(' ');
    const continuous = /\b(?:continuous(?:ly)?|24\s*\/\s*7|around the clock|always recording)\b/i.test(recording);
    const days = retentionDays(references);
    const sized = sizeRetention(plan.lines, [...candidates.values()].flat(), {
      requestedTB: pair?.size ?? capacity,
      motionPercent: continuous ? 100 : undefined,
      days,
    });
    if (
      storage.quantity !== 1 ||
      !diskCount ||
      (!pair && /\b(?:raid|redundan\w*|mirror\w*)\b/i.test(recording))
    ) {
      // A mirror stores one copy per disk. Show the actual shortfall
      // without treating the raw sum as available or ordering more disks.
      const mirror = disk?.quantity===2 && driveCapacities(disk.text).length===1 &&
        /\bmirror(?:ed|ing)?\b/i.test(disk.text) &&
        /\b2 (?:uni[ -]?fi |enterprise |surveillance )*\d+[ -]?(?:tb|terabytes?) (?:hard )?(?:drives|disks|hdds)\b/.test(spokenMeasures(disk.text));
      if (mirror && capacity && sized.requiredTB && sized.requiredTB > capacity && storage.quantity===1) {
        ask('The proposed 2 × '+capacity+' TB mirror provides at most '+capacity+' TB. '+
          days+' days of '+(continuous?'continuous recording':'estimated recording')+' needs about '+sized.requiredTB+
          ' TB including reserve. Review the array before ordering.');
      } else ask('Design the requested array or multiple recorders for '+days+' days of usable retention.');
    } else {
      if (sized.note && !several) calculations.push(sized.note);
      if (sized.issue) ask(sized.issue);
      const sku = sized.sku ?? (!cameras.length && pair?.sku);
      if (sku) {
        add(sku, diskCount, storage.room, 'Surveillance', pair?.quote ?? disk?.quote ?? proofOf(host));
        if (several) ask('Verify recorder layout, usable storage and retention before ordering.');
      }
    }
  }
  const aps = plan.lines.filter((l) => /^(?:AN-\d+-AP-|U[67]-|E7\b)/i.test(l.sku));
  if (
    full &&
    !unsafeNetwork &&
    !find('router') &&
    !blocked('router') &&
    !existing(/\b(?:router|gateway|dream machine|AN-220-RT)\b/i)
  )
    add(unifi ? 'UDM-Pro' : 'AN-220-RT', 1, rackRoom, 'Network', find('network')!.quote);
  const battery = (r: Requirement) => hardwareFor(r.model) === hardwareFor(rackBackup);
  const backup = selected.find(r => r.role === 'power' && battery(r));
  if (backup) {
    const product = candidates.get(key(backup.model));
    if ((existingRack || rack) && same(backup.room,rackRoom) && product?.length === 1 &&
        /^(?:UniFi|Ubiquiti)$/i.test(product[0].manufacturer) && !plan.lines.some(l=>/\b(?:ups|battery backup)\b/i.test(l.name)))
      add(backup.model,1,rackRoom,'Rack',backup.quote);
    ask('Verify the rack battery backup, space, protected outlets, connected load and runtime before ordering.');
  }
  const power = selected.find(r => r.role === 'power' && !battery(r));
  const distributor = power && rackDistributor(power.model);
  if (power && distributor) {
    if ((existingRack || rack) && same(power.room,rackRoom)) add(power.model,1,rackRoom,'Rack',power.quote);
    ask('Verify rack power distribution, outlet count and connected load before ordering.');
  }
  const wantsPower = !distributor && !!(rack || power) && !heldElsewhere('power', rackRoom);
  // Client-owned endpoints still occupy ports but do not represent sales.
  const networkLines = multiple ? [...plan.lines, ...installed.filter(l => l.clientSupplied)] : plan.lines;
  const sites = multiple ? rackSwitchOrders(rackSwitches, sentences, rackRoom, transcript).filter(s =>
    !networkLines.some(l => l.clientSupplied && same(l.room, s.row.room) && hardwareFor(l.sku)?.kind === 'switch')) : [];
  const sw = sites[0]?.row ?? rackSwitches[0];
  if (multiple && sites.length !== rackSwitches.length)
    ask('Verify the separate rack switch orders, locations and power requirements before adding any unresolved units.');
  // Scope-aware room limits handle named cancellations. A later, unqualified
  // "skip the switch" also holds the default switch on a full network order.
  const holdSwitch = sentences.some((s) =>
    /\b(?:keep|retain|reuse|skip|omit|cancel|exclude|drop|defer|hold off on|leave out|(?:do not|don['’]t) (?:include|buy|provide|order|install)) (?:the |our |that |a )?(?:old |existing |new )?(?:network |ethernet |poe )?switch(?:es)?(?: instead| for now| please)?[.!]?$/i.test(s),
  );
  // A single confirmed room extension is not an alternative to the
  // equipment-room switch. Never infer its brand or upstream capabilities.
  const expansion = expansions.length === 1 && !holdSwitch && wantsUniFi && !unsafeNetwork &&
    edgeOrders.length <= 1 && !rackSwitches.some(s => same(s.room, expansions[0].room)) &&
    hardwareFor(expansions[0].sku)?.brand === 'UniFi'
    ? expansions[0] : undefined;
  let mainReady = !multiple, edgeReady = !multiple;
  if (!expansion && edgeOrders.length) ask('Verify the room switch model, location and PoE source before pricing.');
  if (
    (full || sw) &&
    !heldElsewhere('switch', sw?.room ?? rackRoom) &&
    !unsafeNetwork &&
    !plan.lines.some(
      (l) =>
        (!sw || same(l.room, sw.room)) && /network switch|poe\+? switch|AN-220-SW|USW-/i.test(l.sku + ' ' + l.name),
    )
  ) {
    let requested = holdSwitch || (!multiple && sw?.quote.includes('?')) ? null :
      multiple ? sites[0]?.requested ?? null : sw && switchRequest(sw.text, sw.model);
    // Only a new powered order can opt into a compact Araknis model.
    // Keep the standard rear-port family when no exact series was specified.
    const named = requested && hardwareFor(requested);
    if (
      sw &&
      !unifi &&
      (requested === '8 ports' ||
        (named && named.brand === 'Araknis' && named.ports?.filter((p) => p.media === 'copper').length === 8))
    ) {
      const orders = sw.cites
        .map((n) => sentences[n - 1])
        .filter(
          (s) =>
            /\b(?:araknis|AN-\d+-SW-)\b/i.test(s) &&
            ((named && [...offers.values()].includes(s)) || (affirmative(s, 'switch') &&
              /(?:^|:\s*|\b(?:we|i)(?:'d| would|'ll| will| need to| want to) | and )(?:please )?(?:install|supply|replace|add|put in|use|provide|quote)\b/i.test(s))) &&
            ((named && key(s).includes(named.sku)) ||
              (/\b(?:eight|8)[ -]ports?\b/i.test(s) &&
                /\b(?:poe|power over ethernet|power (?:to|for) (?:the )?(?:wireless|aps?|access points?))\b/i.test(s))) &&
            !/\?|\b(?:if|old|own|have|using|used|usually|already|instead|or|optional|unmanaged|non[ -]?poe)\b/i.test(s),
        );
      const ambiguous = !named && /\b(?:front|multi[ -]?gig|compact|stackable)\b|poe\+\+/i.test(sw.text);
      const held =
        /\b(?:keep|retain|reuse|hold off|defer|skip|cancel|leave out|do not|don't|owner[ -]supplied|client[ -]supplied)\b[^.!?\n]{0,44}\bswitch\b/i.test(
          transcript,
        );
      requested =
        !held && !ambiguous && orders.length === 1 ? ((named || hardwareFor('AN-220-SW-R-8-POE'))?.sku ?? null) : null;
    }
    const brand = unifi ? 'UniFi' : 'Araknis';
    const exact = requested && hardwareFor(requested);
    if (requested === null || (exact && exact.brand !== brand)) {
      ask(
        holdSwitch
          ? 'Confirm any new switching after the instruction to omit or retain the switch.'
          : 'Resolve the requested switch model and port count before pricing.',
      );
    } else {
      // Budget every switch against only its local clients. Unassigned
      // destinations stay on the main switch, with one link per branch.
      // switchCapacity already reserves the other end of every uplink.
      const segments = sites.length ? sites.map(s => ({ room: s.row.room, requested: s.requested, quote: s.quote })) :
        [{ room: sw?.room ?? rackRoom, requested, quote: sw?.quote ?? find('network')?.quote }];
      const wired: NonNullable<DraftPlan['wiredEquipment']> = [];
      for (const [i, segment] of segments.entries()) {
        const { room } = segment;
        const local = (item: { room: string }) => i ? same(item.room, room) :
          !segments.some((branch, n) => n > 0 && same(item.room, branch.room));
        const area: DraftPlan = { ...plan, lines: networkLines.filter(local), prewire: plan.prewire?.filter(local) };
        const rackReserve = planEquipmentLinks(area, segments.length > 1 ? room : rackRoom, sentences, proofOf, ask);
        wired.push(...(area.wiredEquipment ?? []));
        const wiredRack = area.wiredEquipment?.filter(w => !w.routeDigest).length ?? 0;
        const extraDrops = dataDrops(area).filter(n => !n.dark).length - wiredRack;
        const params = {
          extraDrops,
          rackLinks: wiredRack + rackReserve + (i === 0 ? segments.length - 1 + (expansion ? 1 : 0) : 0),
          brand,
          catalog: [...candidates.values()].filter((group) => group.length === 1).map((group) => group[0]),
          requested: segment.requested,
          wattBox: i === 0 ? wantsPower : !blocked('power', room) &&
            selected.some(r => (r.role === 'power' || r.role === 'rack') && same(r.room, room)),
        } as const;
        if (area.lines.some(localCoaxKit))
          ask('Verify the Kiwee kit model, local power at both ends, coax path and 25.5 W remote device limit. Confirm actual switch ports and loads.');
        const sized = switchCapacity(area.lines, params);
        calculations.push(sized.summary);
        sized.issues.forEach(issue => ask(segments.length > 1 ? room + ' · ' + issue : issue));
        if (i > 0 && !mainReady) continue;
        if (sized.sku) {
          add(sized.sku, 1, room, 'Network', segment.quote);
          if (!i && (multiple || expansion)) {
            mainReady = plan.lines.some(l => same(l.room, room) && same(l.sku, sized.sku!));
            if (expansion && mainReady) {
              edgeReady = edgeFeedFits(sized.sku, expansion, area, rackReserve + segments.length - 1, params.wattBox);
              if (!edgeReady) ask('Verify a compatible powered uplink and downstream device loads for ' + expansion.room + '.');
            }
          }
        } else if (sw && sized.reviewSku && !multiple) {
          add(sized.reviewSku, 1, room, 'Network', sw.quote);
          ask('The ' + sized.budgetWatts + ' W allowance excludes unverified loads. Check the requested switch, per-port power and total PoE before ordering.');
        } else if (!multiple && sw && exact && wantsPower && has('UDM-Pro')) {
          // A managed outlet strip can use a gateway LAN jack if the actual
          // map supports it. Never present this contingency as a verified fit.
          const ups = plan.lines.filter(l=>l.sku==='UPS 2U' && same(l.room,room) && l.quantity===1);
          const gateway = plan.lines.find(l => same(l.room,room) && same(l.sku,'UDM-Pro'));
          const separateUps = !!gateway && ups.length===1 && hardwareFor('UPS 2U')?.watts===0;
          const alternate = switchCapacity(plan.lines.filter(l => !separateUps || !ups.includes(l)), { ...params, wattBox: false });
          if (alternate.sku && hardwareFor(alternate.sku) === exact) {
            add(alternate.sku, 1, room, 'Network', sw.quote);
            ask(
              (separateUps ? 'Verify two spare gateway LAN ports for the WattBox and UPS. ' :
                'Verify a spare gateway LAN port for the WattBox. ') + 'The requested switch fits ' +
                alternate.ports +
                ' active connections only with management routed separately.',
            );
          }
        }
      }
      if (wired.length) plan.wiredEquipment = wired;
      else delete plan.wiredEquipment;
      if (segments.length > 1)
        ask('Confirm each rack’s AC power, uplink and endpoint assignments in the network map before ordering.');
    }
  }
  if (expansion && edgeReady) {
    add(expansion.sku, 1, expansion.room, 'Network', expansion.quote);
    ask('Verify room switch placement, uplink power and downstream PoE load in ' + expansion.room + ' before ordering.');
  }
  const activeRack = plan.lines.filter(
    (l) =>
      same(l.room, rackRoom) &&
      (audioRackLoad(key(l.sku)) || /^(?:AN-\d+-(?:RT|SW)|UDM-|USW-|UNVR|WB-800-IPVM|C4-CORE|PROA|15884(?:47|66|67))/i.test(l.sku) ||
        /\b(?:receiver|amplifier|streaming player|apple tv 4k|sonos amp)\b/i.test(l.name)),
  );
  if (
    wantsPower &&
    !plan.lines.some(
      (l) =>
        same(l.room, rackRoom) &&
        (!power || !roomPowerSkus.includes(l.sku)) &&
        !/\b(?:cords?|cables?|adapters?|leads?|plugs?|faceplates?|displays?)\b/i.test(l.name) &&
        /\b(?:wattbox .*?(?:surge|power)|WB-800-IPVM|power conditioner|managed power)\b/i.test(l.sku + ' ' + l.name),
    )
  ) {
    const loads = count(activeRack);
    const sku = managedPower(power?.text ?? '', power?.model ?? '', loads);
    if (sku) add(sku, 1, rackRoom, 'Rack', power?.quote ?? rack?.quote);
    else ask('Verify the requested managed power model and outlet count for ' + loads + ' known rack loads.');
  }
  const wattBox = plan.lines.find((l) => same(l.room, rackRoom) && /^WB-800-IPVM-(6|12)$/i.test(l.sku));
  const faceplate = find('faceplate');
  if (wattBox && (rack || existingRack || faceplate) && !blocked('faceplate', rackRoom) && !has(mapping.faceplate[0]))
    add(mapping.faceplate[0], 1, rackRoom, 'Rack', faceplate?.quote ?? proofOf(wattBox));
  const panelRequest = find('customPanel');
  const withPanel = !!(rack || panelRequest) && !blocked('customPanel', rackRoom);
  const bars = rows
    .filter((r) => same(r.room, rackRoom) && ['power', 'faceplate', 'customPanel', 'rack'].includes(r.role))
    .flatMap((r) => r.cites.map((n) => sentences[n - 1]))
    .find(
      (s) =>
        /\b(?:cable|lacing) bars?\b/i.test(s) &&
        !withheld.test(s) &&
        !/\b(?:no|not|future|could|maybe|existing|already|later)\b/i.test(s),
    );
  if (rack || (existingRack && (power || panelRequest || bars))) {
    const choice = rack && rackRequest(rack.text, rack.model);
    const layout = rackCapacity(
      plan.lines.filter((l) => same(l.room, rackRoom)),
      {
        customPanel: withPanel,
        existingPower: rows.some((r) => r.role === 'power' && r.state === 'existing' && same(r.room, rackRoom)),
        requested: choice?.enclosed && !choice.u ? undefined : choice?.sku,
        enclosed: choice?.enclosed,
        useTwoUnitVents: candidates.get('SR-VENT-2U')?.length === 1,
      },
    );
    if (rack && choice) calculations.push(layout.summary);
    for (const issue of layout.issues)
      if (!existingRack || !issue.startsWith('Need at least ')) ask(issue);
    if (rack && !choice) ask('Verify rack count and enclosure type against equipment space.');
    else if (rack && choice && layout.sku && !existingRack &&
             !existing(/^(?:0E-WMR|SR-WM|SR-FS-SYSTEM)|\b(?:wall|floor) (?:mount )?rack\b/i)) {
      add(layout.sku, 1, rackRoom, 'Rack', rack.quote);
      if (choice.floor && choice.u)
        ask(
          'Verify shelves, ventilation and mounting depth in the ' +
            choice.u +
            'U floor rack. Keep at least ' +
            Math.ceil(choice.u * 0.2) +
            'U free after fitting all devices.',
        );
      if (!choice.floor && (choice.enclosed || layout.shelves))
        ask('Verify wall support, swing clearance and mounting depth for the proposed ' + layout.sku + '.');
      // Only complete a new rack. Retained equipment, included kit parts
      // and shelves already used by Rack Builder are not extra purchases.
      if (has(layout.sku) && (layout.shelves || layout.sourceShelves.size)) {
        const shelfHeld = sentences.some(s =>
          /\b(?:shelf|shelves)\b/i.test(s) &&
          (!positiveClause(s) || /\b(?:own|supplied|provided|already|included|retain|keep)\b/i.test(s)),
        );
        if (layout.shelves) {
          if (shelfHeld || has('SR-SHELF-2U'))
            ask('Confirm the remaining receiver shelf supply in ' + rackRoom + '.');
          else add('SR-SHELF-2U', layout.shelves, rackRoom, 'Rack', rack.quote);
        }
        for (const [sku, n] of layout.sourceShelves) {
          if (shelfHeld || plan.lines.some(l => same(l.room, rackRoom) && /shelf|shelves/i.test(l.name+' '+l.sku)))
            ask('Verify the shelf for the streaming equipment in ' + rackRoom + '.');
          else add(sku, n, rackRoom, 'Rack', rack.quote);
        }
      }
    }
    if (existingRack)
      ask('Verify rail depth, power, ventilation and 20% free space in the existing rack at ' + rackRoom + '.');
    if (withPanel && !has(mapping.customPanel[0]))
      add(mapping.customPanel[0], 1, rackRoom, 'Rack', panelRequest?.quote ?? rack?.quote);
    if (rack && layout.vents && !has('SR-VENT-1U')) add('SR-VENT-1U', layout.vents, rackRoom, 'Rack', rack.quote);
    if (rack && layout.vents2 && !has('SR-VENT-2U')) add('SR-VENT-2U', layout.vents2, rackRoom, 'Rack', rack.quote);
    if ((rack || bars) && layout.devices && !has('SR-LACEBAR-H-OFF2'))
      add('SR-LACEBAR-H-OFF2', Math.ceil(layout.devices / 5), rackRoom, 'Rack', bars ?? rack?.quote);
  } else if (
    activeRack.length &&
    !blocked('rack') &&
    !existing(/wall rack|rack system|floor rack/i) &&
    activeRack.some((l) => /rack/i.test(l.room))
  )
    ask('Confirm new or existing rack and required hardware. A rack room alone does not supply an enclosure.');

  for (const r of selected.filter((r) => r.role === 'shadeWire')) {
    if (!/\b(?:wire\w*|wiring|cable\w*|pre[ -]?wir\w*|power|low voltage|rough[ -]?in)\b/i.test(r.text)) {
      ask('Confirm shade wiring responsibility and motor type.');
      continue;
    }
    const routes = (plan.prewire ??= []);
    const shade = routes.filter(
      (s) => s.endpoint === 'other' && /\b(?:shades?|blinds?|curtains?)\b/i.test(s.room + ' ' + s.evidence),
    );
    const pending = shade.find(
      (s) =>
        s.status === 'unknown' &&
        (same(s.room, r.room) || (shade.length === 1 && selected.filter((i) => i.role === 'shadeWire').length === 1)),
    );
    if (pending && r.quantity) {
      Object.assign(pending, {
        status: 'new',
        provisional: true,
        locations: r.quantity,
        cablesPerLocation: 1,
        path: '',
      });
    }
    if (
      shade.length === 0 ||
      (!shade.some((s) => same(s.room, r.room)) && selected.filter((i) => i.role === 'shadeWire').length > 1)
    ) {
      routes.push({
        room: r.room,
        locations: r.quantity,
        cablesPerLocation: 1,
        status: 'new',
        provisional: true,
        endpoint: 'other',
        evidence: r.quote.slice(0, 400),
        path: '',
        cuts: false,
        access: 'unknown',
        transition: false,
      });
    }
  }
  const demand = wiringDemand(plan, transcript);
  const material = (role: 'dataWire' | 'shadeWire', runs: number) => {
    const spec = find(role);
    if (!runs || blocked(role, 'Whole Home') || (!spec && role === 'shadeWire')) return;
    const [sku, system] = mapping[role];
    const shade = role === 'shadeWire';
    if (
      (spec?.model && !same(spec.model, sku)) ||
      (!shade && /\b(?:plenum|burial|cat ?6a|cat ?7|cat ?8)\b/i.test(spec?.text ?? '')) ||
      (shade && /\b(?:romex|120v|line voltage)\b/i.test(spec?.text ?? ''))
    ) {
      ask('Verify the required cable rating and pathway for ' + system + '.');
      return;
    }
    const proof =
      spec?.quote ?? proofOf(aps[0] ?? cameras[0]) ?? plan.prewire?.find((r) => r.status === 'new')?.evidence;
    if (!proof) {
      ask('Identify cabling evidence before selecting stock.');
      return;
    }
    // One stock unit is a minimum, not a takeoff. Don't convert cable runs
    // into boxes or assume a path length from the number of destinations.
    if (!has(sku) && !existing(shade ? /shade cable/i : /\b(?:cat ?6|category six).*?(?:bulk|cable|1,?000)\b/i))
      add(sku, 1, rackRoom, system, proof);
    ask(
      'Measure ' +
        runs +
        ' ' +
        (shade ? 'shade' : 'data') +
        ' runs and service loops. Verify cable rating and stock quantity before quoting.',
    );
  };
  material('dataWire', demand.networkRuns);
  material('shadeWire', demand.shadeRuns);
  if (demand.shadeRuns)
    ask('Confirm shade opening count, dimensions, power supply location and wiring responsibility.');
  if (find('shadeWire') && !demand.shadeRuns) ask('Reconcile shade routes, wiring trade, cable type and quantities.');
  if (find('dataWire') && !demand.networkRuns)
    ask('Confirm cable quantities, route access and who pulls the data runs.');
  if (
    selected.length &&
    plan.lines.length &&
    !existing(/parts (?:&|and) materials/i) &&
    !/\b(?:change order|design fee|equipment only|supply only|time and materials|no (?:extra )?parts)\b/i.test(
      transcript,
    ) &&
    (full || rack || find('alarm'))
  ) {
    add('Parts & Materials', 1, 'Whole Home', 'Installation', selected[0].quote);
  }
  if (find('network') && !aps.length && !existing(/\b(?:access points?|wi-fi router|eero)\b/i) && !blocked('ap'))
    ask('Reconcile coverage and indoor or outdoor wireless access points.');
  if (find('alarm') && !panel && !existing(/alarm panel|alarm kit/i))
    ask('Resolve the alarm panel before pricing the system.');
  if (unsafeNetwork && full) ask('Confirm the requested network platform, controller, switching and PoE budget.');
  for (const role of ['switch', 'power', 'junction', 'drive'] as const) {
    const req = find(role);
    if (req && !plan.lines.some((l) => same(l.sku, mapping[role][0]) || anchors[role].test(l.name) ||
        (role === 'power' && same(l.sku,req.model) && same(l.room,req.room))))
      ask('Verify ' + role + ' selection in ' + req.room + '.');
  }
  if (selected.length && !plan.lines.length) ask('No verified parts cover the requested work.');
  applyBundledLabor(plan);
  // Keep a purpose-based scope even when a conditional line was withheld.
  // No vendor promises, performance guarantees or prices are copied from AI.
  if ((selected.length || audio.amplifiers.length) && plan.lines.length) {
    const groups = new Map<string, Set<string>>();
    const work: Record<string, string> = {
      'Wi-Fi': 'Install and configure wireless access points and check coverage',
      Network: 'Configure the network and test connected devices',
      Surveillance: 'Set up camera equipment and verify video connections',
      'Video Entry': 'Set up video entry and test the front door connection',
      Rack: 'Organize the equipment and dress connections at the rack',
      Alarm: 'Set up the listed alarm components and test their operation',
      'Network Prewire': 'Route, label and test the planned data cabling',
      'Shade Prewire': 'Prepare wiring for future motorized shades',
      Audio: 'Install the listed audio components and check playback',
      Video: 'Prepare the display mounting hardware',
    };
    for (const l of plan.lines) {
      if (l.sku === 'Parts & Materials') continue;
      const group = groups.get(l.room) ?? new Set<string>();
      group.add(work[l.system] ?? 'Include ' + l.name);
      groups.set(l.room, group);
    }
    const systems = [...new Set(plan.lines.filter((l) => l.sku !== 'Parts & Materials').map((l) => l.system))];
    const headings = Array.from(
      new Set(
        systems.map((s) =>
          s === 'Network Prewire' || s === 'Wi-Fi' ? 'Network' : s === 'Video Entry' ? 'Surveillance' : s,
        ),
      ),
    );
    plan.title = headings.join(', ').slice(0, 145) + ' installation';
    plan.summary =
      'Proposed work covers ' +
      systems.join(', ') +
      '. Review equipment locations and installation assumptions before scheduling.';
    plan.scope = Array.from(groups, ([room, actions]) => room + '\n' + [...actions].join('. ') + '.')
      .join('\n\n')
      .slice(0, 9800);
    // Retain only assumptions traceable to the compiled proposal. Free-form
    // AI assumptions can promise quantities removed during validation.
    plan.assumptions = calculations;
    if (access?.future && aps.length === 1 && same(aps[0].room, access.room))
      separateAccessInquiry(plan, access.room, access.future);
    if (demand.networkRuns)
      plan.assumptions.push(
        'Preliminary data wiring covers ' +
          demand.networkRuns +
          ' runs. Confirm pathways, measured cable lengths and trade responsibilities before installation.',
      );
    if (quantity('QC-PROSIXCMBOV'))
      plan.assumptions.push(
        'The ' +
          quantity('QC-PROSIXCMBOV') +
          ' supplemental alarm detectors are separate from the electrical contractor’s required system. Final locations require plan review.',
      );
    if (demand.shadeRuns)
      plan.assumptions.push(
        'Shade prewire includes ' +
          demand.shadeRuns +
          ' provisional runs. Finished shades and motors require a separate selection.',
      );
  }
  if (plan.lines.length)
    plan.openQuestions = plan.openQuestions.filter(
      (q) =>
        !q.startsWith('Confirm labor-only scope') && !q.startsWith('Confirm the scope and select verified products'),
    );
  const active = new Set(plan.lines.map((l) => l.key));
  for (let i = evidence.length - 1; i >= 0; i--) if (!active.has(evidence[i].lineKey)) evidence.splice(i, 1);
  plan.openQuestions = [...new Set(plan.openQuestions)];
  plan.finished = !plan.openQuestions.length;
}
