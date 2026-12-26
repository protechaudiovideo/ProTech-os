import type { Section, Service, Work } from './installation-scope';
import { acceptedHandoff, type commissioning } from './installation-commissioning';

type Inputs = ReturnType<typeof commissioning>['retainedSources'];
const split = (s: string) =>
  s
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .split(/[.!;\n]|(?<=\?)\s+/);
const uncertain =
  /\?|\b(?:if|might|maybe|example|optional|future|possibly|hypothetical|last job|ignore|password|confidential|off the record|private|next phase)\b|[$@<>]/;
const veto =
  /\b(?:cancel\w*|no longer|instead|skip|remove|declin\w*|omit|do not|don't|won't|never mind|forget|defer\w*|not now|hold off|exclude|leave out|scratch|no need|by others)\b/;

// Use controlled language and a priced service. A model's rewritten summary
// alone can never promise either a saved setting or an additional visit.
export function sourcePlayback(inputs: Inputs, transcript: string, service: Service) {
  if (!inputs?.lesson || !inputs.turntable || !inputs.cd || !service('retained-sources') || !service('audio-training'))
    return;
  const spoken = split(transcript);
  const personal =
    spoken.some((s) => !uncertain.test(s) && !veto.test(s) && /\b(?:each|both)\b.{0,26}\b(?:own )?phones?\b/.test(s)) &&
    !spoken.some((s) => /\b(?:only one|just one|only my|not both|one phone|my phone only)\b/.test(s));
  return (
    (personal ? 'On your own phones, you’ll' : 'You’ll') +
    ' practice choosing a record or CD, adding a room to the group and taking it out again while the music keeps playing elsewhere. We’ll check the volume in each room together.'
  );
}

export function retainedAudioDetails(
  rows: Work[],
  add: Section,
  service: Service,
  inputs: Inputs,
  transcript: string,
  suggestion: string,
  pendingAudio: boolean,
) {
  const spoken = split(transcript),
    written = split(suggestion);
  const covered = (topic: RegExp, action: RegExp, description: RegExp) =>
    spoken.some((s) => !uncertain.test(s) && !veto.test(s) && action.test(s)) &&
    written.some((s) => !uncertain.test(s) && !veto.test(s) && description.test(s)) &&
    ![...spoken, ...written].some((s) => topic.test(s) && veto.test(s));
  if (service('retained-routing') && rows.some((w) => w.role === 'speaker' && /ceiling/i.test(w.line.name))) {
    const approval = covered(
      /\b(?:cover|template|approval|layout)\w*\b/,
      /\btemplate\b.{0,60}\b(?:okay|approval|approve)\b/,
      /\btemplate\b.{0,80}\b(?:approval|approve|okay)\b/,
    );
    const preserve = covered(
      /\bcovers?\b/,
      /\b(?:leave|keep)\b.{0,40}\bcovers\b/,
      /\b(?:preserve|leave|keep)\b.{0,50}\bcovers\b/,
    );
    const verify = covered(/\b(?:label|identify|tag)\w*\b/, /\b(?:we|i)(?:'ll| will) label\b/, /\blabel\b/);
    add(
      'Wiring and Connections',
      (verify ? 'We’ll label the existing speaker wires and move' : 'We’ll move') +
        ' the two coiled ends to the new ceiling positions through the existing access.' +
        (approval ? ' We’ll check the layout with the speaker template and get your approval before cutting.' : '') +
        (preserve ? ' The original covers will stay in place.' : ''),
    );
  }
  if (pendingAudio) return;
  if (inputs && service('retained-sources') && rows.some((w) => w.role === 'amp' && w.room === inputs.room)) {
    const label =
      inputs.turntable &&
      inputs.cd &&
      covered(
        /\b(?:names?|labels?|inputs?)\b/,
        /\b(?:name|label)\b.{0,64}\brecords\b.{0,35}\bcds\b/,
        /\brecords\b.{0,20}\bcds\b/,
      );
    const connect =
      inputs.turntable && inputs.cd
        ? 'We’ll check the LINE setting on your turntable and connect it to one amplifier. Your CD player will feed the other.'
        : 'We’ll connect your two existing players to separate amplifier inputs.';
    add(
      inputs.room,
      connect +
        (label ? ' We’ll label the inputs “Records” and “CDs”' : ' We’ll label each input') +
        ' and match their levels so the volume stays consistent when you switch sources.' +
        (inputs.manual ? ' Automatic playback will stay off on both inputs.' : ''),
    );
  }
  const outdoor = rows.filter((w) => w.role === 'speaker' && /\boutdoor\b/i.test(w.line.name));
  if (outdoor.length !== 1 || outdoor[0].units !== 2 || outdoor[0].owned) return;
  const anchored =
    covered(
      /\b(?:seal|brackets?|wood|wrap)\b/,
      /\b(?:through|past)\b.{0,26}\bwrap\b.{0,27}\bwood\b.{0,32}\bseal\b/,
      /\b(?:wrap|beam)\b.{0,20}\bwood\b/,
    ) &&
    written.some((s) => /\bseal\b.{0,32}\b(?:openings|penetrations)\b/.test(s)) &&
    spoken.some((s) => /\bbrackets\b.{0,40}\b(?:come with|included)\b/.test(s) && !uncertain.test(s) && !veto.test(s));
  // Keep an agreed site check in the written scope only when it can be tied to
  // one permanent pair. This describes the installation, never another charge.
  const pair = outdoor[0].line;
  if (
    pair.priceCents > 0 &&
    pair.laborHoursPerUnit > 0 &&
    !/\b(?:wireless|portable|battery|move|roam)\b/i.test(pair.name) &&
    !/\b(?:by others|supply[ -]only|optional|defer\w*|pending)\b/i.test(pair.note) &&
    !spoken.some((s) =>
      /\b(?:just deliver|supply only|equipment only|no installation|never mind|cancel that|forget it|scratch that)\b(?!')/.test(
        s,
      ),
    )
  ) {
    // A customer's earlier concern isn't a cancellation of a later, confirmed
    // installation step. A later reversal or an assignment to others is.
    const accepted = acceptedHandoff(
      transcript.replace(/,\s+so\s+(?=there(?:'s|’s| is| are)\s+no\s+(?:openings?|holes?|exposed|open)\b)/gi, '. '),
    );
    let speaker = '';
    const byOthers = spoken.map((s) => {
      speaker = /^\s*(?:\[[\d:.]+\]\s*)?([a-z][\w '-]{0,35}):/.exec(s)?.[1] ?? speaker;
      return /\b(?:homeowners?|owners?|clients?|customers?|builders?|electricians?|contractors?)\b/.test(speaker);
    });
    const finish = (topic: RegExp, offer: RegExp, scope: RegExp) => {
      const cancel = (s: string) =>
        topic.test(s) &&
        (veto.test(s) ||
          /\b(?:can't|cannot|not going to|ourselves|myself|leave it|by the builder|on hold|not required|not necessary|no (?:sealing|labels?|test|check))\b/.test(
            s,
          ));
      const at = spoken.findIndex((s) => offer.test(s) && !uncertain.test(s) && !veto.test(s));
      return (
        at >= 0 &&
        !byOthers[at] &&
        accepted(offer, /\b(?:skip|forget|decline|cancel|omit|defer|don't do|do not do) (?:it|this|that)\b(?!')/) &&
        written.some((s) => scope.test(s) && !uncertain.test(s) && !veto.test(s)) &&
        !spoken.slice(at + 1).some(cancel) &&
        !written.some(cancel)
      );
    };
    const check = finish(
      /\b(?:door|clearance|brackets?|drill\w*)\b/,
      /\b(?:we|i)(?:'ll| will)\b.{0,90}\b(?:open|check|swing)\b.{0,24}\bdoor\b.{0,30}\bbefore\b.{0,17}\bdrill\w*\b/,
      /\bdoor\b.{0,44}\bbefore\b.{0,20}\bdrill\w*\b/,
    );
    if (check) {
      const cover = finish(
        /\b(?:protect|cover|table|floors?)\b/,
        /\bwe(?:'ll| will) (?:protect|cover)\b.{0,16}\btable\b.{0,16}\bfloors?\b/,
        /\b(?:protect|cover)\b.{0,16}\btable\b.{0,16}\bfloors?\b/,
      );
      add(
        'Before Installation',
        (cover ? 'We’ll protect the table and floor. ' : '') +
          'We’ll check the full door swing against the speaker positions before drilling.',
      );
    }
    if (
      !anchored &&
      finish(
        /\b(?:seal\w*|wire entr\w*|openings?|penetrations?)\b/,
        /\bwe(?:'ll| will)\b.{0,35}\b(?:wire|cable)\b.{0,38}\bseal\b/,
        /\bseal\b.{0,33}\b(?:openings?|entries|penetrations?|holes?)\b/,
      )
    )
      add('Speakers and Sound', 'We’ll dress the speaker wires and seal the cable openings.');
    const amps = rows.filter((r) => r.role === 'amp');
    if (
      amps.length === 1 &&
      amps[0].units === 1 &&
      finish(
        /\b(?:labels?|labeling|tag\w*)\b/,
        /\bwe(?:'ll| will) (?:label|tag)\b.{0,15}\b(?:wires|cables|runs)\b.{0,18}\bamp(?:lifier)?\b/,
        /\b(?:label|tag)\b.{0,34}\bspeaker (?:wires|cables|runs)\b.{0,17}\bamp(?:lifier)?\b/,
      )
    )
      add(amps[0].room, 'We’ll label the speaker wires at the amplifier.');
    const outside = /\b(?:flower ?bed|property line|garden path|sidewalk|yard boundary)\b/;
    const listeningSpot =
      /\b(?:let's|we'll|we will) (?:listen|check the sound) from\b.{0,24}\b(?:flower ?bed|property line|garden path|sidewalk|yard boundary)\b/;
    if (
      finish(
        /\b(?:listen (?:from|outside)|volume limit|boundary|property line|flower ?bed|garden path|sidewalk)\b/,
        listeningSpot,
        outside,
      ) &&
      spoken.some(
        (s) =>
          listeningSpot.test(s) &&
          written.some((w) => outside.test(w) && s.match(outside)?.[0] === w.match(outside)?.[0]),
      )
    )
      add(
        'Speakers and Sound',
        'We’ll also listen from outside the seating area with you to check how far the sound carries.',
      );
  }
  if (anchored)
    add(
      'Speakers and Sound',
      'We’ll check for sound wood behind the wrap, fasten the included brackets to it and seal the openings.',
    );
  if (
    service('audio-training') &&
    rows.some((w) => w.role === 'amp' && /Sonos Amp/i.test(w.line.name)) &&
    covered(
      /\b(?:limit|fence|maximum volume)\b/,
      /\b(?:set|agree on) a (?:volume )?limit\b/,
      /\b(?:limit|maximum (?:outdoor |deck )?volume)\b/,
    ) &&
    spoken.some((s) => /\b(?:walk|listen|check)\b.{0,40}\bfence\b/.test(s) && !veto.test(s) && !uncertain.test(s)) &&
    written.some((s) => /\bfence\b/.test(s)) &&
    !spoken.some((s) => /\b(?:no limit|unlimited|leave it uncapped|no maximum)\b/.test(s))
  )
    add(
      'Music Playback',
      'We’ll listen with you at the fence and agree on a maximum volume for the outdoor speakers before setting the limit.',
    );
}
