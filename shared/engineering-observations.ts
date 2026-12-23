export const cautions = {
  fit: ['Physical fit', 'Check mounting pattern, dimensions, clearances and load against the actual site.'],
  control: [
    'Control or audio path',
    'Demonstrate the requested source, control path and playback at the destination. Pairing alone is insufficient.',
  ],
  power: ['Power or wiring', 'Confirm the connector, power budget and wiring requirements before use.'],
  software: ['Firmware or driver', 'Verify the required function with the installed firmware and driver versions.'],
  network: ['Connectivity', 'Check transport, network requirements and performance at the intended location.'],
  equipment: ['Equipment issue', 'Reproduce the intended use with the exact equipment before relying on it.'],
} as const;
export type Caution = keyof typeof cautions;
export type Part = { brand: string; model: string };
export type ObservationReview = {
  ownerId: string;
  owner: string;
  at: string;
  fix?: string;
  standardUrl?: string;
  bench?: { id: string; event: string };
};
export type Observation = {
  id: string;
  revision: string;
  sources: string[];
  examples: string[];
  at: string;
  parts: Part[];
  issue: Caution;
  status: 'candidate' | 'confirmed' | 'retired';
  evidence: string;
  reference: string;
  review?: ObservationReview | null;
  recheck?: boolean;
};
export type Impact = { title: string; url: string; visit: string | null; warnings: string[]; stage: string };
export type ObservationsView = { observations: Observation[]; impacts: Impact[] };
