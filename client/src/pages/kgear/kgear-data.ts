// The KGEAR app's display types and labels (web/lib/kgear-data.ts). The status colours now also have a
// light-mode version, since ProTech OS has light and dark themes; dark mode keeps the app's own colours.
export type ConfigStatus = "optimal" | "not-full-power" | "overpowered" | "not-recommended" | "distributed";

export type ApplicationType =
  | "speech"
  | "background-music"
  | "bar-restaurant"
  | "dj-dance"
  | "live-band"
  | "outdoor";

export interface PowerRange {
  min: number;
  max: number;
}

export interface Amplifier {
  id: string;
  name: string;
  specs: string;
  channels: number;
  powerPerChannel: string;
  powerWatts: number;
  minImpedance: number;
  features: string[];
  useCases: string[];
}

export interface Speaker {
  id: string;
  name: string;
  impedance: string;
  category: "full-range" | "subwoofer" | "ceiling" | "column" | "wall-mount";
  driver: string;
  powerHandling: string;
  powerWatts: number;
  frequency: string;
  maxSPL: string;
  coverage: string;
  ipRating: string;
  description: string;
}

export interface MatchResult {
  impedanceSetting: number;
  maxByImpedance: number;
  recommended: number | null;
  powerPerSpeakerAtMax: number;
  powerPerSpeakerAtRec: number | null;
  powerRatioAtMax: number;
  powerRatioAtRec: number | null;
  resultingOhmsAtMax: number;
  resultingOhmsAtRec: number | null;
  statusAtMax: ConfigStatus;
  statusAtRec: ConfigStatus | null;
}

export interface AmpRecommendation {
  amp: Amplifier;
  bestMatch: MatchResult;
  allMatches: MatchResult[];
  channelsNeeded: number;
  ampsNeeded: number;
}

export const statusLabels: Record<ConfigStatus, string> = {
  optimal: "Optimal",
  "not-full-power": "Not Full Power",
  overpowered: "Overpowered",
  "not-recommended": "Not Recommended",
  distributed: "70V / 100V",
};

export const statusColors: Record<ConfigStatus, string> = {
  optimal: "bg-emerald-50 text-emerald-800 border-emerald-300 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-700/50",
  "not-full-power": "bg-amber-50 text-amber-800 border-amber-300 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-700/50",
  overpowered: "bg-orange-50 text-orange-800 border-orange-300 dark:bg-orange-950/60 dark:text-orange-300 dark:border-orange-700/50",
  "not-recommended": "bg-red-50 text-red-800 border-red-300 dark:bg-red-950/60 dark:text-red-300 dark:border-red-700/50",
  distributed: "bg-blue-50 text-blue-800 border-blue-300 dark:bg-blue-950/60 dark:text-blue-300 dark:border-blue-700/50",
};

export const categoryLabels: Record<Speaker["category"], string> = {
  "full-range": "Full-Range Speakers",
  subwoofer: "Subwoofers",
  ceiling: "Ceiling / In-Wall Speakers",
  column: "Column Speakers",
  "wall-mount": "Wall-Mount Speakers",
};

export interface GroupAllocation {
  speakerId: string;
  speakerName: string;
  count: number;
  ampId: string;
  ampName: string;
  ampSpecs: string;
  ampPowerPerChannel: number;
  channelsNeeded: number;
  perChannel: number;
  impedanceSetting: number;
  status: ConfigStatus;
  powerPerSpeaker: number;
  powerRatio: number;
  speakerRatedPower: number;
}

export interface ZoneAllocation {
  name: string;
  appType: ApplicationType;
  groups: GroupAllocation[];
}

export interface AmpUnitAssignment {
  zoneName: string;
  speakerId: string;
  speakerName: string;
  speakerCount: number;
  channelsUsed: number;
}

export interface AmpUnit {
  ampId: string;
  ampName: string;
  ampPowerPerChannel: number;
  unitIndex: number;
  totalChannels: number;
  usedChannels: number;
  assignments: AmpUnitAssignment[];
}

export interface UnresolvedSpeaker {
  zoneName: string;
  speakerId: string;
  speakerName: string;
  count: number;
  reason: string;
}

export interface SystemSummary {
  totalSpeakers: number;
  totalAmps: number;
  totalChannelsUsed: number;
  totalChannelsAvailable: number;
  channelUtilization: number;
  totalSystemPower: number;
  totalZones: number;
}

export interface ProjectResult {
  zones: ZoneAllocation[];
  ampUnits: AmpUnit[];
  ampSummary: { ampId: string; ampName: string; quantity: number; specs: string; powerPerChannel: number }[];
  totalAmps: number;
  systemSummary: SystemSummary;
  warnings: UnresolvedSpeaker[];
}
