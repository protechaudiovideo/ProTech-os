import type { DraftLine, DraftPlan } from '@shared/schema/consultations';
import {
  checkImpedanceStability,
  getAmpWattsForImpedance,
  getBtlWattsForImpedance,
  type Catalog,
} from '../../origin/engine';

const code = (s?: string) => s?.trim().toUpperCase() ?? '';
const landscape = (l: DraftLine) =>
  /^(?:Ambisonic(?: Systems)?|Origin Acoustics)$/i.test(l.manufacturer) &&
  !/\b(?:brackets?|mounts?|stakes?|accessories|grilles?|powered|active)\b/i.test(l.name) &&
  (/\bAmbisonic\b.*\b(?:landscape|hardscape|in-ground)\b.*\b(?:speakers?|subwoofers?)\b/i.test(l.name) ||
    [l.model, l.sku].some((s) => /^(?:LS[RH]\d{2}|(?:\d+HDR-AW|\d+BP-IG)-(?:8OHM|70V))$/i.test(s.trim())));

/** A streamer or an amplifier assigned to a second zone cannot clear this check. */
export function outstandingAmplification(plan: DraftPlan) {
  return (
    plan.lines.some(landscape) &&
    !!plan.pendingProducts?.some((p) => /\b(?:amplifier|amp|proa\d+)/i.test([p.sku, p.name, p.query].join(' ')))
  );
}

// This is a per-output check only. Nothing here can assign a zone, choose an
// amplifier, turn a pending model into a purchase or infer that taps are set.
export function reviewLandscapeAudio(plan: DraftPlan, origin: Catalog | undefined): void {
  const loads = plan.lines.filter(landscape);
  if (!loads.length) return;
  const hold = (text: string) => {
    const message = 'Design review · ' + text;
    if (!plan.openQuestions.includes(message)) plan.openQuestions.push(message);
    plan.finished = false;
  };
  const candidates = [...plan.lines, ...(plan.pendingProducts ?? []).filter((p) => p.status === 'needs_review')].filter(
    (p) => code(p.manufacturer) === 'ORIGIN ACOUSTICS' && /^PROA\d+\.\d+D?$/.test(code(p.sku)),
  );
  const models = new Set(candidates.map((p) => code(p.sku)));
  const conflicts = candidates.some(
    (p) => 'model' in p && /^PROA\d/.test(code(p.model)) && code(p.model).split(/\s/)[0] !== code(p.sku),
  );
  const matches = origin?.amps.filter((a) => models.has(code(a.name)) && code(a.manufacturer) === 'ORIGIN ACOUSTICS');
  const amp = !conflicts && models.size === 1 && matches?.length === 1 ? matches[0] : undefined;
  const sub = loads.some((l) => /subwoofer|\d+(?:HDR-AW|BP-IG)/i.test(l.name + ' ' + l.sku + ' ' + l.model));
  const checks = sub ? 'speaker and subwoofer outputs, crossover and protection' : 'speaker outputs and protection';
  hold(
    'Confirm the landscape ' + (amp ? 'source, ' : 'amplifier, source, ') + checks + ' separately from other zones.',
  );

  const speakers = [...(origin?.speakers.values() ?? [])].filter(
    (s) => /Ambisonic/i.test(s.series) && /^(?:Ambisonic(?: Systems)?|Origin Acoustics)$/i.test(s.manufacturer),
  );
  for (const line of loads) {
    const ids = [code(line.sku), code(line.model)];
    // An imported code can be missing a digit. Only show the corresponding
    // scenario conditionally. The actual catalog identity still needs proof.
    const uncertain = ids[0] === '0HDR-AW-8OHM';
    if (uncertain)
      hold('Verify the hardscape subwoofer code. The quote lists 0HDR-AW-8ohm. Check whether this is 10HDR-AW-8ohm.');
    if (uncertain && /\b10"/.test(line.name) && /\b8\s*ohm/i.test(line.name)) ids.push('10HDR-AW-8OHM');
    const profiles = speakers.filter((s) => ids.includes(code(s.name)));
    const speaker = profiles.length === 1 ? profiles[0] : undefined;
    if (
      !speaker?.hasLowZ ||
      !speaker.impedanceOhms ||
      !speaker.powerWatts ||
      (uncertain && code(speaker.name) !== '10HDR-AW-8OHM') ||
      !(speaker.impedanceOhms > 0 && speaker.powerWatts > 0) ||
      !Number.isSafeInteger(line.quantity) ||
      line.quantity < 1
    ) {
      hold('Verify landscape models, quantities and impedance or transformer settings before sizing channels.');
      continue;
    }
    if (!amp) continue;
    const ohms = speaker.impedanceOhms;
    const watts = getAmpWattsForImpedance(amp, ohms);
    const bridged = getBtlWattsForImpedance(amp, ohms);
    const prefix = uncertain ? 'If the subwoofer is ' + speaker.name + ', its' : speaker.name;
    if (!amp.lowZChannels || !watts || checkImpedanceStability(amp, ohms) !== 'valid') {
      hold('Verify ' + amp.name + ' output ratings for the proposed landscape speaker impedance.');
    } else if (speaker.powerWatts > watts) {
      const bridge = bridged
        ? 'Check the ' + bridged + ' W bridged rating and available channel pairs.'
        : 'No bridged output is listed.';
      hold(
        prefix +
          ' calculator load of ' +
          speaker.powerWatts +
          ' W at ' +
          ohms +
          ' Ω exceeds ' +
          amp.name +
          ' at ' +
          watts +
          ' W per channel. ' +
          bridge,
      );
    }
  }
}
