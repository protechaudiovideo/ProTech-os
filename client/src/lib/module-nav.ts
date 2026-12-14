// The modules as the sidebar and the home grid list them (plan 5.11 "one speaker/amp calculator"): the Origin and
// KGEAR calculators are one entry, "Speaker & amp calculator", shown when the person can open either engine.
// Mission Control shows for its managers only (the Screens page).
// The module keys (origin, kgear) and their permissions stay as they are (shared/modules.ts); only the menu merges.
import type { AccessLevel } from '@shared/modules';
import type { ModuleWithLevel } from './types';

export const CALCULATOR_KEY = 'calculator';
export const CALCULATOR_ENGINES = ['origin', 'kgear'] as const;
export type CalculatorEngine = (typeof CALCULATOR_ENGINES)[number];
export const ENGINE_LABELS: Record<CalculatorEngine, string> = { origin: 'Origin', kgear: 'KGEAR' };

const rank: Record<AccessLevel, number> = { none: 0, view: 1, edit: 2, manage: 3 };

/**
 * Replaces the origin and kgear entries with one calculator entry where the first of them stood. Mission Control is
 * listed only for its managers: inside the shell it is just the Screens page (TV device links); its questions are
 * answered in the Inbox (cut list A5).
 */
export function navModules(all: ModuleWithLevel[]): ModuleWithLevel[] {
  const modules = all.filter((m) => m.key !== 'missioncontrol' || m.level === 'manage');
  const engines = modules.filter((m) => (CALCULATOR_ENGINES as readonly string[]).includes(m.key));
  if (!engines.length) return modules;
  const level = engines.reduce<AccessLevel>((best, m) => (rank[m.level] > rank[best] ? m.level : best), 'none');
  const merged: ModuleWithLevel = {
    key: CALCULATOR_KEY,
    name: 'Speaker & amp calculator',
    description: `Speakers and amplifier matching: ${engines.map((m) => ENGINE_LABELS[m.key as CalculatorEngine]).join(' or ')}`,
    icon: 'Speaker',
    phase: engines[0]!.phase,
    source: null,
    group: 'Design tools',
    level,
  };
  const out: ModuleWithLevel[] = [];
  for (const m of modules) {
    if ((CALCULATOR_ENGINES as readonly string[]).includes(m.key)) {
      if (m === engines[0]) out.push(merged);
      continue;
    }
    out.push(m);
  }
  return out;
}
