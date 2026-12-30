import type { AccessLevel, ModuleDef } from '@shared/modules';

export type AuthMethod = 'google' | 'password';

export interface Me {
  iphoneLock?: 'off' | 'immediate' | 'fiveMinutes';
  id: string;
  name: string;
  email: string;
  role: string;
  /** Existing accounts without a policy retain their original sign-in options. */
  authMethod?: AuthMethod | null;
  isAdmin: boolean;
  access: Record<string, AccessLevel>;
  /** 'device' is a Mission Control TV / wall screen (D-30b); it sees Mission Control only. */
  kind?: 'user' | 'device';
}

export interface MfaChallenge {
  mode: 'enroll' | 'verify';
  email: string;
  issuer: string;
  passwordChangeRequired: boolean;
}

export interface AuthState {
  challenge?: MfaChallenge | null;
  needsSetup: boolean;
  setupEnabled: boolean;
  googleEnabled: boolean;
  user: Me | null;
}

export type ModuleWithLevel = ModuleDef & { level: AccessLevel };
