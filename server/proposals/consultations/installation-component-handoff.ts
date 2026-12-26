import type { PrewireRoute } from '@shared/schema/consultations';
import type { VisitBlocks } from './crew-blocks';
import type { VisitScope } from './crew-visits';
import type { Work } from './installation-scope';
import type { Dialogue } from './installation-visit-handoff';
import { verifiedLocation } from './room-evidence';

const accepts =
  /^(?:yes|absolutely|exactly|sure|right|correct|of course|we will|we'll do that)\b(?![^.!?]*\b(?:unless|except|but|if|not|maybe|later)\b)/;
const copy = (title: string, summary: string, heading: string, work: string, handoff: string): VisitScope => ({
  title,
  summary,
  scope: [heading, work, 'Testing and Handover', handoff].join('\n\n'),
});

// A customer-supplied display and two retained HDMI leads. A discussion of
// moving the soundbar never authorizes a second bracket or new wiring.
export function displayAudio(v: Dialogue, visit: VisitBlocks, evidence: string, reading: string) {
  const leads = /\b(?:both|two|2) (?:existing )?hdmi (?:cords|cables|leads)\b.{0,35}\b(?:in|through) (?:the )?wall\b/i;
  if (
    !/\b(?:show(?:ing)? you|walk(?:ing)? you through|demonstrat\w*)\b.{0,25}\b(?:controls|inputs)\b/.test(
      v.turns[visit.index].text,
    ) ||
    !leads.test(evidence) ||
    !v.owner.some((s) => leads.test(s)) ||
    !v.owner.some((s) => /\b(?:delivered|bought|purchased|our tv|my television)\b/.test(s)) ||
    !v.says(/\b(?:supply|bring|provide)\b.{0,30}\btilt(?:ing)? (?:bracket|mount)\b/) ||
    !v.says(/\b(?:use what you have|reuse (?:both|the|your) (?:existing )?hdmi)\b/) ||
    !v.says(/\breconnect (?:the |your )?apple tv\b/) ||
    !v.says(/\b(?:audio return|return audio|arc|earc)\b/, /\b(?:soundbar|bar)\b/) ||
    !v.says(/\b(?:check|test|verify)\b.{0,35}\bsound\b/, /\b(?:box|apple tv)\b/, /\btv apps\b/) ||
    !v.exchange(false, /\b(?:show|teach) (?:us|me)\b.{0,50}\b(?:back|switch)\b.{0,24}\b(?:box|apple tv)\b/, accepts) ||
    !v.owner.some((s) => /\b(?:leave|keep)\b.{0,18}\b(?:speaker|soundbar|bar)\b.{0,30}\bcabinet\b/.test(s)) ||
    !/\bapple tv\b/.test(reading) ||
    !/\bsoundbar\b/.test(reading) ||
    v.veto(/\b(?:tv|television|mount|bracket|soundbar|hdmi|lesson|controls|audio return|input|apps)\b/)
  )
    return;
  const packing =
    v.owner.some((s) => /\b(?:keep|hang on to)\b.{0,20}\b(?:carton|box)\b.{0,24}\bfoam\b/.test(s)) &&
    /\bfoam\b/.test(reading) &&
    !v.veto(/\b(?:foam|carton)\b/);
  const sealed = v.owner.some((s) => /\b(?:sealed|boxed|unopened) for you\b/.test(s)) && /\bunpack\b/.test(reading);
  return copy(
    'TV Mounting and Soundbar Setup',
    'We’ll mount your TV above the soundbar and show you how to switch back to your Apple TV.',
    'TV and Soundbar',
    (sealed ? 'We’ll unpack your TV and check the wall and bracket fit.' : 'We’ll check the wall and bracket fit.') +
      ' We’ll hang your TV on the tilting mount with clearance above the soundbar. The soundbar stays on the cabinet. ' +
      'We’ll use your two in-wall HDMI cables to reconnect the Apple TV and set up audio return to the soundbar.' +
      (packing ? ' We’ll put the foam back in the carton for you.' : ''),
    'We’ll check sound from the Apple TV and the TV’s built-in apps, then show you how to select the Apple TV input.',
  );
}

// A normal receiver hookup does not include a separate lesson. Its own
// accepted work period must cover guided use after the equipment checks.
export function replacementReceiver(v: Dialogue, visit: VisitBlocks, reading: string) {
  const [install, lesson] = visit.blocks;
  if (
    !lesson ||
    !/\breceiver\b/.test(install.sentence) ||
    !/\b(?:tun\w+|calibrat\w+)\b/.test(install.sentence) ||
    !/\b(?:walk you through|show you|lesson|practice)\b/.test(lesson.sentence) ||
    !v.says(/\b(?:supply|provide)\b/, /\b(?:five point one|5\.1)\b/) ||
    !v.says(/\b(?:five|5)\b/, /\bpowered sub(?:woofer)?\b/) ||
    !v.says(/\b(?:new|replacement) receiver\b/) ||
    !v.exchange(true, /\bcable box\b.{0,28}\bblu[- ]?ray\b/, accepts) ||
    !v.says(
      /\breconnect both (?:players|sources) and (?:the |your )?speakers\b/,
      /\b(?:microphone|mic)\b/,
      /\bcalibrat\w*\b/,
      /\b(?:each|both) (?:inputs?|sources?)\b/,
    ) ||
    !v.says(/\bcontrol\b/, /\bhdmi\b/, /\bpower\b/, /\bvolume\b/, /\bremote\b/) ||
    !v.exchange(false, /\b(?:start\w*|play\w*) (?:a |the )?disc\b.{0,60}\bback to (?:regular |cable )?tv\b/, accepts) ||
    !v.says(/\b(?:hand|give) you the controls\b/) ||
    !/\breceiver\b/.test(reading) ||
    !/\b5\.1\b/.test(reading) ||
    v.veto(
      /\b(?:calibration|tuning|remote|lesson|training|disc|blu[- ]?ray|hdmi|setup|practice|volume|speaker|subwoofer|microphone)\b/,
    )
  )
    return;
  const cabinet =
    v.owner.some((s) => /\b(?:slide|ease|move) it out\b/.test(s)) &&
    v.says(/\b(?:we'll|we will) (?:do that|move it) together\b/) &&
    v.says(/\bcabinet(?:'s| is)? back\b/) &&
    !v.veto(/\bcabinet\b/);
  const setAside = v.exchange(true, /\bwhere\b.{0,32}\bold receiver\b/, /^leave it (?:at|in|on|by)\b/);
  return copy(
    'Surround Receiver Replacement',
    'We’ll reconnect and tune your existing 5.1 system, then help you practice switching between disc playback and cable TV.',
    'Receiver Setup',
    (cabinet ? 'We’ll slide the cabinet out for access and put it back after testing. ' : '') +
      'After checking shelf clearance, we’ll fit the new receiver and reconnect your five speakers, powered subwoofer, TV, cable box and Blu-ray player. ' +
      'We’ll use the receiver’s microphone to calibrate the sound around your seats and test both sources.' +
      (setAside ? ' We’ll set the old receiver aside for you.' : ''),
    'We’ll set up HDMI control and test power and volume with your TV remote. After setup, you’ll practice starting a disc and switching back to cable TV in a separate hands-on lesson.',
  );
}

// An amplifier swap can be entirely covered by product installation labor.
// Require the actual swap order, working speaker pair and wired connection.
// A window for site access supplies neither paid time nor permission.
export function replacementAmp(v: Dialogue, job: Work, routes: PrewireRoute[], reading: string, transcript: string) {
  const speakers = routes.find((r) => r.endpoint === 'speaker');
  const network = routes.find((r) => r.endpoint === 'data');
  if (
    routes.length !== 2 ||
    !speakers ||
    !network ||
    network.room !== job.line.room ||
    speakers.status !== 'reuse' ||
    (speakers.locations ?? 2) !== 2 ||
    (network.locations ?? 1) !== 1 ||
    routes.some(
      (r) =>
        !['reuse', 'unknown'].includes(r.status) ||
        r.provisional ||
        r.cuts ||
        r.transition ||
        r.path ||
        r.access === 'blocked' ||
        (r.cablesPerLocation ?? 1) !== 1 ||
        !r.evidence ||
        !transcript.includes(r.evidence),
    ) ||
    !/\b(?:network|ethernet)\b/i.test(network.evidence) ||
    !/\b(?:sound|play|working)\b/i.test(speakers.evidence) ||
    !/\bsonos amp\b/.test(reading) ||
    !/\b(?:replace\w*|swap|failed)\b/.test(reading) ||
    !v.owner.some((s) => verifiedLocation(job.line.room, s) && /\bshelf\b/.test(s)) ||
    !v.owner.some((s) => /\b(?:got sound|heard music)\b.{0,24}\bboth\b.{0,35}\bwires\b/.test(s)) ||
    !v.exchange(true, /\b(?:network|ethernet) (?:cord|cable)\b.{0,32}\brouter\b/, accepts) ||
    !v.owner.some((s) => /\b(?:used|tested|tried)\b.{0,52}\b(?:worked|works|passed)\b/.test(s)) ||
    !v.says(
      /\b(?:provide|supply|bring)\b.{0,20}\bsonos amp\b/,
      /\b(?:connect|hook)\b.{0,28}\bcable\b/,
      /\bexisting speaker wires\b/,
    ) ||
    !v.says(/\b(?:existing|current) sonos (?:system|app)\b/) ||
    !v.installer.some((s) => verifiedLocation(speakers.room, s) && /\badd\b.{0,32}\bsystem\b/.test(s)) ||
    !v.says(/\bcheck\b.{0,30}\bsound outside\b/, /\bvolume\b.{0,28}\bphone\b/) ||
    !v.says(/\bshow you\b/, /\b(?:separately|by itself|independently)\b/, /\bgroup\b/) ||
    !v.owner.some((s) => /\b(?:go ahead|please)\b.{0,32}\b(?:amp|amplifier)\b.{0,30}\bswap\b/.test(s)) ||
    v.veto(
      /\b(?:speakers?|amp|amplifier|ethernet|network cord|wi[- ]?fi|playback|volume|group|phone|lesson|setup|sonos|swap)\b/,
    )
  )
    return;
  const keep = v.exchange(true, /\btake\b.{0,26}\baway\b/, /^leave it (?:by|near|at|in|on)\b/);
  const recycle = keep && v.owner.some((s) => /\b(?:recycl\w*|electronics collection)\b/.test(s));
  const shelf = /^(?:laundry room|utility room|garage|office|den|study|living room|family room)$/i.test(job.line.room)
    ? ' on the shelf in the ' + job.line.room.toLowerCase()
    : ' on the shelf';
  const zone =
    /^(?:patio|deck|pool|garden|porch|yard|terrace)$/i.test(speakers.room) &&
    v.says(new RegExp('\\bsystem as ' + speakers.room.toLowerCase() + '\\b'))
      ? ' as ' + speakers.room
      : '';
  return copy(
    'Outdoor Audio Setup',
    'We’ll replace the amplifier so you can play music outside on its own or together with another room.',
    'Amplifier Replacement',
    'We’ll fit the Sonos Amp' +
      shelf +
      ' and connect your existing speaker wires and Ethernet cable. We’ll add the outdoor speakers to your Sonos system' +
      zone +
      '.' +
      (keep ? ' We’ll leave the old amplifier with you' + (recycle ? ' for recycling.' : '.') : ''),
    'We’ll test both outdoor speakers and check the volume control on your phone. We’ll show you how to play music outside independently and how to group it with another room.',
  );
}
