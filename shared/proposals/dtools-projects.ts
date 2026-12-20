// A read-only directory entry, separate from operational Proposals projects.
export interface DToolsProject {
  id: string;
  published: boolean;
  name: string;
  number: string;
  status: 'planning' | 'in_progress' | 'complete' | 'archived' | 'history';
  stage: string | null;
  jobId: string | null;
  customerId: string | null;
  customer: string | null;
  priceCents: number | null;
  manager: string | null;
  materials: { id: string; name: string }[];
  opportunityIds: string[];
}
