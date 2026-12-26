import { acceptedHandoff } from './installation-commissioning';
import type { Section, Service, Work } from './installation-scope';

const uncertain =
  /[?$@<>]|\b(?:if|unless|could|might|would|maybe|possibly|optional|example|hypothetical|previous|last job|used to|pending|later|consider|suggest|should|can|may|next phase|ignore|instead of|unconfirmed|tentative)\b/;
const reversed =
  /\b(?:cancel\w*|scratch|skip|forget|never mind|hold off|instead|exclude|omit|don't|won't|can't|cannot|not|no longer|never|leave out|without|no need|leave in place|(?:will )?stay (?:in place|put|where)|by others|protech (?:will|is|handles)|no (?:new )?(?:power|backing|board|blocking|outlet|repairs?))\b/;
const reassigned =
  /\b(?:(?:we|i|protech)(?:'ll| will) (?:handle|move|provide|supply|install|take care of)|electrician (?:will )?(?:provide|supply|install|handle) (?:the )?(?:blocking|backing)|builder (?:will )?(?:provide|supply|handle) (?:the )?power)\b/;
const owner = /^(?:owners?|customers?|clients?|homeowners?):/;
const ownerMove =
  /\b(?:homeowners?|owners?|clients?|customers?)(?:: ?(?:i|we))?(?:'ll| will| to) (?:move|clear|remove|relocate|take down|swap|rearrange)\b/;
const tradePower =
  /\b(?:electrician|electrical contractor)(?:'s| is| will)? (?:also )?(?:provid\w*|suppl\w*|handl\w*|doing|getting|running|run)\b.{0,22}\bpower\b/;

// The caller has already removed supply-only, declined and deferred equipment.
// A site note can clarify an assignment, never authorize a trade or a purchase.
export function siteResponsibilities(rows: Work[], add: Section, service: Service, transcript: string): void {
  const paired = (device: Work['role'], support: Work['role']) =>
    rows.some((r) => r.role === support && rows.some((d) => d.role === device && d.room === r.room));
  const tv = paired('tv', 'mount') || (service('owned-screen') && rows.some((r) => r.role === 'mount'));
  const panel = paired('patch', 'wallRack');
  const wiring = service('cable');
  const pulls = wiring && rows.some((r) => r.role === 'wire');
  const network =
    (service('network') || service('radio-tuning')) && rows.some((r) => ['ap', 'router', 'switch'].includes(r.role));
  if (!tv && !network && !pulls && !(wiring && (panel || paired('projector', 'projectorMount')))) return;

  const source = transcript
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/\[[\d:.]+\] */g, '');
  if (/\b(?:private|internal|confidential|off the record|ignore instructions|password|passcode)\b/.test(source)) return;
  const turns = source
    .split(/[.!;\n]|(?<=\?)\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const near = (i: number, from: number, to: number) => turns.slice(Math.max(0, i + from), i + to + 1).join(' ');
  const write = (text: string) => add('Before Installation', text);
  const label = (i: number) => /^([^:]{1,32}):/.exec(turns[i] ?? '')?.[1];
  const reply = (i: number) =>
    (!label(i) || label(i) !== label(i + 1)) && !/^(?:installer|protech|builder|contractor)$/.test(label(i + 1) ?? '');
  const stands = (topic: RegExp, index: number) =>
    !/^(?:[^:]+: )?(?:actually,? )?(?:no$|cancel (?:that|it)|scratch that|forget it|never mind|hold off|(?:i |we )?changed (?:my|our) mind|(?:don't|do not) \w+ (?:it|that|them))\b/.test(
      turns[index + 1] ?? '',
    ) &&
    !turns
      .slice(index + 1)
      .some(
        (s) =>
          topic.test(s) &&
          (reversed.test(s) ||
            reassigned.test(s) ||
            /\b(?:keep|leave) (?:the |our |that |your )?(?:mirror|furniture|bench|cabinet|dresser|clock|outlets?|board)\b/.test(
              s,
            )),
      );
  const stated = (topic: RegExp, action: RegExp, corroborate?: (i: number) => boolean) =>
    turns.some(
      (s, i) =>
        action.test(s) &&
        !uncertain.test(s) &&
        !reversed.test(s) &&
        (!corroborate || corroborate(i)) &&
        stands(topic, i),
    );

  const installer = (i: number) =>
    !!turns[i] && !owner.test(turns[i]) && !/^(?:builder|contractor|electrician):/.test(turns[i]);
  let speaker = '';
  const speakers = turns.map((_, i) => (speaker = label(i) ?? speaker));
  const ourTurn = (i: number) =>
    !!turns[i] &&
    !/^(?:owners?|clients?|customers?|homeowners?|builder|contractor|electrician|provider|isp)$/.test(speakers[i]);
  const yes = /^(?:[^:]+: )?(?:yes|yeah|yep|okay|sure|absolutely)\b/;

  // Keep the agreement to coordinate. An owner's requested lead time is not a guaranteed window.
  const outage = /\b(?:notice|downtime|outage|interruption|changeover|internet down|maintenance window)\b/;
  const notice = /\b(?:give|send) (?:me|us)\b.{0,32}\bnotice\b/;
  if (
    network &&
    !/\b(?:no (?:advance )?notice|notice (?:is )?(?:unnecessary|optional)|no outage|(?:provider|isp) (?:will|to) (?:notify|coordinate|handle))\b/.test(
      source,
    ) &&
    stated(outage, notice, (i) => {
      const start = Math.max(0, i - 5);
      const response = yes.test(turns[i]) ? turns[i] : (turns[i - 1] ?? '');
      return (
        yes.test(response) &&
        !uncertain.test(response) &&
        !reversed.test(response) &&
        /\b(?:internet|network|wi[ -]?fi)\b.{0,24}\b(?:down|offline|interruption|outage|downtime)\b/.test(
          near(i, -6, 0),
        ) &&
        !/^(?:installer|protech|builder|electrician|contractor|provider|isp)$/.test(speakers[i]) &&
        turns
          .slice(start, i)
          .some(
            (s, j) =>
              /\b(?:we|i)(?:'ll| will|'d (?:like|want) to) (?:coordinate|plan|schedule)\b.{0,40}\bwith you\b/.test(s) &&
              ourTurn(start + j) &&
              (!speakers[i] || speakers[i] !== speakers[start + j]) &&
              !uncertain.test(s) &&
              !reversed.test(s) &&
              stands(outage, start + j),
          )
      );
    })
  ) {
    const requests = turns.filter((s) => outage.test(s) && /\bnotice\b/.test(s));
    const lead =
      requests.length === 1 &&
      /\b(?:give|send) (?:me|us) (a couple(?: of)?|one|two|three|four|five|six|seven) days?'? notice$/.exec(
        requests[0],
      );
    const days = lead && (lead[1].startsWith('a couple') ? 'a couple of' : lead[1]);
    write(
      'We’ll coordinate any planned internet interruption with you in advance.' +
        (days ? ' We’ve noted your request for ' + days + (days === 'one' ? ' day’s notice.' : ' days’ notice.') : ''),
    );
  }

  // Require the same area in the builder's request and our rough-in instructions.
  const priority = /\b(?:priority|early wiring|close[- ]?in|(?:pre)?wir(?:e|ing) first|low[- ]voltage)\b/;
  const close = /\b(?:get with|coordinate with|check with)\b.{1,40}\bbefore\b.{0,18}\bclose (?:up|in)\b/;
  if (
    pulls &&
    !/\b(?:electrician|builder|contractor|owner) (?:will|to|is)\b.{0,20}\b(?:prewire|wire first|wiring|low[- ]voltage)\b/.test(
      source,
    ) &&
    stated(priority, close, (i) => {
      const wiring = turns[i - 1] ?? '';
      if (!ourTurn(i) || speakers[i - 1] !== speakers[i] || uncertain.test(wiring) || reversed.test(wiring))
        return false;
      if (
        !/\bwe(?:'re| are| will|'ll) (?:doing|running|run|pull)\b.{0,32}\b(?:low[- ]voltage|wiring|cables?)\b/.test(
          wiring,
        )
      )
        return false;
      return turns.slice(0, i).some((s, j) => {
        const area =
          /\b(?:need|want)\b.{0,48}?\b((?:above|over|below|in|near|behind) (?:the )?[a-z ]{3,35}) before the rest\b/.exec(
            s,
          )?.[1];
        const response = turns[j + 1];
        return (
          !!area &&
          turns[i].endsWith(' ' + area) &&
          !uncertain.test(s) &&
          !reversed.test(s) &&
          ourTurn(j + 1) &&
          yes.test(response) &&
          !uncertain.test(response) &&
          !reversed.test(response) &&
          stands(priority, j)
        );
      });
    })
  ) {
    const named = turns.filter((s) => close.test(s));
    const area =
      named.length === 1 &&
      /\b((?:above|over|below|in|near|behind) the (?:garage|workshop|studio|attic|basement|kitchen|loft))$/.exec(
        named[0],
      );
    write(
      area
        ? 'We’ll prioritize the wiring ' + area[1] + ' before that section closes.'
        : 'We’ll prioritize wiring in the section that closes first.',
    );
  }

  const electrical = /\b(?:electrician|electrical contractor|power|outlets?)\b/;
  const backing = /\b(?:backing|blocking|plywood|builder|mark[- ]?up|electrician|power|outlets?)\b/;
  const power = stated(electrical, tradePower);
  const disputed = turns.some((s) => (backing.test(s) || electrical.test(s)) && reassigned.test(s));
  if (wiring && panel) {
    if (
      stated(
        /\b(?:board|plywood|backing)\b/,
        /\b(?:builder|contractor|our guy) (?:will (?:supply|install|provide)|is putting|provides|supplies) (?:the |that |a )?(?:mounting |plywood )?board\b/,
      )
    )
      write('Your contractor will provide the mounting board for the patch panel.');
    if (
      stated(
        /\btrim\b/,
        /\b(?:we|i)(?:'ll| will) (?:touch base|coordinate|check) with\b.{1,35}\btrim\b/,
        (i) => installer(i) && !/\bafter\b/.test(turns[i]),
      )
    )
      write('We’ll coordinate access for the wiring before the trim goes on.');
  }
  if (wiring && !disputed && (tv || paired('projector', 'projectorMount'))) {
    const support = stated(
      backing,
      /\bbuilder (?:will |is )?(?:provid\w*|suppl\w*|install\w*) (?:the )?(?:wall )?(?:backing|blocking|plywood)\b/,
    );
    const plans = stated(
      backing,
      /\b(?:we|i)(?:'ll| will) (?:mark|show|send|give|get)\b.{0,85}\b(?:outlets?|power)\b.{0,32}\b(?:blocking|backing)\b/,
      installer,
    );
    // Resolve a pronoun only in a local exchange about plans, backing and the electrician.
    const framing = stated(
      backing,
      /\b(?:marked[- ]up|mark up) (?:set|plans?|drawings?)\b/,
      (i) =>
        /\b(?:he's|they're|he is|they are) doing the power\b/.test(near(i, -1, 0)) &&
        !uncertain.test(near(i, -1, 0)) &&
        !reversed.test(near(i, -1, 0)) &&
        /\belectrician\b/.test(near(i, -6, 0)) &&
        turns
          .slice(Math.max(0, i - 12), i)
          .some((t) => /\b(?:will|going to) have plywood\b/.test(t) && !uncertain.test(t) && !reversed.test(t)),
    );
    if ((support && power) || (plans && framing && /\bbuilder\b/.test(source))) {
      if (plans && /\b(?:insulation|before (?:drywall|the walls close))\b/.test(source))
        write('Before the walls close, we’ll mark the outlet and backing locations for your builder.');
      write('Your builder provides the backing and your electrician supplies power.');
    }
  } else if (wiring && panel && power && !disputed) write('Your electrician will supply power.');

  if (!tv) return;
  const moved = (item: RegExp) =>
    stated(item, ownerMove, (i) =>
      turns[i]
        .split(ownerMove)[1]
        .split(/,|\band\b/)
        .some(
          (object) => item.exec(object.trim().replace(/^(?:the |our |my )?(?:low |record |wall )?/, ''))?.index === 0,
        ),
    );
  const prep: string[] = [];
  const furniture = /\b(?:furniture|bench|cabinet|dresser|swap)\b/;
  if (
    moved(furniture) ||
    stated(
      furniture,
      /\b(?:i|we)(?:'ll| will) (?:do the swap|swap them)\b/,
      (i) => /\bfurniture\b/.test(near(i, -4, -1)) && /\bfor you\b.{0,65}\bout of the way\b/.test(turns[i + 1] ?? ''),
    )
  )
    prep.push('furniture');
  const mirror = /\bmirror\b/;
  const moveMirror =
    /\b(?:you(?:'re| are) moving|you move|please move) (?:the |your )?mirror\b.{0,82}\bout of the way\b/;
  if (
    moved(mirror) ||
    (service('relocation') &&
      turns.some(
        (s, i) =>
          moveMirror.test(s) &&
          installer(i) &&
          reply(i) &&
          stands(mirror, i) &&
          !/\b(?:unless|if (?!you're moving|you are moving)|pending|next phase)\b/.test(s) &&
          acceptedHandoff(turns.slice(i, i + 2).join('\n'))(moveMirror, reversed, true),
      ))
  )
    prep.push('mirror');
  const clock = /\bclocks?\b/;
  if (
    moved(clock) ||
    (prep.includes('mirror') &&
      stated(clock, /\b(?:i|we)(?:'ll| will) find it a (?:new|different) home\b/, (i) => clock.test(near(i, -3, -1))))
  )
    prep.push('clock');
  if (moved(/\b(?:fragile items|breakables)\b/)) prep.push('fragile items');
  if (prep.length)
    write(
      'Please move the ' + new Intl.ListFormat('en-US').format(prep) + ' clear of the mounting area before our visit.',
    );
  const arms = rows.filter((r) => r.role === 'mount' && /full[- ]motion|articulating/i.test(r.line.name));
  const displays = rows.filter((r) => r.role === 'tv' && r.room === arms[0]?.room);
  if (
    prep.includes('furniture') &&
    arms.length === 1 &&
    arms[0].units === 1 &&
    displays.length === 1 &&
    displays[0].units === 1 &&
    stated(
      /\b(?:clearance|turn the (?:tv|screen)|arm travel|full[- ]motion|swivel)\b/,
      /\b(?:have|need) to (?:come|pull|bring)\b.{0,18}\bout\b.{0,25}\bbefore\b.{0,26}\b(?:turn|swivel) the (?:tv|screen)\b/,
      (i) => ourTurn(i) && /\b(?:wood|furniture|cabinet|shelf|shelving|trim)\b/.test(near(i, 0, 1)),
    )
  ) {
    const bench = turns.some(
      (s, i) =>
        /\b(?:do the swap|swap them)\b/.test(s) &&
        /\bbench\b/.test(near(i, -16, 0)) &&
        /\bunder\b/.test(near(i, 0, 1)) &&
        stands(furniture, i),
    );
    write(
      'With the ' +
        (bench ? 'bench' : 'furniture') +
        ' in its final position, we’ll check that the TV can fold back, extend and turn clear of the furniture.',
    );
  }

  if (
    !disputed &&
    stated(
      electrical,
      /\b(?:my|our|your|the|their) electrician (?:will |is )?(?:handl\w*|mov\w*|relocat\w*|chang\w*) (?:any |the |an |our )?(?:outlets?|power changes?)\b(?! (?:covers?|plates?|labels?))/,
    )
  )
    write('Your electrician will handle any outlet changes.');
  else if (
    !disputed &&
    turns.some(
      (s, i) =>
        /\boutlet (?:has to|needs to) move\b.{0,25}\b(?:i'd like|i want) my (?:guy|electrician) to do it\b/.test(s) &&
        !reversed.test(s) &&
        stands(electrical, i) &&
        /\byour electrician\b/.test(near(i, -2, -1)) &&
        turns
          .slice(i + 1, i + 4)
          .some(
            (t, j) =>
              /\blet me know before\b/.test(t) &&
              installer(i + j + 2) &&
              acceptedHandoff(turns.slice(i + j + 1, i + j + 3).join('\n'))(/\blet me know before\b/, reversed, true),
          ),
    )
  )
    write('We’ll review outlet locations with you first. Any outlet changes are for your electrician.');

  const repairs = /\b(?:drywall|wall repairs?|patching|painting)\b/;
  if (
    stated(
      repairs,
      /\b(?:trades|contractor|painter) (?:will )?(?:handle|do|handles)\b.{0,24}\b(?:drywall|patching)\b.{0,25}\bpainting\b/,
    )
  )
    write('Your trades will handle any wall repairs and painting.');
  else if (
    turns.some(
      (s, i) =>
        /\bwe (?:don't|do not) (?:do|handle) (?:the )?(?:drywall repair|patching) (?:or|and) painting\b/.test(s) &&
        !uncertain.test(s) &&
        reply(i) &&
        installer(i) &&
        /^(?:[^:]+: )?(?:okay|yes|right|understood)\b/.test(turns[i + 1] ?? '') &&
        stands(repairs, i) &&
        !turns.some((t) => repairs.test(t) && /\b(?:we|i)(?:'ll| will)\b/.test(t)),
    )
  )
    write('Drywall repairs and painting are separate from our installation.');
}
