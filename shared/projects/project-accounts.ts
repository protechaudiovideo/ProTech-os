/** Visible only inside an administrator's project Passwords dialog. */
export interface ProjectAccount {
  id: string;
  service: string;
  username: string;
  signInNote: string;
  hasPassword: boolean;
  version: number;
}
