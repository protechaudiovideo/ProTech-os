import type { AccessLevel, ModuleDef } from '@shared/modules';

export interface Me {
  id: string;
  name: string;
  email: string;
  role: string;
  isAdmin: boolean;
  access: Record<string, AccessLevel>;
  /** 'device' is a Mission Control TV / wall screen (D-30b); it sees Mission Control only. */
  kind?: 'user' | 'device';
}

export interface AuthState {
  needsSetup: boolean;
  setupEnabled: boolean;
  googleEnabled: boolean;
  user: Me | null;
}

export type ModuleWithLevel = ModuleDef & { level: AccessLevel };
