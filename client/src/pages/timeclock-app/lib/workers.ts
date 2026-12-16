/** Optional metadata also supports employee responses from older endpoints. */
export interface WorkerIdentity {
  displayName?: string | null;
  username?: string | null;
  email?: string | null;
  employmentType?: string | null;
  vendorCompany?: string | null;
  loginEnabled?: boolean;
  endDate?: string | null;
}

export function isSubcontractor(worker?: WorkerIdentity | null): boolean {
  return worker?.employmentType === "subcontractor";
}

export function workerName(worker?: WorkerIdentity | null): string {
  return worker?.displayName || worker?.username || worker?.email || "Unnamed worker";
}

export function workerLabel(worker?: WorkerIdentity | null): string {
  return `${workerName(worker)}${isSubcontractor(worker) ? " · Subcontractor" : ""}`;
}
