import type { SiteData } from '@shared/balances/types';
import type { Portal } from '../browser';
import type { Credentials } from '../config';

export interface ReaderContext {
  portal: Portal;
  credentials: Credentials;
  /** The run started from a saved login. */
  hasSession: boolean;
  /** Called right before a login form is submitted. Counts the attempt and throws (login_limit) when the day's
   *  allowance is used up, so an account is never locked out. */
  beforeLogin: () => Promise<void>;
  /** Called once the site shows a logged-in page after a login. */
  loginConfirmed: () => void;
  log: (msg: string) => void;
}

export type Reader = (ctx: ReaderContext) => Promise<SiteData>;
