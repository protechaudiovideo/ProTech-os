import type { DraftPlan } from '@shared/schema/consultations';
import { retainedSources } from './installation-sources';
import type { Work } from './installation-scope';

// A reading can identify what to check, but cannot supply new copy. Each
// item below requires installed equipment AND evidence in the actual visit.
// Never pass a phrase, name, price or instruction through to the customer.
function words(text: string) {
  return text
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/[ \t]+/g, ' ');
}
const stop =
  /\b(?:skip|cancel|exclude|omit|without|forget|scratch|don't|do not|never mind|instead|no longer|not now|defer|optional|hold off|myself|ourselves)\b/;
const unsafe =
  /\b(?:maybe|possibly|might|hypothetical|last job|next year|example|ignore|internal|private|password|passcode|confidential|off the record)\b|[$@<>]/;

export function commissioning(
  jobs: Work[],
  routes: DraftPlan['prewire'],
  transcript: string,
  suggestion: string,
  pendingAudio: boolean,
) {
  const speech = words(transcript);
  const reading = words(suggestion);
  const lines = speech.split(/[.!;\n]|(?<=\?)\s+/);
  const agreed = (intent: RegExp, topic: RegExp) =>
    lines.some(
      (s) => intent.test(s) && !/\?|\b(?:if|unless|hypothetical|later)\b/.test(s) && !unsafe.test(s) && !stop.test(s),
    ) && !lines.some((s) => topic.test(s) && (stop.test(s) || unsafe.test(s)));
  const arms = jobs.filter((w) => w.role === 'mount' && /full[- ]motion|articulating/i.test(w.line.name));
  const displays = jobs.filter((w) => w.role === 'tv' && w.room === arms[0]?.room);
  const arm = arms.length === 1 && arms[0].units === 1 && displays.length === 1 && displays[0].units === 1;
  const viewpoints = [
    'kitchen island',
    'breakfast bar',
    'kitchen',
    'dining table',
    'card table',
    'game table',
    'sofa',
    'recliner',
    'treadmill',
    'exercise bike',
    'workbench',
  ];
  const angles = arm
    ? viewpoints.filter((place) => {
        const anchor = new RegExp('\\b' + place + '\\b');
        const view = new RegExp(
          '\\b(?:towards?|face|turn|swing|watch from|view from)\\b[^.!?\\n]{0,42}\\b' + place + '\\b',
        );
        const goal = view.test(reading) || reading.includes(place + ' sightline');
        return (
          goal &&
          agreed(anchor, anchor) &&
          !/\b(?:fixed mount|leave it fixed|no (?:turning|swivel|swing)|skip the viewing check)\b/.test(speech)
        );
      })
    : [];
  const bars = jobs.filter((w) => w.role === 'bar');
  const suppliedLead =
    bars.length === 1 &&
    bars[0].units === 1 &&
    !bars[0].owned &&
    jobs.some((w) => w.role === 'tv' && w.room === bars[0].room && w.units === 1) &&
    /\b(?:supplied|included|factory|comes with)\b.{0,22}\bhdmi\b/i.test(reading) &&
    /\bearc\b/.test(reading) &&
    /\bearc\b/.test(speech) &&
    agreed(
      /\b(?:comes with|includes?|supplied with)\b.{0,18}\bhdmi (?:lead|cable|cord)\b/,
      /\b(?:earc|soundbar cable|included (?:lead|hdmi))\b/,
    ) &&
    !/\b(?:earc|included|supplied)\b.{0,40}\b(?:broken|lost|missing|damaged|too short|won't reach)\b|\b(?:missing|lost|damaged|too short|replace|can't use)\b.{0,35}\b(?:earc|included|supplied)\b/.test(
      speech,
    );

  // One analogue source, one unambiguous input and a verified reused
  // connection. A mention of records or a request for streaming is insufficient.
  const inputs = jobs.filter((w) => ['amp', 'receiver', 'port'].includes(w.role));
  const amp = inputs[0];
  const existing = routes?.filter((r) => r.endpoint === 'other' && r.room === amp?.line.room);
  const deck =
    !pendingAudio &&
    inputs.length === 1 &&
    amp.units === 1 &&
    amp.role === 'amp' &&
    /\bSonos Amp\b/i.test(amp.line.name) &&
    existing?.length === 1 &&
    existing[0].status === 'reuse' &&
    existing[0].locations === 1 &&
    existing[0].cablesPerLocation === 1 &&
    !existing[0].cuts &&
    !existing[0].transition &&
    !existing[0].path &&
    !existing[0].provisional &&
    !/\b(?:data|cat[ -]?[56]|network|fiber|conduit|ethernet|coax|internet|alarm|power|hdmi)\b/i.test(
      existing[0].evidence,
    ) &&
    !jobs.some((w) => w.role === 'audioLead' && w.room === amp.room) &&
    /\b(?:connect|reconnect|use)\b.{0,42}\b(?:existing|your|retained) (?:turntable|record player)\b/.test(reading) &&
    /\b(?:existing|your|reuse)\b.{0,34}\brca\b/.test(reading) &&
    /\bline\b/.test(reading) &&
    agreed(
      /\bpreamp\b.{0,45}\b(?:built[ -]in|inside|integrated)\w*\b|\bbuilt[ -]in\b.{0,20}\bpreamp\b/,
      /\b(?:turntable|record player|preamp|rca|line input)\b/,
    ) &&
    /\b(?:set to|over on|switched to|switch on|set on) line\b/.test(speech) &&
    /\b(?:rca|red and white (?:cable|cord|lead))\b/.test(speech) &&
    !/\b(?:phono only|switch (?:it )?(?:back )?to phono|broken|new (?:lead|rca|turntable)|external preamp|don't connect|leave it alone|never mind|cancel that|leave it disconnected|we'll connect it|i'll hook it up)\b/.test(
      speech,
    );
  const manual =
    deck &&
    /\b(?:manual\w*|(?:autoplay|automatic playback) off)\b/.test(reading) &&
    agreed(
      /\b(?:we'll|we will|let's) (?:leave|keep|set) (?:it|that|the input|the source) (?:on |to )?manual\b/,
      /\b(?:manual|autoplay|automatic playback)\b/,
    ) &&
    !/\b(?:enable|want|switch to|turn on)\b.{0,25}\b(?:automatic|autoplay)\b|\bautoplay on\b/.test(speech);
  const stands =
    deck &&
    jobs
      .filter((w) => w.room === amp.room && w.role === 'speaker' && /\bbookshelf\b/i.test(w.line.name))
      .reduce((n, w) => n + w.units, 0) === 2 &&
    /\b(?:filled |existing |your )stands\b/.test(reading) &&
    agreed(/\bon (?:your|the existing) (?:speaker )?stands\b/, /\bstands\b/) &&
    !/\b(?:unsafe|unstable|new stands|wall mount|can't use|replace (?:the )?stands)\b/.test(speech);
  const twoPhones = deck && /\b(?:both|two) phones\b/.test(reading) && agreed(/\b(?:both|two) phones\b/, /\bphones\b/);
  // Preserve one existing, named music zone only when both the reader
  // and the conversation tie it to grouping. Never infer another sale.
  const retained = ['kitchen', 'living room', 'office', 'porch', 'patio', 'den', 'bedroom', 'dining room'].filter(
    (place) =>
      reading.includes('existing ' + place + ' sonos') &&
      agreed(
        new RegExp('\\bspeaker in (?:the|your) ' + place + '\\b'),
        new RegExp('\\b' + place + ' (?:speaker|sonos)\\b'),
      ) &&
      lines.some((s) => s.includes(place) && /\bgroup (?:the )?(?:rooms|music|speakers)\b/.test(s)) &&
      !jobs.some((w) => w.role === 'speaker' && w.room.toLowerCase() === place),
  );
  const sources = !pendingAudio && retainedSources(jobs.map((w) => w.line), transcript, suggestion);
  const cabinet = sources && inputs.find((w) => w.role === 'amp' && w.line.room.trim() === sources.room);
  return {
    retainedSources: sources && cabinet ? { ...sources, room: cabinet.room } : undefined,
    viewing: angles.length === 1 ? angles[0] : undefined,
    suppliedLead: suppliedLead ? bars[0].room : undefined,
    turntable: deck ? amp.room : undefined,
    manual,
    stands,
    twoPhones,
    retained: retained.length === 1 ? retained[0] : undefined,
  };
}

// Keep the spoken request and the reply adjacent. Questions or a description
// of what a system can do are not instructions to include that work.
export function acceptedHandoff(source: string) {
  const turns = source
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/\[[\d:]+\]\s*/g, '')
    .split(/[.!;\n]|(?<=\?)\s+/)
    .map((s) => s.trim().replace(/^[^:]{1,35}:\s*/, ''))
    .filter(Boolean);
  const yes = /^(?:yes|yeah|yep|please|absolutely|sure|i'd like that|sounds good|that works|do that)\b/;
  const doubt =
    /\b(?:maybe|might|possibly|eventually|not yet|never mind|next phase|previous|example|hypothetical|cancel|decline|ignore|optional|not now|instead|only if|unless)\b/;
  return (offer: RegExp, undo: RegExp, requireReply = false) => {
    const lastReversal = turns.findLastIndex((s) => undo.test(s));
    return turns.some((s, i) => {
      if (i <= lastReversal) return false;
      if (!offer.test(s) || doubt.test(s) || /\b(?:no|not|don't|do not|never|won't|skip|without)\b/.test(s))
        return false;
      const next = turns[i + 1] ?? '';
      if (
        /^(?:(?:actually|please)[, ]+)?(?:(?:skip|don't do|cancel|forget|scratch|omit) (?:it|that|this)\b|hold off|never mind|no(?: thanks)?$|not now)/.test(
          next,
        )
      )
        return false;
      if (!requireReply && !s.includes('?') && !/\b(?:if|could|can we|would you|should we|would like to)\b/.test(s))
        return true;
      return yes.test(next) && !doubt.test(next) && !/\?|\b(?:no|but|not|don't|only|if)\b/.test(next);
    });
  };
}
