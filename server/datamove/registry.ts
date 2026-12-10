// Every app's copier, in the order the Data move page lists them. Add new copiers here.
import type { Copier } from './types';
import { autosmsCopier } from './copiers/autosms';
import { kgearCopier } from './copiers/kgear';
import { missioncontrolCopier } from './copiers/missioncontrol';
import { originCopier } from './copiers/origin';
import { rackbuilderCopier } from './copiers/rackbuilder';
import { signCopier } from './copiers/sign';

export const COPIERS: Copier[] = [kgearCopier, originCopier, signCopier, autosmsCopier, missioncontrolCopier, rackbuilderCopier];

export function getCopier(key: string): Copier | undefined {
  return COPIERS.find((c) => c.key === key);
}
