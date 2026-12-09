import type { AccessLevel, ModuleDef } from '@shared/modules';

export interface Me {
  id: string;
  name: string;
  email: string;
  role: string;
  isAdmin: boolean;
  access: Record<string, AccessLevel>;
}

export interface AuthState {
  needsSetup: boolean;
  setupEnabled: boolean;
  googleEnabled: boolean;
  user: Me | null;
}

export type ModuleWithLevel = ModuleDef & { level: AccessLevel };
