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

export const applicationTypes: Record<
  ApplicationType,
  { label: string; range: PowerRange; description: string }
> = {
  speech: {
    label: "Speech / Paging",
    range: { min: 0.4, max: 0.6 },
    description: "Low-level speech reinforcement",
  },
  "background-music": {
    label: "Background Music",
    range: { min: 0.5, max: 0.7 },
    description: "Ambient music at moderate levels",
  },
  "bar-restaurant": {
    label: "Bar / Restaurant",
    range: { min: 0.6, max: 0.9 },
    description: "Foreground music with conversation",
  },
  "dj-dance": {
    label: "DJ / Dance",
    range: { min: 0.8, max: 1.2 },
    description: "High-energy dance music",
  },
  "live-band": {
    label: "Live Band / Performance",
    range: { min: 1.0, max: 1.5 },
    description: "Live performance with full headroom",
  },
  outdoor: {
    label: "Outdoor / Boat / High Noise",
    range: { min: 0.9, max: 1.3 },
    description: "Overcoming ambient noise outdoors",
  },
};

export const applicationTypeOrder: ApplicationType[] = [
  "speech",
  "background-music",
  "bar-restaurant",
  "dj-dance",
  "live-band",
  "outdoor",
];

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
  impedanceOhms: number;
  impedanceOptions?: number[];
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

export const amplifiers: Amplifier[] = [
  {
    id: "ga201",
    name: "GA201",
    specs: "2\u00d7 125W peak @ 4\u03a9",
    channels: 2,
    powerPerChannel: "125W peak @ 4\u03a9",
    powerWatts: 125,
    minImpedance: 4,
    features: ["Class D", "Ultra-compact (1/6 rack unit)", "Linkable up to 6 units (12 channels in 1RU)", "Min. load 4\u03a9 (2\u03a9 for background music)"],
    useCases: ["Small retail", "Bars", "Restaurants", "Residential"],
  },
  {
    id: "ga41",
    name: "GA41",
    specs: "4\u00d7 150W peak @ 4\u03a9",
    channels: 4,
    powerPerChannel: "150W peak @ 4\u03a9",
    powerWatts: 150,
    minImpedance: 4,
    features: ["Class D", "4-channel", "Min. load 4\u03a9", "20 Hz \u2013 20 kHz frequency response"],
    useCases: ["Restaurants", "Bars", "Auditoriums", "Conference rooms", "Residential"],
  },
  {
    id: "ga43",
    name: "GA43",
    specs: "4\u00d7 750W peak @ 4\u03a9 / 2\u00d7 1500W peak @ 70/100V",
    channels: 4,
    powerPerChannel: "750W peak @ 4\u03a9",
    powerWatts: 750,
    minImpedance: 4,
    features: ["Class D", "Powersoft\u2122 power module", "70V/100V distributed audio capable", "Min. load 4\u03a9"],
    useCases: ["Touring", "Events", "Auditoriums", "Houses of worship", "Stadiums"],
  },
  {
    id: "ga46",
    name: "GA46",
    specs: "4\u00d7 1500W peak @ 4\u03a9 / 4\u00d7 1500W @ 70V / 4\u00d7 1500W @ 100V (\u20132 dB)",
    channels: 4,
    powerPerChannel: "1500W peak @ 4\u03a9",
    powerWatts: 1500,
    minImpedance: 4,
    features: ["Class D", "Powersoft\u2122 power module", "70V/100V distributed audio capable", "Min. load 4\u03a9"],
    useCases: ["Touring", "Large events", "Stadiums", "Theme parks", "Clubs"],
  },
];

export const speakers: Speaker[] = [
  {
    id: "gh4",
    name: "GH4",
    impedance: "4\u03a9 \u2013 16\u03a9 selectable",
    impedanceOhms: 4,
    impedanceOptions: [4, 16],
    category: "full-range",
    driver: "4\u2033 neodymium magnet full-range",
    powerHandling: "140W",
    powerWatts: 140,
    frequency: "150 Hz \u2013 20 kHz (-6dB)",
    maxSPL: "122 dB",
    coverage: "90\u00b0V \u00d7 90\u00b0H",
    ipRating: "IP64",
    description: "Ultra-compact stainless steel satellite speaker with selectable impedance (4\u201316\u03a9). Designed for fixed installations in hospitality, entertainment, theaters, broadcast, HOW, and residential spaces.",
  },
  {
    id: "gh8",
    name: "GH8",
    impedance: "16\u03a9",
    impedanceOhms: 16,
    category: "full-range",
    driver: "8\u2033 ferrite magnet full-range dual cone",
    powerHandling: "300W",
    powerWatts: 300,
    frequency: "120 Hz \u2013 18 kHz (-6dB)",
    maxSPL: "129 dB",
    coverage: "90\u00b0V \u00d7 90\u00b0H",
    ipRating: "IP64",
    description: "High-performance 8\u2033 slim array element with PAT\u00ae and SAT\u00ae technology.",
  },
  {
    id: "gh12",
    name: "GH12",
    impedance: "32\u03a9",
    impedanceOhms: 32,
    category: "full-range",
    driver: "12\u2033 ferrite magnet woofer + 1\u2033 compression driver",
    powerHandling: "400W",
    powerWatts: 400,
    frequency: "125 Hz \u2013 20 kHz (-6dB)",
    maxSPL: "129 dB",
    coverage: "30\u00b0V \u00d7 90\u00b0H",
    ipRating: "IP54",
    description: "Passive 12\u2033 coaxial slim array element in compact metal frame. PAT\u00ae and SAT\u00ae technologies.",
  },
  {
    id: "gh412",
    name: "GH412",
    impedance: "8\u03a9",
    impedanceOhms: 8,
    category: "full-range",
    driver: "4\u00d7 12\u2033 coaxial woofer + 1\u2033 compression driver",
    powerHandling: "800W",
    powerWatts: 800,
    frequency: "125 Hz \u2013 20 kHz (-6dB)",
    maxSPL: "140 dB",
    coverage: "30\u00b0V \u00d7 90\u00b0H",
    ipRating: "IP54",
    description: "Large-format passive line array loudspeaker with 4\u00d712\u2033 coaxial transducers.",
  },
  {
    id: "gs6",
    name: "GS6",
    impedance: "4\u03a9",
    impedanceOhms: 4,
    category: "subwoofer",
    driver: "6\u2033 ferrite magnet woofer",
    powerHandling: "120W",
    powerWatts: 120,
    frequency: "50 Hz \u2013 140 Hz (-10dB)",
    maxSPL: "108 dB",
    coverage: "Omnidirectional",
    ipRating: "\u2014",
    description: "Compact 6\u2033 passive subwoofer with built-in low-pass filter.",
  },
  {
    id: "gu210",
    name: "GU210",
    impedance: "4\u03a9",
    impedanceOhms: 4,
    category: "subwoofer",
    driver: "10\u2033 ferrite magnet woofer + 10\u2033 passive radiator",
    powerHandling: "400W",
    powerWatts: 400,
    frequency: "40 Hz \u2013 150 Hz (-6dB)",
    maxSPL: "124 dB",
    coverage: "Omnidirectional",
    ipRating: "IP64 (with G-IPCAP1)",
    description: "Stainless steel 2\u00d710\u2033 passive subwoofer.",
  },
  {
    id: "gs12",
    name: "GS12",
    impedance: "4\u03a9",
    impedanceOhms: 4,
    category: "subwoofer",
    driver: "12\u2033 ferrite magnet woofer",
    powerHandling: "600W",
    powerWatts: 600,
    frequency: "37 Hz \u2013 150 Hz (-6dB)",
    maxSPL: "122 dB",
    coverage: "Omnidirectional",
    ipRating: "\u2014",
    description: "12\u2033 high-excursion passive subwoofer in birch plywood cabinet.",
  },
  {
    id: "gs18",
    name: "GS18",
    impedance: "8\u03a9",
    impedanceOhms: 8,
    category: "subwoofer",
    driver: "18\u2033 ferrite magnet woofer",
    powerHandling: "750W",
    powerWatts: 750,
    frequency: "30 Hz \u2013 150 Hz (-6dB)",
    maxSPL: "132 dB",
    coverage: "Omnidirectional",
    ipRating: "\u2014",
    description: "18\u2033 high-power passive subwoofer.",
  },
  {
    id: "gs218",
    name: "GS218",
    impedance: "4\u03a9",
    impedanceOhms: 4,
    category: "subwoofer",
    driver: "2\u00d7 18\u2033 ferrite magnet woofers",
    powerHandling: "1600W",
    powerWatts: 1600,
    frequency: "30 Hz \u2013 150 Hz (-6dB)",
    maxSPL: "138 dB",
    coverage: "Omnidirectional",
    ipRating: "\u2014",
    description: "Dual 18\u2033 passive subwoofer for large-scale touring.",
  },
  {
    id: "gf22",
    name: "GF22",
    impedance: "16\u03a9",
    impedanceOhms: 16,
    category: "column",
    driver: "2\u00d7 2\u2033 ferrite magnet woofer",
    powerHandling: "50W",
    powerWatts: 50,
    frequency: "90 Hz \u2013 20 kHz (-6dB)",
    maxSPL: "108 dB",
    coverage: "90\u00b0V \u00d7 90\u00b0H",
    ipRating: "IP54",
    description: "Ultra-compact passive point source column speaker in ABS.",
  },
  {
    id: "gf42",
    name: "GF42",
    impedance: "8\u03a9 \u2013 32\u03a9 selectable",
    impedanceOhms: 8,
    impedanceOptions: [8, 32],
    category: "column",
    driver: "4\u00d7 2\u2033 ferrite magnet woofer",
    powerHandling: "100W",
    powerWatts: 100,
    frequency: "160 Hz \u2013 20 kHz (-6dB)",
    maxSPL: "111 dB",
    coverage: "25\u00b0V \u00d7 90\u00b0H",
    ipRating: "IP55 (with G-IPCAP1)",
    description: "Compact passive line array column speaker with selectable impedance.",
  },
  {
    id: "gf82",
    name: "GF82",
    impedance: "16\u03a9 \u2013 64\u03a9 selectable",
    impedanceOhms: 16,
    impedanceOptions: [16, 64],
    category: "column",
    driver: "8\u00d7 2\u2033 ferrite magnet woofer",
    powerHandling: "200W",
    powerWatts: 200,
    frequency: "150 Hz \u2013 20 kHz (-6dB)",
    maxSPL: "119 dB",
    coverage: "15\u00b0V \u00d7 90\u00b0H",
    ipRating: "IP54 (IP56 with G-IPCAP1/2)",
    description: "Medium-size passive line array column speaker with PAT\u00ae technology.",
  },
  {
    id: "gf162",
    name: "GF162",
    impedance: "8\u03a9 \u2013 32\u03a9 selectable",
    impedanceOhms: 8,
    impedanceOptions: [8, 32],
    category: "column",
    driver: "16\u00d7 2\u2033 ferrite magnet woofer",
    powerHandling: "400W",
    powerWatts: 400,
    frequency: "135 Hz \u2013 20 kHz (-6dB)",
    maxSPL: "123 dB",
    coverage: "7\u00b0V \u00d7 90\u00b0H",
    ipRating: "IP54",
    description: "Long passive line array column speaker with PAT\u00ae technology.",
  },
  {
    id: "gc3",
    name: "GC3",
    impedance: "16\u03a9",
    impedanceOhms: 16,
    category: "ceiling",
    driver: "3\u2033 coaxial ferrite woofer + 0.5\u2033 mylar dome tweeter",
    powerHandling: "40W",
    powerWatts: 40,
    frequency: "120 Hz \u2013 20 kHz (-10dB)",
    maxSPL: "106 dB",
    coverage: "130\u00b0",
    ipRating: "\u2014",
    description: "Compact 3\u2033 in-ceiling/in-wall speaker.",
  },
  {
    id: "gc6",
    name: "GC6",
    impedance: "8\u03a9",
    impedanceOhms: 8,
    category: "ceiling",
    driver: "6.5\u2033 coaxial ferrite woofer + 0.75\u2033 titanium dome tweeter",
    powerHandling: "120W",
    powerWatts: 120,
    frequency: "60 Hz \u2013 20 kHz (-10dB)",
    maxSPL: "110 dB",
    coverage: "130\u00b0",
    ipRating: "\u2014",
    description: "6.5\u2033 in-ceiling/in-wall full-range speaker.",
  },
  {
    id: "gc6t",
    name: "GC6T",
    impedance: "70V / 100V transformer",
    impedanceOhms: 0,
    category: "ceiling",
    driver: "6.5\u2033 coaxial ferrite woofer + 0.75\u2033 titanium dome tweeter",
    powerHandling: "2/4/8/16W @ 70V \u2013 4/8/16/32W @ 100V",
    powerWatts: 32,
    frequency: "60 Hz \u2013 20 kHz (-10dB)",
    maxSPL: "110 dB",
    coverage: "130\u00b0",
    ipRating: "\u2014",
    description: "6.5\u2033 in-ceiling speaker with integrated 70V/100V transformer.",
  },
  {
    id: "gc8",
    name: "GC8",
    impedance: "8\u03a9",
    impedanceOhms: 8,
    category: "ceiling",
    driver: "8\u2033 coaxial ferrite woofer + 1\u2033 titanium dome tweeter",
    powerHandling: "160W",
    powerWatts: 160,
    frequency: "50 Hz \u2013 20 kHz (-10dB)",
    maxSPL: "112 dB",
    coverage: "130\u00b0",
    ipRating: "\u2014",
    description: "8\u2033 in-ceiling/in-wall full-range speaker.",
  },
  {
    id: "gc8t",
    name: "GC8T",
    impedance: "70V / 100V transformer",
    impedanceOhms: 0,
    category: "ceiling",
    driver: "8\u2033 coaxial ferrite woofer + 1\u2033 titanium dome tweeter",
    powerHandling: "2/4/8/16W @ 70V \u2013 4/8/16/32W @ 100V",
    powerWatts: 32,
    frequency: "50 Hz \u2013 20 kHz (-10dB)",
    maxSPL: "112 dB",
    coverage: "130\u00b0",
    ipRating: "\u2014",
    description: "8\u2033 in-ceiling speaker with integrated 70V/100V transformer.",
  },
  {
    id: "gc8s",
    name: "GC8S",
    impedance: "8\u03a9",
    impedanceOhms: 8,
    category: "ceiling",
    driver: "8\u2033 ferrite magnet woofer",
    powerHandling: "80W",
    powerWatts: 80,
    frequency: "45 Hz \u2013 250 Hz (-3dB avg.)",
    maxSPL: "110 dB",
    coverage: "180\u00b0",
    ipRating: "\u2014",
    description: "8\u2033 in-ceiling subwoofer.",
  },
  {
    id: "gf4-gf6",
    name: "GF4 / GF6",
    impedance: "8\u03a9 / 70V / 100V",
    impedanceOhms: 8,
    category: "wall-mount",
    driver: "4\u2033 or 6\u2033 woofer + tweeter",
    powerHandling: "40W cont. / 80W peak",
    powerWatts: 80,
    frequency: "90 Hz \u2013 20 kHz",
    maxSPL: "114 dB",
    coverage: "90\u00b0 \u00d7 90\u00b0",
    ipRating: "IP54",
    description: "Compact 2-way passive wall-mount speakers.",
  },
  {
    id: "gg6",
    name: "GG6",
    impedance: "8\u03a9 / 70V / 100V",
    impedanceOhms: 8,
    category: "wall-mount",
    driver: "6.5\u2033 ferrite woofer + 1\u2033 aluminum dome tweeter",
    powerHandling: "160W @ 8\u03a9 / 1\u201332W @ 70/100V",
    powerWatts: 160,
    frequency: "40 Hz \u2013 20 kHz (-10dB)",
    maxSPL: "112 dB",
    coverage: "100\u00b0",
    ipRating: "IP56",
    description: "Full-range 6.5\u2033 wall-mount speaker with on-board impedance selector.",
  },
];

function calculateMatchAtImpedance(
  amp: Amplifier,
  speaker: Speaker,
  impedanceOhms: number,
  appType: ApplicationType
): MatchResult | null {
  if (impedanceOhms <= 0) return null;

  const maxByImpedance = Math.floor(impedanceOhms / amp.minImpedance);
  if (maxByImpedance === 0) return null;

  const range = applicationTypes[appType].range;

  function getStatus(ratio: number): ConfigStatus {
    if (ratio >= range.min) return "optimal";
    if (ratio >= range.min * 0.5) return "not-full-power";
    return "not-recommended";
  }

  const powerAtMax = amp.powerWatts / maxByImpedance;
  const ratioAtMax = powerAtMax / speaker.powerWatts;

  const rawRec = Math.floor(amp.powerWatts / (range.min * speaker.powerWatts));
  const canRecommend = rawRec >= 1 && amp.powerWatts >= range.min * speaker.powerWatts;
  const rec = canRecommend ? Math.min(rawRec, maxByImpedance) : null;

  const powerAtRec = rec !== null ? amp.powerWatts / rec : null;
  const ratioAtRec = powerAtRec !== null ? powerAtRec / speaker.powerWatts : null;

  return {
    impedanceSetting: impedanceOhms,
    maxByImpedance,
    recommended: rec,
    powerPerSpeakerAtMax: Math.round(powerAtMax),
    powerPerSpeakerAtRec: powerAtRec !== null ? Math.round(powerAtRec) : null,
    powerRatioAtMax: ratioAtMax,
    powerRatioAtRec: ratioAtRec,
    resultingOhmsAtMax: impedanceOhms / maxByImpedance,
    resultingOhmsAtRec: rec !== null ? impedanceOhms / rec : null,
    statusAtMax: getStatus(ratioAtMax),
    statusAtRec: ratioAtRec !== null ? getStatus(ratioAtRec) : null,
  };
}

export function calculateMatch(
  amp: Amplifier,
  speaker: Speaker,
  appType: ApplicationType = "bar-restaurant"
): MatchResult[] {
  const impedances = speaker.impedanceOptions ?? [speaker.impedanceOhms];
  const results: MatchResult[] = [];

  for (const ohms of impedances) {
    const result = calculateMatchAtImpedance(amp, speaker, ohms, appType);
    if (result) results.push(result);
  }

  const statusOrder: Record<ConfigStatus, number> = {
    optimal: 0,
    "not-full-power": 1,
    overpowered: 2,
    distributed: 3,
    "not-recommended": 4,
  };

  results.sort((a, b) => {
    const sa = a.statusAtRec ?? a.statusAtMax;
    const sb = b.statusAtRec ?? b.statusAtMax;
    return statusOrder[sa] - statusOrder[sb];
  });

  return results;
}

export interface AmpRecommendation {
  amp: Amplifier;
  bestMatch: MatchResult;
  allMatches: MatchResult[];
  channelsNeeded: number;
  ampsNeeded: number;
}

export function getAmpsForSpeaker(
  speakerId: string,
  count: number,
  appType: ApplicationType = "bar-restaurant"
): AmpRecommendation[] {
  const speaker = speakers.find((s) => s.id === speakerId);
  if (!speaker) return [];

  const results: AmpRecommendation[] = [];

  for (const amp of amplifiers) {
    const matches = calculateMatch(amp, speaker, appType);
    if (matches.length === 0) continue;

    let bestIdx = 0;
    let bestAmpsNeeded = Infinity;

    const sOrder: Record<ConfigStatus, number> = {
      optimal: 0,
      "not-full-power": 1,
      overpowered: 2,
      distributed: 3,
      "not-recommended": 4,
    };

    for (let i = 0; i < matches.length; i++) {
      const m = matches[i];
      const perCh = m.recommended ?? m.maxByImpedance;
      const chNeeded = Math.ceil(count / perCh);
      const ampNeeded = Math.ceil(chNeeded / amp.channels);
      const statusA = sOrder[m.statusAtRec ?? m.statusAtMax];
      const bestStatus = sOrder[matches[bestIdx].statusAtRec ?? matches[bestIdx].statusAtMax];

      if (i === 0 || statusA < bestStatus || (statusA === bestStatus && ampNeeded < bestAmpsNeeded)) {
        bestIdx = i;
        bestAmpsNeeded = ampNeeded;
      }
    }

    const best = matches[bestIdx];
    const perChannel = best.recommended ?? best.maxByImpedance;
    const channelsNeeded = Math.ceil(count / perChannel);
    const ampsNeeded = Math.ceil(channelsNeeded / amp.channels);

    results.push({ amp, bestMatch: best, allMatches: matches, channelsNeeded, ampsNeeded });
  }

  const statusOrder: Record<ConfigStatus, number> = {
    optimal: 0,
    "not-full-power": 1,
    overpowered: 2,
    distributed: 3,
    "not-recommended": 4,
  };

  results.sort((a, b) => {
    const statusA = a.bestMatch.statusAtRec ?? a.bestMatch.statusAtMax;
    const statusB = b.bestMatch.statusAtRec ?? b.bestMatch.statusAtMax;
    const sd = statusOrder[statusA] - statusOrder[statusB];
    if (sd !== 0) return sd;
    return a.channelsNeeded - b.channelsNeeded;
  });

  return results;
}

export interface ProjectZoneInput {
  name: string;
  appType: ApplicationType;
  speakers: { speakerId: string; count: number }[];
}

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

interface ViableAmp {
  ampId: string;
  ampName: string;
  ampSpecs: string;
  ampChannels: number;
  channelsNeeded: number;
  perChannel: number;
  impedanceSetting: number;
  status: ConfigStatus;
  powerPerSpeaker: number;
  powerRatio: number;
}

interface SpeakerGroup {
  zoneName: string;
  zoneAppType: ApplicationType;
  speakerId: string;
  speakerName: string;
  count: number;
  viableAmps: ViableAmp[];
}

const STATUS_RANK: Record<ConfigStatus, number> = {
  optimal: 0,
  "not-full-power": 1,
  overpowered: 2,
  distributed: 3,
  "not-recommended": 4,
};

function buildSpeakerGroups(zones: ProjectZoneInput[]): { groups: SpeakerGroup[]; warnings: UnresolvedSpeaker[] } {
  const groups: SpeakerGroup[] = [];
  const warnings: UnresolvedSpeaker[] = [];

  for (const zone of zones) {
    const appType = zone.appType;
    for (const sg of zone.speakers) {
      if (sg.count <= 0) continue;
      const speaker = speakers.find((s) => s.id === sg.speakerId);
      if (!speaker) {
        warnings.push({
          zoneName: zone.name,
          speakerId: sg.speakerId,
          speakerName: sg.speakerId,
          count: sg.count,
          reason: "Unknown speaker model",
        });
        continue;
      }

      if (speaker.impedanceOhms === 0) {
        warnings.push({
          zoneName: zone.name,
          speakerId: sg.speakerId,
          speakerName: speaker.name,
          count: sg.count,
          reason: "70V/100V speaker — not supported for direct amp matching",
        });
        continue;
      }

      const viableAmps: ViableAmp[] = [];
      for (const amp of amplifiers) {
        const matches = calculateMatch(amp, speaker, appType);
        const validMatches = matches.filter(
          (m) => {
            const s = m.statusAtRec ?? m.statusAtMax;
            return s === "optimal" || s === "not-full-power";
          }
        );
        if (validMatches.length === 0) continue;

        const seen = new Set<string>();
        for (const m of validMatches) {
          const perChannel = m.recommended ?? m.maxByImpedance;
          const channelsNeeded = Math.ceil(sg.count / perChannel);
          const key = `${amp.id}:${channelsNeeded}`;
          if (seen.has(key)) continue;
          seen.add(key);

          viableAmps.push({
            ampId: amp.id,
            ampName: amp.name,
            ampSpecs: amp.specs,
            ampChannels: amp.channels,
            channelsNeeded,
            perChannel,
            impedanceSetting: m.impedanceSetting,
            status: (m.statusAtRec ?? m.statusAtMax) as ConfigStatus,
            powerPerSpeaker: m.powerPerSpeakerAtRec ?? m.powerPerSpeakerAtMax,
            powerRatio: m.powerRatioAtRec ?? m.powerRatioAtMax,
          });
        }
      }

      if (viableAmps.length > 0) {
        groups.push({
          zoneName: zone.name,
          zoneAppType: appType,
          speakerId: sg.speakerId,
          speakerName: speaker.name,
          count: sg.count,
          viableAmps,
        });
      } else {
        warnings.push({
          zoneName: zone.name,
          speakerId: sg.speakerId,
          speakerName: speaker.name,
          count: sg.count,
          reason: "No compatible amplifier found for this application type",
        });
      }
    }
  }

  return { groups, warnings };
}

function calcTotalAmps(
  groups: SpeakerGroup[],
  assignment: number[]
): number {
  const channelsByAmp: Record<string, { channels: number; ampChannels: number }> = {};
  for (let i = 0; i < assignment.length; i++) {
    const v = groups[i].viableAmps[assignment[i]];
    if (!channelsByAmp[v.ampId]) {
      channelsByAmp[v.ampId] = { channels: 0, ampChannels: v.ampChannels };
    }
    channelsByAmp[v.ampId].channels += v.channelsNeeded;
  }
  let total = 0;
  for (const { channels, ampChannels } of Object.values(channelsByAmp)) {
    total += Math.ceil(channels / ampChannels);
  }
  return total;
}

function findOptimalAssignment(groups: SpeakerGroup[]): number[] {
  const n = groups.length;
  if (n === 0) return [];

  let totalCombinations = 1;
  for (const g of groups) {
    totalCombinations *= g.viableAmps.length;
    if (totalCombinations > 500_000) break;
  }

  if (totalCombinations <= 500_000) {
    let bestAssignment: number[] = new Array(n).fill(0);
    let bestTotal = Infinity;
    let bestStatusScore = Infinity;
    const current: number[] = new Array(n).fill(0);

    function search(idx: number) {
      if (idx === n) {
        const total = calcTotalAmps(groups, current);
        let statusScore = 0;
        for (let i = 0; i < n; i++) {
          statusScore += STATUS_RANK[groups[i].viableAmps[current[i]].status];
        }
        if (total < bestTotal || (total === bestTotal && statusScore < bestStatusScore)) {
          bestTotal = total;
          bestStatusScore = statusScore;
          bestAssignment = [...current];
        }
        return;
      }
      for (let i = 0; i < groups[idx].viableAmps.length; i++) {
        current[idx] = i;
        search(idx + 1);
      }
    }

    search(0);
    return bestAssignment;
  }

  return groups.map((g) => {
    let bestIdx = 0;
    for (let i = 1; i < g.viableAmps.length; i++) {
      const curr = g.viableAmps[i];
      const best = g.viableAmps[bestIdx];
      const currRank = STATUS_RANK[curr.status];
      const bestRank = STATUS_RANK[best.status];
      if (currRank < bestRank || (currRank === bestRank && curr.channelsNeeded < best.channelsNeeded)) {
        bestIdx = i;
      }
    }
    return bestIdx;
  });
}

function packIntoAmpUnits(
  groups: SpeakerGroup[],
  assignment: number[]
): AmpUnit[] {
  const channelNeeds: {
    ampId: string;
    ampName: string;
    ampChannels: number;
    zoneName: string;
    speakerId: string;
    speakerName: string;
    count: number;
    channelsNeeded: number;
  }[] = [];

  for (let i = 0; i < groups.length; i++) {
    const g = groups[i];
    const v = g.viableAmps[assignment[i]];
    channelNeeds.push({
      ampId: v.ampId,
      ampName: v.ampName,
      ampChannels: v.ampChannels,
      zoneName: g.zoneName,
      speakerId: g.speakerId,
      speakerName: g.speakerName,
      count: g.count,
      channelsNeeded: v.channelsNeeded,
    });
  }

  const byAmpType: Record<string, typeof channelNeeds> = {};
  for (const cn of channelNeeds) {
    if (!byAmpType[cn.ampId]) byAmpType[cn.ampId] = [];
    byAmpType[cn.ampId].push(cn);
  }

  const units: AmpUnit[] = [];

  for (const [ampId, needs] of Object.entries(byAmpType)) {
    const ampChannels = needs[0].ampChannels;
    const ampName = needs[0].ampName;
    let currentUnit: AmpUnit | null = null;

    for (const need of needs) {
      let remaining = need.channelsNeeded;
      while (remaining > 0) {
        if (!currentUnit || currentUnit.usedChannels >= currentUnit.totalChannels) {
          const amp = amplifiers.find((a) => a.id === ampId);
          currentUnit = {
            ampId,
            ampName,
            ampPowerPerChannel: amp?.powerWatts ?? 0,
            unitIndex: units.filter((u) => u.ampId === ampId).length + 1,
            totalChannels: ampChannels,
            usedChannels: 0,
            assignments: [],
          };
          units.push(currentUnit);
        }

        const available = currentUnit.totalChannels - currentUnit.usedChannels;
        const use = Math.min(remaining, available);
        currentUnit.assignments.push({
          zoneName: need.zoneName,
          speakerId: need.speakerId,
          speakerName: need.speakerName,
          speakerCount: need.count,
          channelsUsed: use,
        });
        currentUnit.usedChannels += use;
        remaining -= use;
      }
    }
  }

  return units;
}

export function optimizeProject(zones: ProjectZoneInput[]): ProjectResult {
  const { groups, warnings } = buildSpeakerGroups(zones);

  if (groups.length === 0) {
    return {
      zones: [],
      ampUnits: [],
      ampSummary: [],
      totalAmps: 0,
      systemSummary: {
        totalSpeakers: 0,
        totalAmps: 0,
        totalChannelsUsed: 0,
        totalChannelsAvailable: 0,
        channelUtilization: 0,
        totalSystemPower: 0,
        totalZones: 0,
      },
      warnings,
    };
  }

  const assignment = findOptimalAssignment(groups);
  const ampUnits = packIntoAmpUnits(groups, assignment);

  const zoneList: ZoneAllocation[] = [];
  const zoneIndex = new Map<string, number>();

  for (let i = 0; i < groups.length; i++) {
    const g = groups[i];
    const v = g.viableAmps[assignment[i]];
    const key = `${g.zoneName}::${g.zoneAppType}`;

    let idx = zoneIndex.get(key);
    if (idx === undefined) {
      idx = zoneList.length;
      zoneIndex.set(key, idx);
      zoneList.push({
        name: g.zoneName,
        appType: g.zoneAppType,
        groups: [],
      });
    }

    const ampObj = amplifiers.find((a) => a.id === v.ampId);
    const spkObj = speakers.find((s) => s.id === g.speakerId);
    zoneList[idx].groups.push({
      speakerId: g.speakerId,
      speakerName: g.speakerName,
      count: g.count,
      ampId: v.ampId,
      ampName: v.ampName,
      ampSpecs: v.ampSpecs,
      ampPowerPerChannel: ampObj?.powerWatts ?? 0,
      channelsNeeded: v.channelsNeeded,
      perChannel: v.perChannel,
      impedanceSetting: v.impedanceSetting,
      status: v.status,
      powerPerSpeaker: v.powerPerSpeaker,
      powerRatio: v.powerRatio,
      speakerRatedPower: spkObj?.powerWatts ?? 0,
    });
  }

  const ampCounts: Record<string, { ampId: string; ampName: string; quantity: number; specs: string; powerPerChannel: number }> = {};
  for (const unit of ampUnits) {
    if (!ampCounts[unit.ampId]) {
      const amp = amplifiers.find((a) => a.id === unit.ampId);
      ampCounts[unit.ampId] = {
        ampId: unit.ampId,
        ampName: unit.ampName,
        quantity: 0,
        specs: amp?.specs ?? "",
        powerPerChannel: amp?.powerWatts ?? 0,
      };
    }
    ampCounts[unit.ampId].quantity++;
  }

  const totalChannelsUsed = ampUnits.reduce((s, u) => s + u.usedChannels, 0);
  const totalChannelsAvailable = ampUnits.reduce((s, u) => s + u.totalChannels, 0);
  const totalSystemPower = ampUnits.reduce((s, u) => s + u.ampPowerPerChannel * u.totalChannels, 0);
  const totalSpeakers = groups.reduce((s, g) => s + g.count, 0);

  const systemSummary: SystemSummary = {
    totalSpeakers,
    totalAmps: ampUnits.length,
    totalChannelsUsed,
    totalChannelsAvailable,
    channelUtilization: totalChannelsAvailable > 0 ? Math.round((totalChannelsUsed / totalChannelsAvailable) * 100) : 0,
    totalSystemPower,
    totalZones: zoneList.length,
  };

  return {
    zones: zoneList,
    ampUnits,
    ampSummary: Object.values(ampCounts),
    totalAmps: ampUnits.length,
    systemSummary,
    warnings,
  };
}
