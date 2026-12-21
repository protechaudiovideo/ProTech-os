/** All rates in Mbps, loads in watts, prices in dollars. Port numbers are one-based. */
export type PowerMode = 'none' | 'PoE' | 'PoE+' | 'PoE++' | 'PoE+++' | 'AC' | 'passive';
export type NetworkNode = {
  id: string;
  sku: string;
  label?: string;
  room?: string;
  parent?: string;
  port?: number;
  uplink?: number;
  feed?: PowerMode;
  watts?: number;
  speed?: number;
  cableMbps?: number;
  injector?: string;
  trafficMbps?: number;
  destination?: string;
  requiredMbps?: number;
  existing?: boolean;
  locked?: boolean;
  dark?: boolean;
  lineId?: string;
};
export type NetworkPlan = {
  nodes: NetworkNode[];
  brand?: 'UniFi' | 'Araknis';
  reservePercent?: number;
};
export type NetworkHardware = {
  sku: string;
  brand: string;
  kind: 'switch' | 'gateway' | 'device' | 'injector' | 'adapter';
  name: string;
  source: string;
  verified: string;
  aliases?: string[];
  ports?: {
    number: number;
    rates: number[];
    media: 'copper' | 'fiber' | 'combo';
    poe: PowerMode;
    watts: number;
    input?: boolean;
  }[];
  /** Input rating already covers all downstream power. */
  includesOutputs?: boolean;
  budgets?: Partial<Record<PowerMode, number>>;
  watts?: number;
  feed?: PowerMode;
  speed?: number;
};
export type NetworkIssue = { level: 'error' | 'review' | 'info'; node: string; message: string; code: string };
export type NetworkResult = {
  version: string;
  status: 'pass' | 'review' | 'fail';
  issues: NetworkIssue[];
  devices: number;
  dark: number;
  links: {
    id: string;
    parent: string;
    port: number;
    uplink?: number;
    speed: number;
    trafficMbps: number;
    watts: number | null;
    feed: PowerMode;
  }[];
  switches: {
    id: string;
    used: number;
    capacity: number;
    limit: number;
    watts: number | null;
    budget: number;
    reserved: number;
  }[];
};
