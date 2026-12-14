// Onboarding (Launchpad, D-49; docs/features/onboarding.md): names, labels and the shapes the API returns, shared by
// the server and the screens.

export const ONB_PHASES = {
  A: { title: 'Get connected', subtitle: 'Before your first day' },
  B: { title: 'Learn the ProTech way', subtitle: 'How we work in homes and businesses' },
  C: { title: 'Build your skills', subtitle: 'Run a normal workday (practice)' },
  D: { title: 'Technical foundations', subtitle: 'ProTech Academy' },
  E: { title: 'First install', subtitle: 'Observed practice and readiness' },
  F: { title: 'Keep growing', subtitle: 'Check-ins and refreshers' },
} as const;
export type OnbPhase = keyof typeof ONB_PHASES;

export type OnbTaskKind = 'lesson' | 'quiz' | 'scenario' | 'simulation' | 'app_access' | 'acknowledgment' | 'practical' | 'guide' | 'checkin' | 'external_doc';
export type OnbTaskStatus = 'not_started' | 'in_progress' | 'submitted' | 'pending_verification' | 'completed' | 'not_applicable';
export type OnbWaiting = 'manager' | 'mentor' | 'owner_content' | 'prerequisite' | 'admin_config' | null;

export const KIND_LABEL: Record<OnbTaskKind, string> = {
  lesson: 'Lesson',
  quiz: 'Quiz',
  scenario: 'Scenarios',
  simulation: 'Practice day',
  app_access: 'Outside tool',
  acknowledgment: 'Policy',
  practical: 'Practical',
  guide: 'ProTech Academy',
  checkin: 'Check-in',
  external_doc: 'Paperwork',
};

export interface OnbTaskView {
  id: string;
  itemKey: string;
  phase: string;
  kind: OnbTaskKind;
  title: string;
  description: string | null;
  required: boolean;
  status: OnbTaskStatus;
  done: boolean;
  /** The person can act on it right now. */
  actionable: boolean;
  waitingOn: OnbWaiting;
  waitingReason: string | null;
  dueDate: string | null;
  overdue: boolean;
  estimatedMinutes: number | null;
  helperLabel: string | null;
  appId: string | null;
  accessState: string | null;
  notApplicableReason: string | null;
  completedAt: string | null;
}

export type OnbAccessState = 'not_requested' | 'requested' | 'invitation_sent' | 'user_reports_access' | 'verified' | 'blocked' | 'not_required' | 'revoked';

export const ACCESS_LABEL: Record<OnbAccessState, string> = {
  not_requested: 'Not requested',
  requested: 'Requested',
  invitation_sent: 'Invitation sent',
  user_reports_access: 'Says they can log in',
  verified: 'Verified',
  blocked: 'Blocked',
  not_required: 'Not needed',
  revoked: 'Removed',
};

export type OnbReadiness = 'not_ready' | 'content_complete' | 'supervised_field_work' | 'independent_tasks' | 'approval_lapsed';

export const READINESS_LABEL: Record<OnbReadiness, string> = {
  not_ready: 'In onboarding',
  content_complete: 'Learning done, not yet approved',
  supervised_field_work: 'Ready for supervised field work',
  independent_tasks: 'Cleared for independent work',
  approval_lapsed: 'Approval on record, a step was reopened',
};

export const HELP_CATEGORIES = ['App access', 'Lesson or quiz', 'Schedule', 'Equipment or tools', 'Field question', 'Private / accommodation', 'Other'] as const;
export type HelpCategory = (typeof HELP_CATEGORIES)[number];

export const EQUIPMENT_TYPES = { tool: 'Tool', uniform: 'Uniform', key: 'Key', device: 'Device', access_item: 'Access item', other: 'Other' } as const;

export const TRACKS = { junior: 'Junior technician', experienced: 'Experienced technician', lead: 'Lead technician', contractor: 'Contractor' } as const;

export interface OnbBlocker {
  label: string;
  kind: 'task' | 'access' | 'decision' | 'pending';
}

export interface OnbEligibility {
  contentComplete: boolean;
  supervisedEligible: boolean;
  independentEligible: boolean;
  supervisedBlockers: OnbBlocker[];
  independentBlockers: OnbBlocker[];
  current: OnbReadiness;
  decisions: Array<{ id: string; level: string; scope: string; restrictions: string | null; isOverride: boolean; overrideReason: string | null; decidedByName: string; decidedAt: string }>;
}

export interface OnbSummary {
  requiredTotal: number;
  requiredDone: number;
  pendingVerification: number;
  percent: number;
  phases: Array<{ phase: string; title: string; subtitle: string; total: number; done: number }>;
  nextId: string | null;
  waitingIds: string[];
  overdue: number;
}

/** GET /api/onboarding/me */
export interface OnbMeView {
  name: string;
  level: 'view' | 'edit' | 'manage';
  isAdmin: boolean;
  hasPath: boolean;
  paths: string[];
  tasks: OnbTaskView[];
  summary: OnbSummary;
  readiness: OnbEligibility;
  firstDayInstructions: string | null;
  scheduleNote: { text: string; asOf: string } | null;
  guide: { url: string | null; title: string; chapters: { title: string; url: string }[] };
  mentorName: string | null;
  managerName: string | null;
  /** Counts for managers and mentors: things waiting on them. */
  queue: { reviews: number; help: number; unassigned: number } | null;
}
