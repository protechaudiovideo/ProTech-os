import type { TestOutcome } from './engineering-corrections';

export interface TestStep {
  action: string;
  expected: string;
}
export interface TestEquipment {
  id: string;
  productId: string | null;
  name: string;
  model: string;
  sku: string;
  manufacturer: string;
  quantity: number;
  location: string;
}
export interface TestEvent {
  at: string;
  actor: string;
  action: string;
  note?: string;
  conditions?: string;
  proof?: string;
  observations?: string[];
}
export interface TestOrder {
  id: string;
  vendor: string;
  purpose: string;
  terms: string;
  returnBy: string;
  totalCents: number;
  lineId: string;
  quantity: number;
  approvedBy?: string;
  claimedBy?: string;
  placedRef?: string;
  status: 'requested' | 'approved' | 'declined' | 'claimed' | 'placed' | 'received' | 'closed';
}
export interface TestUnit {
  id: string;
  lineId: string;
  source: 'stock' | 'loaner' | 'order';
  reference: string;
  quantity: number;
  disposition?: 'stock' | 'allocated' | 'returned';
  destination?: string;
}
export interface BenchTask {
  canTest: boolean;
  measurement?: boolean;
  id: string;
  quoteId: string;
  label: string;
  revision: string;
  title: string;
  critical: boolean;
  steps: TestStep[];
  equipment: TestEquipment[];
  alternatives: string[];
  assignee: string | null;
  assignedName: string | null;
  activeAt: string | null;
  outcome: TestOutcome | 'redesigned' | null;
  stale: boolean;
  resolved: boolean;
  orders: Array<TestOrder & { approvalHold: string | null; canRecordPlacement: boolean }>;
  units: TestUnit[];
  history: TestEvent[];
  availability: Array<{
    lineId: string;
    stock: { id: string; name: string; free: number }[];
    itemId: string | null;
    received: number;
    pickup: boolean;
    available: number;
  }>;
}
export interface BenchView {
  tasks: BenchTask[];
  owner: boolean;
  editor: boolean;
  buyer: boolean;
  purchaseOwner: boolean;
  purchaseHold: string | null;
  inventory: boolean;
  people: { id: string; name: string }[];
}
