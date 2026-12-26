import type { DraftLine } from '@shared/schema/consultations';
import { spokenMeasures } from './installation-ownership';

// A family can agree to hang a TV without knowing its model number. A single,
// ordinary tilt installation has a crew allowance even when it cannot supply
// a catalog identity. Never infer a SKU, a hardware price or a purchasing row.
export function ownedSetup(mount: DraftLine, lines: DraftLine[], transcript: string, scope: string) {
  const room = mount.room.toLowerCase().trim();
  if (!room || mount.quantity !== 1 || !/\btilt(?:ing)?\b/i.test(mount.name) || mount.clientSupplied) return;
  if (
    lines.some(
      (l) =>
        l !== mount &&
        (/\b(?:television|display|projector|tvs?|labor|setup|service)\b/i.test(l.name) ||
          /\b(?:labor|installation service)\b/i.test(l.category)),
    )
  )
    return;
  const words = (s: string) => ' ' + s.replace(/[^a-z0-9]+/g, ' ').trim() + ' ';
  const said = spokenMeasures(transcript);
  const proposed = spokenMeasures(scope);
  if (!words(said).includes(words(room)) || !words(proposed).includes(words(room))) return;
  const statements = (s: string) => s.split(/[.!;\n]|(?<=\?)(?:\s|$)/).filter((v) => v.trim() && !v.includes('?'));
  const notes = statements(said);
  const scopeLines = statements(proposed);
  const conflict =
    /\b(?:don't|do not|won't|no need to|never|skip|cancel|hold off|defer|not going to|declined|optional|excluded|supply.only|no (?:installation|labor|mounting)|by others|not included|do it (?:myself|ourselves))\b/;
  const device =
    /\b(?:display|screen|television|tv|mount(?:ing)?|hang|tilt|bracket|apple|remote|player|streamer|setup|hook (?:it|that) up)\b/;
  const blocked = [...notes, ...scopeLines].some(
    (s) =>
      (device.test(s) && conflict.test(s)) ||
      /\b(?:scratch that|never mind|forget it|leave it alone|we'll do it ourselves|no installation|no labor|let's not|don't do that|skip it|not now|hold off)\b/.test(
        s,
      ) ||
      /\b(?:i|we)(?:'ll| will| can| plan to) (?:hang|mount|connect|install|set up) (?:my|our)\b/.test(s) ||
      (/\b(?:builder|electrician|contractor|myself|ourselves|someone else)\b/.test(s) && device.test(s)),
  );
  if (blocked) return;
  const request =
    /\b(?:hang|mount|install) (?:the )?(?:their|your|client's|customer's|existing|current) (?:existing |current )?([4-6]\d)\b/;
  const possible = notes.filter(
    (s) =>
      request.test(s) &&
      words(s).includes(words(room)) &&
      !/\b(?:maybe|would|could|might|if|later|example|next year|at my old|previous|we can|already did|used to|asked them to|a friend|someone|they'll|they will|they can)\b/.test(
        s,
      ),
  );
  if (possible.length !== 1) return;
  const size = Number(request.exec(possible[0])![1]);
  if (
    size > 65 ||
    !scopeLines.some(
      (s) =>
        words(s).includes(words(room)) &&
        /\b(?:mount|hang|install|tilt)\b/.test(s) &&
        /\b(?:their|our|your|owner's|family's|client's|existing|current|supplied)\b/.test(s) &&
        new RegExp('\\b' + size + '(?:[ -]inch|") (?:tv|display|television)\\b').test(s),
    )
  )
    return;
  // The 4K player needs the same hookup and remote check regardless of
  // storage size. An upstairs player, loose cord or spare remote is not a
  // request. Require both an explicit supplied player and an installer offer.
  const player =
    scopeLines.some((s) =>
      /\b(?:connect|set up|install|hook up)\b.{0,60}\b(?:spare|supplied|existing|their|your|owner's|family's)\b.{0,30}\bapple tv 4k\b/.test(
        s,
      ),
    ) &&
    notes.some(
      (s, i) =>
        /\b(?:has|have|owns?|supplying|providing)\b.{0,30}\bapple tv 4k\b(?! (?:remote|mount|case|cable|box only))/.test(
          s,
        ) &&
        notes
          .slice(i, i + 6)
          .some(
            (next) =>
              /\b(?:i|we)(?:'ll| will) (?:hook .{1,25} up|set up|connect)\b.{0,80}\bapple (?:tv|remote)\b/.test(next) &&
              /\bvolume\b/.test(next) &&
              /\bpower\b/.test(next) &&
              !/\b(?:maybe|if|could|might|later)\b/.test(next),
          ),
    );
  return { size, player };
}
