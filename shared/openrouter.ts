export const routerModels = ['google/gemini-3.1-flash-lite', 'google/gemini-3.5-flash-lite'] as const;
export type RouterModel = (typeof routerModels)[number];
export const routerTasks = ['products', 'tests'] as const;
export type RouterTask = (typeof routerTasks)[number];
export type RouterSettings = {
  enabled: boolean;
  monthlyLimitCents: number;
  zdr: boolean;
  assignments: Record<RouterTask, { model: RouterModel; fallback: RouterModel | null; limitCents: number }>;
};
export const routerDefaults: RouterSettings = {
  enabled: false,
  monthlyLimitCents: 2500,
  zdr: true,
  assignments: {
    products: { model: 'google/gemini-3.1-flash-lite', fallback: null, limitCents: 2000 },
    tests: { model: 'google/gemini-3.1-flash-lite', fallback: null, limitCents: 500 },
  },
};
export type RouterRun = {
  id: string;
  task: RouterTask;
  query: string;
  model: string;
  status: 'running' | 'completed' | 'failed';
  costMicros: number | null;
  startedAt: string;
  result: ProductResearch | null;
  error: string | null;
};
export type RouterStatus = {
  settings: RouterSettings;
  connected: boolean;
  remainingCents: number | null;
  creditsCents: number | null;
  spentMicros: number;
  reservedMicros: number;
  taskSpentMicros: Record<RouterTask, number>;
  history: RouterRun[];
};
export type ProductResearch = {
  manufacturer: string;
  sku: string;
  name: string;
  description: string;
  sources: string[];
  priceCents: number | null;
};
