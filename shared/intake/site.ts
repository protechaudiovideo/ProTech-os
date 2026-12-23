/** Only staff with CRM access may see a project's property identifiers.
 * Addresses and alternate choices stay in the signed-in review. */
export interface IntakeSite {
  state: 'current' | 'review' | 'unresolved' | 'previous';
  canConfirm: boolean;
  readOnly: boolean;
  linkHeld?: boolean;
  jobId?: string;
  propertyId?: string | null;
  currentId?: string | null;
  address?: string | null;
  priorAddress?: string;
  hasContract?: boolean;
  version?: string;
  choices?: Array<{ id: string; address: string }>;
}
