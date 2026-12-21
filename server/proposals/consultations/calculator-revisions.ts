import { createHash } from 'node:crypto';
import { calculatorRevisions } from '../../../scripts/calculator-revisions.mjs';
import type { Catalog } from '../../origin/engine';
import { loadCatalog } from '../../origin/catalog';
import type { Db } from '../../db';

// Vercel bundles the engine fingerprints. Development/test read the same sources.
declare const __CALCULATOR_REVISIONS__: Record<string, string>;
const engines = typeof __CALCULATOR_REVISIONS__ === 'undefined' ? calculatorRevisions() : __CALCULATOR_REVISIONS__;

export function calculatorVersions(origin: Catalog): Record<string, string> {
  const hash = createHash('sha256').update(JSON.stringify([engines.Origin, origin.amps, [...origin.speakers]]));
  return { ...engines, Origin: hash.digest('hex').slice(0, 16) };
}
export async function currentVersions(db: Pick<Db, 'select' | 'insert' | 'execute'>) {
  return calculatorVersions(await loadCatalog(db));
}

export function changes(saved: Record<string, string> | undefined, now: Record<string, string>) {
  return Object.keys(now).filter((key) => saved?.[key] !== now[key]);
}
