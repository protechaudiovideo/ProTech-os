/** Client instructions are curated. Field notes, login records and network details
 * are never an instruction source. A technician can select the relevant topic. */
export const guideTopicKeys = ['tv', 'music', 'network', 'control', 'lights', 'cameras', 'general'] as const;
export type GuideTopic = (typeof guideTopicKeys)[number];
export const guideTopics: Record<GuideTopic, { title: string; use: string; help: string }> = {
  tv: {
    title: 'Watch TV',
    use: 'Turn on the screen with the remote you used during training. Pick a source or app and start a show.',
    help: 'For a blank screen, check the selected input. For missing sound, check mute and volume.',
  },
  music: {
    title: 'Play music',
    use: 'Open the music controls, choose a room and start a track at low volume.',
    help: 'If you hear nothing, confirm the selected room and check its volume and mute controls.',
  },
  network: {
    title: 'Connect to Wi-Fi',
    use: 'Open Wi-Fi settings on your device. Select the home network shown during training and use your saved sign-in details.',
    help: 'Try a second device in the same room. Note whether the problem affects the whole home or just one area.',
  },
  control: {
    title: 'Use the room controls',
    use: 'Select the room first. Choose the activity you practiced and use the same controls to end it.',
    help: 'Check the room selection and the charge on the remote or tablet.',
  },
  lights: {
    title: 'Adjust the lights',
    use: 'Use the keypad button or scene you practiced for this room.',
    help: 'Check another light in the same room. Tell support which controls still respond.',
  },
  cameras: {
    title: 'View your cameras',
    use: 'Open the camera app you set up during training. Select the camera to view its live picture.',
    help: 'Check whether other views load and whether your device is connected to the internet.',
  },
  general: {
    title: 'Use your system',
    use: 'Start with the control you practiced in this room. Try one function at a time.',
    help: 'Check the controls and note any indicator lights or messages. Leave equipment settings unchanged.',
  },
};

export function guideTopic(value: string | null): GuideTopic {
  return guideTopicKeys.find((t) => t === value) ?? 'general';
}

export type OwnerGuide = {
  customer: string;
  madeOn: string;
  trainedOn: string | null;
  demonstratedOn: string | null;
  demonstrated: GuideTopic[];
  equipment: {
    name: string;
    model: string | null;
    location: string;
    warrantyUntil: string | null;
    manualUrl: string | null;
    topic: GuideTopic;
  }[];
  contact: { phone: string; requestUrl: string | null; validThrough: string } | null;
  coverage: { tier: string; through: string } | null;
};

export type GuideStatus = {
  guide: OwnerGuide;
  version: string;
  siteId: string | null;
  supportOwner: string | null;
  supportOn: string | null;
  handoverOn: string | null;
  enrolled: boolean;
  declined: boolean;
  remaining: string[];
  productCheckOpen?: boolean;
  receivedOn: string | null;
  portal: 'missing' | 'private' | 'visible' | 'stale';
  revision: string | null;
  contactRevision: string | null;
  verification: { sourceRef: string; verifiedBy: string; verifiedOn: string } | null;
  canVerify: boolean;
  canEdit: boolean;
};

export type ServiceCheckIn = {
  jobId: string;
  siteId: string | null;
  customer: string;
  phone: string | null;
  system: string;
  handoverOn: string;
  handoverRevision: number;
  dueOn: string;
  recentOn: string | null;
  issues: { id: string; title: string; number: number; otherSite: boolean }[];
  lastEvent: string | null;
};

export type ServiceReturn = {
  equipmentId: string;
  original: string;
  serial: string | null;
  replacementId: string | null;
  replacement: string | null;
  replacementSerial: string | null;
  deliveredOn: string | null;
  installedOn: string | null;
  retestedOn: string | null;
  credit: 'review' | 'pending' | 'not_required' | 'received';
  updatedAt: string;
};
export type ServiceClockEntry = {
  id: string;
  worker: string;
  date: string;
  minutes: number;
  allocation: 'automatic' | 'held' | 'assigned';
};
export type TimeMatch = {
  logId: string;
  entryId: string;
  worker: string;
  date: string;
  minutes: number;
  sameWork: boolean | null;
};
