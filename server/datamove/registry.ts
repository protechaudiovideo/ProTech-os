// Every app's copier, in the order the Data move page lists them. Add new copiers here.
import type { Copier } from './types';
import { kgearCopier } from './copiers/kgear';
import { originCopier } from './copiers/origin';

export const COPIERS: Copier[] = [kgearCopier, originCopier];

export function getCopier(key: string): Copier | undefined {
  return COPIERS.find((c) => c.key === key);
}
