/**
 * Ported unchanged in substance from Launchpad (src/lib/seed/curriculum.ts @ 49edc44, D-49). Changes for ProTech OS:
 * the old Replit apps that are now ProTech OS modules (Projects, Time Track, Inventory, ProTrack) have no
 * account-setup step any more (MODULE_APPS below), and text that named them or "ProTech OS" says ProTech OS.
 *
 * ProTech Launchpad starter curriculum, app catalog, documents, team directory and
 * onboarding templates. Pure data — no database access.
 *
 * IMPORTANT: The curriculum, milestones, pass marks, and cadences below are PROPOSED
 * product defaults. They are not existing ProTech policy until the owner reviews and
 * publishes them. Lessons say "proposed — pending owner review" where that matters.
 */
import type { OnbContentBlock as ContentBlock, OnbRubricItem as RubricItem, OnbSimulationStep as SimulationStep, OnbSourceRef as SourceRef } from "@shared/schema";

export type SeedQuestion = {
  kind: "mcq" | "scenario";
  scenario?: string;
  prompt: string;
  options: { id: string; text: string }[];
  correct: string[];
  explanation: string;
  critical?: boolean;
};
export type SeedContent = {
  key: string;
  kind: "lesson" | "quiz" | "scenario" | "simulation" | "practical" | "guide";
  topic: string;
  inLibrary?: boolean;
  title: string;
  summary: string;
  whyItMatters: string;
  estimatedMinutes: number;
  passMark?: number;
  blocks: ContentBlock[];
  rubric?: RubricItem[];
  steps?: SimulationStep[];
  sources?: SourceRef[];
  questions?: SeedQuestion[];
};
export type SeedApp = {
  key: string;
  name: string;
  description: string;
  icon: string;
  category: string;
  requiredForTracks: string[];
  blocksFirstDay: boolean;
  webUrl: string | null;
  webUrlVerified: boolean;
  iosUrl: string | null;
  androidUrl: string | null;
  adminSetupUrl: string | null;
  trainingUrl: string | null;
  provisioningMethod: "self_registration" | "manager_invitation" | "sso_assignment" | "external_manual";
  permissionLevel: string | null;
  dependsOnAppKeys: string[];
  setupInstructions: string;
  troubleshooting: string;
  mfaNotes: string | null;
  verificationMethod: string;
  reviewIntervalDays: number | null;
  adminNotes: string | null;
  status?: "active" | "retired";
  defaultTechnicianVisible?: boolean;
};
export type SeedDocument = { key: string; title: string; appliesTo: "all" | "employee" | "contractor"; requiresFormalSignature: boolean };
export type SeedItem = {
  key: string;
  phase: "A" | "B" | "C" | "D" | "E" | "F";
  kind: "lesson" | "quiz" | "scenario" | "simulation" | "app_access" | "acknowledgment" | "practical" | "guide" | "checkin" | "external_doc";
  title: string;
  description?: string;
  required?: boolean;
  contentKey?: string;
  appKey?: string;
  documentKey?: string;
  dueOffsetDays?: number | null;
  estimatedMinutes?: number;
  prerequisiteKeys?: string[];
  actor?: "trainee" | "manager" | "mentor";
  helperLabel?: string;
};
export type SeedTemplate = { key: string; name: string; description: string; kind: "onboarding" | "refresher"; items: SeedItem[] };
export type SeedDirectory = { kind: "human" | "ai_assistant"; name: string; nickname?: string; title: string; bio: string; howToReach: string; sortOrder: number };

// ---------------------------------------------------------------- helpers
const text = (md: string): ContentBlock => ({ type: "text", md: md.trim() });
const callout = (tone: "info" | "warning" | "safety" | "training", md: string): ContentBlock => ({ type: "callout", tone, md: md.trim() });
const checklist = (prefix: string, items: string[]): ContentBlock => ({
  type: "checklist",
  items: items.map((t, i) => ({ id: `${prefix}-${i + 1}`, text: t })),
});
const steps = (items: [string, string][]): ContentBlock => ({ type: "steps", items: items.map(([title, md]) => ({ title, md: md.trim() })) });
const opts = (...texts: string[]) => texts.map((t, i) => ({ id: "abcdefgh"[i], text: t }));

const PROPOSED = callout("info", "**Proposed — pending owner review.** This is a starting point written for onboarding. Ben or Mike will confirm or edit it before it becomes ProTech policy.");
// ---------------------------------------------------------------- technician guide (ProTech Academy)
/** Supplied by Ben (2026-11-19). A claude.ai artifact share link; editable in Company settings. */
export const GUIDE_URL = "https://claude.ai/artifact/JGe9CQ6HptrpsRkuZD35Bi?sk=zl4FzKFwMpVLxdnr2Fi_QA";
/** ProTech Academy module ids; the guide routes with "#module~<id>". */
export const GUIDE_MODULES: { code: string; id: string; title: string }[] = [
  { code: "00", id: "safe", title: "Safe Work & Scope Boundaries" },
  { code: "01", id: "sf", title: "Signal Flow & Routing" },
  { code: "02", id: "net", title: "Networking & IP" },
  { code: "03", id: "hdmi", title: "HDMI, EDID & Matrices" },
  { code: "04", id: "audio", title: "Audio, Amps, 70V & Audio Matrices" },
  { code: "05", id: "moip", title: "MoIP (Media over IP)" },
  { code: "06", id: "c4", title: "Control4 Integration" },
  { code: "07", id: "samsung", title: "Samsung TV Setup" },
  { code: "08", id: "appletv", title: "Apple TV + Control4 Bridge" },
  { code: "09", id: "denon", title: "Denon AVR" },
  { code: "10", id: "rack", title: "Racks & Power" },
  { code: "11", id: "ts", title: "Troubleshooting & Commissioning" },
  { code: "12", id: "cable", title: "Cabling & Terminations" },
  { code: "13", id: "cam", title: "Cameras, NVR & Access" },
  { code: "14", id: "sec", title: "Security & Alarm Systems" },
  { code: "15", id: "proj", title: "Projectors & Screens" },
  { code: "16", id: "light", title: "Lighting & Electrical Interfaces" },
  { code: "17", id: "mount", title: "Speakers, TV Mounting & Finish Work" },
  { code: "18", id: "sonos", title: "Sonos & Streaming Audio" },
  { code: "A1", id: "qsys", title: "Q-SYS Design (Advanced track)" },
  { code: "A2", id: "c4adv", title: "Control4 Programming (Advanced track)" },
];
export const guideModuleUrl = (id: string) => `${GUIDE_URL}#module~${id}`;
const guideLink = (id: string): ContentBlock => {
  const m = GUIDE_MODULES.find((x) => x.id === id)!;
  return { type: "link", url: guideModuleUrl(id), label: `ProTech Academy · Module ${m.code}: ${m.title}` };
};
/** Which ProTech Academy modules each technical-foundations lesson points to. */
const TECH_GUIDE_MODULES: Record<string, string[]> = {
  "tech-networking": ["net"],
  "tech-cabling": ["cable"],
  "tech-racks": ["rack", "sf"],
  "tech-distributed-av": ["audio", "hdmi", "moip", "sonos"],
  "tech-tv-mounting": ["mount", "samsung"],
  "tech-control": ["c4", "appletv"],
  "tech-lighting-shades": ["light"],
  "tech-cameras-security": ["cam", "sec"],
  "tech-troubleshooting": ["ts"],
  "tech-commissioning": ["ts"],
};

const GUIDE_POINTER = callout("info", "**Primary resource:** ProTech Academy, the technician training guide (links below, or from the Training Library). This lesson is a short orientation; the guide has the detail.");
const SAFETY_STOP = callout(
  "safety",
  "**Stop and escalate.** If something feels unsafe — electrical, heights, heavy lifting, unknown wiring, or drilling where you can't see behind the surface — stop and call your lead or the PM. Passing a quiz in this app does **not** authorize hazardous work or replace required hands-on training.",
);

// Admin-facing source references (Notion pages reviewed November 18, 2026).
const SRC = {
  access: { label: "Notion: Access and integrations", url: "https://app.notion.com/p/419ef63881a681edbf26cd8325b98d61" },
  projects: { label: "Notion: Projects, proposals and scheduling", url: "https://app.notion.com/p/419ef63881a681fab860e2041fa01ec8" },
  sharedOps: { label: "Notion: Shared Ops", url: "https://app.notion.com/p/3f0ef63881a68122a3a4e54ba577bf82" },
  equipment: { label: "Notion: Projects equipment status", url: "https://app.notion.com/p/3f2ef63881a681c5869ee38c93b78f78" },
  sopNotebook: { label: "Notion: Training SOP review notebook (review drafts, not policy)", url: "https://app.notion.com/p/41bef63881a68199b0e1d2dc63b22da2" },
  fieldHandoff: { label: "Notion: Projects setup and field-handoff training draft", url: "https://app.notion.com/p/41bef63881a681cb8da9f01d0b27a283" },
} satisfies Record<string, SourceRef>;

// ---------------------------------------------------------------- directory
export const DIRECTORY: SeedDirectory[] = [
  {
    kind: "human",
    name: "Ben Longjohn",
    title: "Owner",
    bio: "Ben owns ProTech Audio & Video. He sets company direction, approves policies, and signs off on what this onboarding path teaches.",
    howToReach: "Slack (handle set by admin)",
    sortOrder: 1,
  },
  {
    kind: "human",
    name: "Mike Emmerich",
    title: "Project Manager",
    bio: "Mike runs projects and scheduling. He's your go-to for scope questions, schedule changes, and anything a client asks for that isn't on the checklist.",
    howToReach: "Slack (handle set by admin)",
    sortOrder: 2,
  },
  {
    kind: "human",
    name: "Julian",
    nickname: "Jules",
    title: "Technician",
    bio: "Jules is an experienced ProTech technician. Expect to work alongside him in the field — ask questions, he's seen most of it.",
    howToReach: "Slack (handle set by admin)",
    sortOrder: 3,
  },
  {
    kind: "ai_assistant",
    name: "Dale (Team Bot)",
    title: "AI assistant — not a person",
    bio: "An AI assistant with restricted, technician-level connections. It can help find schedules, parts, specs, and draft reports. It can be wrong, and it never grants permission to change scope, buy parts, or alter equipment. The display name is configurable by an admin.",
    howToReach: "Message @dale in Slack",
    sortOrder: 10,
  },
];

// ---------------------------------------------------------------- documents
export const DOCUMENTS: SeedDocument[] = [
  { key: "handbook", title: "Employee / team handbook", appliesTo: "all", requiresFormalSignature: false },
  { key: "confidentiality-privacy", title: "Confidentiality and customer privacy", appliesTo: "all", requiresFormalSignature: false },
  { key: "acceptable-tech-use", title: "Acceptable technology use", appliesTo: "all", requiresFormalSignature: false },
  { key: "vehicle-tool-care", title: "Vehicle and tool care", appliesTo: "all", requiresFormalSignature: false },
  { key: "safety-policy", title: "Field safety policy", appliesTo: "all", requiresFormalSignature: false },
  { key: "contractor-site-rules", title: "Contractor site rules acknowledgment", appliesTo: "contractor", requiresFormalSignature: false },
];

// ---------------------------------------------------------------- apps
const NEVER_SHARE =
  "Never share your password, recovery codes, or MFA codes with anyone — including managers, the Team Bot, or ProTech OS. Don't send screenshots that show secrets.";
const STD_TROUBLE =
  "Check you're using your company email (or the email the invite went to). Look in spam for the invite. Still stuck? Tap \"Need a hand?\" and choose App access — don't include passwords.";

/** Launchpad apps that are now ProTech OS modules: access is the ProTech OS role, so no setup step (plan "dropped"). */
const MODULE_LINKS = {
  "protech-projects": { path: "/jobs", oldHost: "protechprojects.replit.app" },
  "protech-time-track": { path: "/timeclock", oldHost: "protechtimetrack.replit.app" },
  "protech-inventory": { path: "/inventory", oldHost: "protechinventory.replit.app" },
  protrack: { path: "/protrack", oldHost: "protechtracker.replit.app" },
};
export const MODULE_APPS = new Set(Object.keys(MODULE_LINKS));

/** Old assignments may still have a Launchpad default. Keep custom links and stay on the current OS origin. */
export function onboardingWebUrl(key: string, webUrl: string | null) {
  if (key === "companycam" && (webUrl === "https://app.companycam.com" || webUrl === "https://app.companycam.com/")) return "/photos";
  if (!MODULE_APPS.has(key)) return webUrl;
  const { path, oldHost } = MODULE_LINKS[key as keyof typeof MODULE_LINKS];
  const oldRoot = `https://${oldHost}`;
  return webUrl === oldRoot || webUrl === oldRoot + "/" ? path : webUrl;
}


// Keep the existing assignment key and allow managers to verify role access without
// sending technicians to the retired photo service or modifying stored grants.
export const photosTool = {
  setup: `Open Photos in ProTech OS and find your assigned project. Check the client and address before uploading. Your ProTech OS role controls access.\n\n${NEVER_SHARE}`,
  trouble: "If Photos or your project is missing, ask your manager to check your access.",
  verify: "Confirm the technician can open the correct project in Photos.",
};
export function photoToolGuidance<T extends { key: string; setupInstructions: string | null; troubleshooting: string | null }>(tool: T) {
  if (tool.key !== "companycam") return tool;
  const oldSetup = `1. Accept the CompanyCam invitation.\n2. Install the mobile app and sign in.\n3. Find the training project (if shared) and check you can see it.\n\n${NEVER_SHARE}`;
  return {
    ...tool,
    setupInstructions: tool.setupInstructions === oldSetup ? photosTool.setup : tool.setupInstructions,
    troubleshooting: tool.troubleshooting === STD_TROUBLE ? photosTool.trouble : tool.troubleshooting,
  };
}

const ALL_APPS: SeedApp[] = [
  {
    key: "google-workspace",
    name: "Company email (Google Workspace)",
    description: "Your company email, calendar, and shared Drive folders. Other app invitations usually go to this address, so set it up first.",
    icon: "mail",
    category: "Communication",
    requiredForTracks: ["junior", "experienced", "lead"],
    blocksFirstDay: true,
    webUrl: "https://mail.google.com/",
    webUrlVerified: false,
    iosUrl: null,
    androidUrl: null,
    adminSetupUrl: "https://admin.google.com/",
    trainingUrl: null,
    provisioningMethod: "manager_invitation",
    permissionLevel: "Standard user; shared-folder access as assigned",
    dependsOnAppKeys: [],
    setupInstructions: `1. Watch for a message from your manager with your company address and a temporary sign-in link.\n2. Sign in, set your own password, and turn on 2-step verification when prompted.\n3. Open Calendar and check you can see the schedule your manager shares.\n4. Install Gmail and Calendar on your phone if you'd like.\n\n${NEVER_SHARE}`,
    troubleshooting: STD_TROUBLE,
    mfaNotes: "2-step verification expected (confirm with admin policy).",
    verificationMethod: "Manager confirms the account exists in the admin console and the tech can open Calendar.",
    reviewIntervalDays: 365,
    adminNotes: "Confirm the company-domain account policy before creating accounts. Personal-email onboarding is allowed until a company email exists.",
  },
  {
    key: "slack",
    name: "Slack",
    description: "Day-to-day team chat. You'll join the approved channels and set notifications so you hear what matters without the noise.",
    icon: "message-square",
    category: "Communication",
    requiredForTracks: ["junior", "experienced", "lead", "contractor"],
    blocksFirstDay: true,
    webUrl: "https://slack.com/",
    webUrlVerified: false,
    iosUrl: null,
    androidUrl: null,
    adminSetupUrl: null,
    trainingUrl: null,
    provisioningMethod: "manager_invitation",
    permissionLevel: "Member (contractors: single-/multi-channel guest as assigned)",
    dependsOnAppKeys: ["google-workspace"],
    setupInstructions: `1. Accept the Slack invitation sent to your email.\n2. Join the channels your manager lists.\n3. Set notification preferences (mentions and DMs on, quiet hours as you like).\n4. When your manager says it's OK, post a short hello in the designated training channel.\n\n${NEVER_SHARE}`,
    troubleshooting: STD_TROUBLE,
    mfaNotes: null,
    verificationMethod: "Manager sees the member in the workspace and in the right channels.",
    reviewIntervalDays: 365,
    adminNotes: "Contractors: use guest access limited to their project channels.",
  },
  {
    key: "protech-projects",
    name: "Projects in ProTech OS",
    description: "Project scope, technician checklists, equipment status, approved project documents, and daily handoffs. This is where field work is tracked.",
    icon: "folder-kanban",
    category: "Field tools",
    requiredForTracks: ["junior", "experienced", "lead", "contractor"],
    blocksFirstDay: true,
    webUrl: MODULE_LINKS["protech-projects"].path,
    webUrlVerified: true,
    iosUrl: null,
    androidUrl: null,
    adminSetupUrl: null,
    trainingUrl: null,
    provisioningMethod: "manager_invitation",
    permissionLevel: "Technician (checklists, equipment status, documents for assigned projects)",
    dependsOnAppKeys: ["google-workspace"],
    setupInstructions: `1. Your manager adds you to Projects in ProTech OS.\n2. Sign in with the email you were invited with.\n3. Open the training project if one is shared, and find the technician checklist.\n\n${NEVER_SHARE}`,
    troubleshooting: STD_TROUBLE,
    mfaNotes: null,
    verificationMethod: "Manager confirms the account and technician role in Projects.",
    reviewIntervalDays: 180,
    adminNotes: "Confirm a technician account can sign in before day one.",
  },
  {
    key: "protech-time-track",
    name: "Time Clock in ProTech OS",
    description: "Record your own time and a useful work summary. Technicians enter their own time only — no payroll administration.",
    icon: "clock",
    category: "Field tools",
    requiredForTracks: ["junior", "experienced", "lead"],
    blocksFirstDay: true,
    webUrl: MODULE_LINKS["protech-time-track"].path,
    webUrlVerified: true,
    iosUrl: null,
    androidUrl: null,
    adminSetupUrl: null,
    trainingUrl: null,
    provisioningMethod: "manager_invitation",
    permissionLevel: "Individual time entry only",
    dependsOnAppKeys: ["google-workspace"],
    setupInstructions: `1. Your manager adds you to Time Track.\n2. Sign in and find where you enter time and your work summary.\n3. Don't enter real time until your start date.\n\n${NEVER_SHARE}`,
    troubleshooting: STD_TROUBLE,
    mfaNotes: null,
    verificationMethod: "Manager confirms individual (non-admin) access.",
    reviewIntervalDays: 180,
    adminNotes: "Confirm technician sign-in before day one. Subcontractors are tracked by the office without a login. Don't invite them.",
  },
  {
    key: "protech-inventory",
    name: "Inventory in ProTech OS",
    description: "Look up on-hand stock by exact model, quantity, and location, and report discrepancies. Viewing stock doesn't grant permission to edit it.",
    icon: "boxes",
    category: "Field tools",
    requiredForTracks: ["junior", "experienced", "lead"],
    blocksFirstDay: false,
    webUrl: MODULE_LINKS["protech-inventory"].path,
    webUrlVerified: true,
    iosUrl: null,
    androidUrl: null,
    adminSetupUrl: null,
    trainingUrl: null,
    provisioningMethod: "manager_invitation",
    permissionLevel: "Stock lookup; physical movement workflow as approved",
    dependsOnAppKeys: ["google-workspace"],
    setupInstructions: `1. Your manager arranges access.\n2. Practice looking up an item by exact model number.\n3. If a count looks wrong, report it — don't change it unless you've been authorized.\n\n${NEVER_SHARE}`,
    troubleshooting: STD_TROUBLE,
    mfaNotes: null,
    verificationMethod: "Manager confirms the access level (view vs. movement).",
    reviewIntervalDays: 180,
    adminNotes: "Confirm technician sign-in and the access level (view vs. movement).",
  },
  {
    key: "protrack",
    name: "Package Track",
    description: "Package tracking and the authorized pickup/processing workflow. Training never processes a real package.",
    icon: "package",
    category: "Field tools",
    requiredForTracks: ["lead"],
    blocksFirstDay: false,
    webUrl: MODULE_LINKS.protrack.path,
    webUrlVerified: true,
    iosUrl: null,
    androidUrl: null,
    adminSetupUrl: null,
    trainingUrl: null,
    provisioningMethod: "manager_invitation",
    permissionLevel: "As assigned (lookup vs. pickup processing)",
    dependsOnAppKeys: ["google-workspace"],
    setupInstructions: `Your manager will tell you whether you need Package Track and at what level. Pickups follow the authorized manual workflow only.\n\n${NEVER_SHARE}`,
    troubleshooting: STD_TROUBLE,
    mfaNotes: null,
    verificationMethod: "Manager confirms access level.",
    reviewIntervalDays: 180,
    adminNotes: "Processing packages stays manual. Training never processes a real package.",
  },
  {
    key: "companycam",
    name: "Photos",
    description: "Project photos. Every photo goes to the matching project; no customer codes, private household details, or unrelated images.",
    icon: "camera",
    category: "Field tools",
    requiredForTracks: ["junior", "experienced", "lead", "contractor"],
    blocksFirstDay: false,
    webUrl: "/photos",
    webUrlVerified: true,
    iosUrl: null,
    androidUrl: null,
    adminSetupUrl: null,
    trainingUrl: null,
    provisioningMethod: "sso_assignment",
    permissionLevel: "ProTech OS role",
    dependsOnAppKeys: ["google-workspace"],
    setupInstructions: photosTool.setup,
    troubleshooting: photosTool.trouble,
    mfaNotes: null,
    verificationMethod: photosTool.verify,
    reviewIntervalDays: 365,
    adminNotes: null,
  },
  {
    key: "notion",
    name: "Notion (approved technician pages)",
    description: "Only the approved technician knowledge pages — not the internal bot or finance workspace.",
    icon: "book-open",
    category: "Knowledge",
    requiredForTracks: [],
    blocksFirstDay: false,
    webUrl: "https://www.notion.so/",
    webUrlVerified: false,
    iosUrl: null,
    androidUrl: null,
    adminSetupUrl: null,
    trainingUrl: null,
    provisioningMethod: "manager_invitation",
    permissionLevel: "Guest/member on approved technician pages only",
    dependsOnAppKeys: ["google-workspace"],
    setupInstructions: `If assigned, accept the page invitation. You'll only see the pages shared with you.\n\n${NEVER_SHARE}`,
    troubleshooting: STD_TROUBLE,
    mfaNotes: null,
    verificationMethod: "Manager confirms page-level sharing only.",
    reviewIntervalDays: 180,
    adminNotes: "Do not grant workspace-wide access. Bot/finance pages must stay private.",
  },
  {
    key: "d-tools",
    name: "D-Tools Cloud",
    description: "Role-specific only. Technicians normally see approved project info in Projects in ProTech OS and don't need a D-Tools seat.",
    icon: "list-todo",
    category: "Office tools",
    requiredForTracks: [],
    blocksFirstDay: false,
    webUrl: null,
    webUrlVerified: false,
    iosUrl: null,
    androidUrl: null,
    adminSetupUrl: null,
    trainingUrl: null,
    provisioningMethod: "external_manual",
    permissionLevel: "Role-specific (no pricing/margin access for technicians)",
    dependsOnAppKeys: ["google-workspace"],
    setupInstructions: `Only assigned for specific roles. Your manager will explain if it applies to you.\n\n${NEVER_SHARE}`,
    troubleshooting: STD_TROUBLE,
    mfaNotes: null,
    verificationMethod: "Owner confirms seat and role.",
    reviewIntervalDays: 180,
    adminNotes: "No write or provisioning API assumed. Paid seat — confirm before inviting.",
    defaultTechnicianVisible: false,
  },
  {
    key: "team-bot",
    name: "Dale — Team Bot (AI assistant)",
    description: "AI help with schedules, parts, specs, and reports — restricted technician connections only. It can be wrong; it never grants permission.",
    icon: "bot",
    category: "Assistants",
    requiredForTracks: ["junior", "experienced", "lead"],
    blocksFirstDay: false,
    webUrl: null,
    webUrlVerified: false,
    iosUrl: null,
    androidUrl: null,
    adminSetupUrl: null,
    trainingUrl: null,
    provisioningMethod: "manager_invitation",
    permissionLevel: "Technician-restricted connections (no finance/owner data)",
    dependsOnAppKeys: ["slack"],
    setupInstructions: `Dale is ProTech's field-ops AI assistant in Slack. Message **@dale** once your Slack account is set up.\n\n- Include the client or project name in every question.\n- Dale can be wrong. If an answer conflicts with the approved scope, follow the scope and ask the PM.\n- Dale's suggestions never authorize buying parts, changing equipment, or promising scope.\n\n${NEVER_SHARE}`,
    troubleshooting: "If the bot gives a wrong answer, report it with what you asked and what it said (no secrets).",
    mfaNotes: null,
    verificationMethod: "Manager confirms the technician-restricted configuration.",
    reviewIntervalDays: 90,
    adminNotes: "Tech-facing Slack Team Bot is Dale (@dale), per Notion (Dale - Field Ops). Its Notion page says it answers item/catalog costs for client pricing. Confirm that matches the technician financial firewall before onboarding new techs. Never connect owner GrokBot settings or Finance to technician access.",
  },
  {
    key: "ovrc",
    name: "OvrC",
    description: "Remote device management for assigned clients only. Role-specific: training and authorization required before changing live devices.",
    icon: "router",
    category: "Manufacturer & remote",
    requiredForTracks: ["lead"],
    blocksFirstDay: false,
    webUrl: null,
    webUrlVerified: false,
    iosUrl: null,
    androidUrl: null,
    adminSetupUrl: null,
    trainingUrl: null,
    provisioningMethod: "manager_invitation",
    permissionLevel: "Least privilege, assigned clients only",
    dependsOnAppKeys: ["google-workspace"],
    setupInstructions: `Assigned only when your role needs it. Look, don't change, until you're authorized for live changes.\n\n${NEVER_SHARE}`,
    troubleshooting: STD_TROUBLE,
    mfaNotes: "Follow vendor MFA requirements.",
    verificationMethod: "Manager confirms client scope and permission level.",
    reviewIntervalDays: 90,
    adminNotes: null,
  },
  {
    key: "unifi",
    name: "UniFi",
    description: "Network management for assigned client sites. Role-specific: authorization required before changes to live networks.",
    icon: "wifi",
    category: "Manufacturer & remote",
    requiredForTracks: ["lead"],
    blocksFirstDay: false,
    webUrl: null,
    webUrlVerified: false,
    iosUrl: null,
    androidUrl: null,
    adminSetupUrl: null,
    trainingUrl: null,
    provisioningMethod: "manager_invitation",
    permissionLevel: "Least privilege, assigned sites only",
    dependsOnAppKeys: ["google-workspace"],
    setupInstructions: `Assigned only when your role needs it. Changes to live client networks need explicit authorization.\n\n${NEVER_SHARE}`,
    troubleshooting: STD_TROUBLE,
    mfaNotes: "Follow vendor MFA requirements.",
    verificationMethod: "Manager confirms site scope and role.",
    reviewIntervalDays: 90,
    adminNotes: null,
  },
  ...(
    [
      ["control4", "Control4", "house"],
      ["urc", "URC", "app-window"],
      ["josh-ai", "Josh.ai", "mic"],
      ["lutron", "Lutron", "lightbulb"],
    ] as const
  ).map(
    ([key, name, icon]): SeedApp => ({
      key,
      name,
      description: `${name} installer/programming resources and manufacturer education. Role-specific: software access, dealer permissions, and manufacturer certification are separate and assigned individually.`,
      icon,
      category: "Manufacturer & remote",
      requiredForTracks: [],
      blocksFirstDay: false,
      webUrl: null,
      webUrlVerified: false,
      iosUrl: null,
      androidUrl: null,
      adminSetupUrl: null,
      trainingUrl: null,
      provisioningMethod: "external_manual",
      permissionLevel: "Role-specific",
      dependsOnAppKeys: ["google-workspace"],
      setupInstructions: `Your manager will tell you if and when you need ${name} access. Training badges are not manufacturer certifications.\n\n${NEVER_SHARE}`,
      troubleshooting: STD_TROUBLE,
      mfaNotes: null,
      verificationMethod: "Owner/manager confirms dealer-portal access level.",
      reviewIntervalDays: 365,
      adminNotes: "Dealer permissions and certifications are tracked by the manufacturer, not ProTech OS.",
    }),
  ),
  ...(
    [
      ["alarm-com", "Alarm.com"],
      ["alarmnet-360", "AlarmNet 360"],
    ] as const
  ).map(
    ([key, name]): SeedApp => ({
      key,
      name,
      description: `${name} — authorized advanced/service security track only, with explicit access approval.`,
      icon: "shield",
      category: "Security",
      requiredForTracks: ["advanced-security"],
      blocksFirstDay: false,
      webUrl: null,
      webUrlVerified: false,
      iosUrl: null,
      androidUrl: null,
      adminSetupUrl: null,
      trainingUrl: null,
      provisioningMethod: "external_manual",
      permissionLevel: "Explicit approval required",
      dependsOnAppKeys: ["google-workspace"],
      setupInstructions: `Only for the authorized security track. Never record customer alarm codes anywhere in ProTech OS.\n\n${NEVER_SHARE}`,
      troubleshooting: STD_TROUBLE,
      mfaNotes: "Follow vendor MFA requirements.",
      verificationMethod: "Owner approves and confirms access.",
      reviewIntervalDays: 90,
      adminNotes: "Requires explicit owner approval per person.",
      defaultTechnicianVisible: false,
    }),
  ),
  {
    key: "justcall",
    name: "JustCall",
    description: "Company phone/communications — only if your role needs it.",
    icon: "phone",
    category: "Communication",
    requiredForTracks: [],
    blocksFirstDay: false,
    webUrl: null,
    webUrlVerified: false,
    iosUrl: null,
    androidUrl: null,
    adminSetupUrl: null,
    trainingUrl: null,
    provisioningMethod: "manager_invitation",
    permissionLevel: "Conditional",
    dependsOnAppKeys: ["google-workspace"],
    setupInstructions: `Conditional. Your manager will tell you if you need it.\n\n${NEVER_SHARE}`,
    troubleshooting: STD_TROUBLE,
    mfaNotes: null,
    verificationMethod: "Manager confirms seat.",
    reviewIntervalDays: 365,
    adminNotes: "Paid seat — confirm need before inviting.",
  },
  {
    key: "linear",
    name: "Linear",
    description: "Issue tracking — conditional. You don't need a Linear seat to ask for help; use \"Need a hand?\" in ProTech OS.",
    icon: "list-todo",
    category: "Office tools",
    requiredForTracks: [],
    blocksFirstDay: false,
    webUrl: "https://linear.app/",
    webUrlVerified: false,
    iosUrl: null,
    androidUrl: null,
    adminSetupUrl: null,
    trainingUrl: null,
    provisioningMethod: "manager_invitation",
    permissionLevel: "Conditional",
    dependsOnAppKeys: ["google-workspace"],
    setupInstructions: `Conditional. Portal help requests work without Linear.\n\n${NEVER_SHARE}`,
    troubleshooting: STD_TROUBLE,
    mfaNotes: null,
    verificationMethod: "Manager confirms seat.",
    reviewIntervalDays: 365,
    adminNotes: null,
    defaultTechnicianVisible: false,
  },
  {
    key: "hr-signature",
    name: "QuickBooks Payroll — new-hire self-setup",
    description: "Payroll onboarding in QuickBooks Online Payroll. You enter your own address, W-4 and direct-deposit details in QuickBooks Workforce. None of it goes in ProTech OS.",
    icon: "file-signature",
    category: "HR",
    requiredForTracks: [],
    blocksFirstDay: false,
    webUrl: "https://workforce.intuit.com/",
    webUrlVerified: false,
    iosUrl: null,
    androidUrl: null,
    adminSetupUrl: "https://qbo.intuit.com/",
    trainingUrl: "https://quickbooks.intuit.com/learn-support/en-us/help-article/personal-profile/add-personal-info-quickbooks-workforce/L9Jk1blMu_US_en_US",
    provisioningMethod: "external_manual",
    permissionLevel: "Employee self-service only (QuickBooks Workforce). Never QuickBooks accounting access.",
    dependsOnAppKeys: [],
    setupInstructions: `1. Watch for an email invite from **QuickBooks Workforce** (Intuit). Intuit recommends using your **personal** email for Workforce.\n2. Create your Workforce sign-in and enter your address, W-4 tax details and direct-deposit info there.\n3. Come back and mark the paperwork step done. Your manager confirms it in QuickBooks.\n\nNever type your SSN, bank details, or ID numbers into ProTech OS, Slack, or a help request.\n\n${NEVER_SHARE}`,
    troubleshooting: "Invite expired or not received? Use “Need a hand?” (don't include personal details). Your manager can resend the Workforce invite from QuickBooks.",
    mfaNotes: "Intuit may ask you to set up two-step verification. Never share the codes with anyone.",
    verificationMethod: "Manager confirms in QuickBooks Online Payroll that the employee's self-setup is complete.",
    reviewIntervalDays: null,
    adminNotes: "Payroll stays the existing QuickBooks Online UI workflow. When adding the employee in QBO Payroll, choose the option inviting them to enter their personal, tax and banking info (employee self-setup → QuickBooks Workforce invite). Availability depends on the payroll plan. Keep a copy of the W-4 per Intuit guidance. Never grant QBO accounting access for onboarding. Documents needing a formal signature can use Dropbox Sign.",
    defaultTechnicianVisible: false,
  },
  ...(
    [
      ["fireflies", "Fireflies"],
      ["plaud", "Plaud"],
    ] as const
  ).map(
    ([key, name]): SeedApp => ({
      key,
      name,
      description: `${name} — optional, role-specific meeting/documentation tool. Not a default technician seat.`,
      icon: "mic",
      category: "Office tools",
      requiredForTracks: [],
      blocksFirstDay: false,
      webUrl: null,
      webUrlVerified: false,
      iosUrl: null,
      androidUrl: null,
      adminSetupUrl: null,
      trainingUrl: null,
      provisioningMethod: "external_manual",
      permissionLevel: "Optional",
      dependsOnAppKeys: ["google-workspace"],
      setupInstructions: `Optional. Never record customers without following the privacy policy.\n\n${NEVER_SHARE}`,
      troubleshooting: STD_TROUBLE,
      mfaNotes: null,
      verificationMethod: "Manager confirms seat.",
      reviewIntervalDays: 365,
      adminNotes: null,
      defaultTechnicianVisible: false,
    }),
  ),
];

// ---------------------------------------------------------------- content: Phase A
const PHASE_A: SeedContent[] = [
  {
    key: "welcome-protech",
    kind: "lesson",
    topic: "Welcome",
    title: "Welcome to ProTech — what we install",
    summary: "Who we are, where we work, and the kinds of systems you'll help install.",
    whyItMatters: "Knowing the whole picture helps you understand why each install detail matters to the client.",
    estimatedMinutes: 5,
    blocks: [
      text(`
**Welcome to ProTech Audio & Video.** We're a residential and commercial integration company serving Philadelphia and the surrounding Pennsylvania and New Jersey suburbs.

We design and install technology that people use every day:

- **Networking and Wi-Fi** — the foundation everything else depends on
- **Distributed audio and video** — music and TV throughout a home or business
- **Home theaters** and media rooms
- **Smart-home control** — one app or remote for everything
- **Lighting and shades**
- **Cameras and alarm systems**
- **Golf simulators**
`),
      text(`
### What a good day looks like
You show up prepared, work carefully in someone's home or business, leave it cleaner than you found it, and tell the team exactly what got done and what's left. That's most of the job — the technical skills build on top of it.
`),
      callout("training", "Onboarding in ProTech OS stays useful afterward: your outside-tools list and the Training Library live here for good."),
      checklist("welcome", ["I know the main system types ProTech installs", "I know ProTech OS stays available after onboarding"]),
    ],
  },
  {
    key: "meet-the-team",
    kind: "lesson",
    topic: "Welcome",
    title: "Meet the team",
    summary: "Who's who, who to ask for what, and how the AI assistant fits in.",
    whyItMatters: "Asking the right person early saves hours and avoids mistakes in a client's home.",
    estimatedMinutes: 4,
    blocks: [
      text(`
- **Ben Longjohn — Owner.** Company direction and policy approvals.
- **Mike Emmerich — Project Manager.** Scope, scheduling, and anything a client asks for that isn't on the checklist.
- **Julian ("Jules") — Technician.** Experienced in the field; you'll likely work alongside him.
- **Your mentor** — assigned to you personally (see your Home screen).

The full, up-to-date directory is on your Home screen.
`),
      callout(
        "info",
        "**The Team Bot is an AI assistant, not a person.** It can help you look things up, but it can be wrong and it can't give permission for anything. People make decisions; the bot helps you find information.",
      ),
      checklist("team", ["I know who to ask about scope and schedule changes", "I know the Team Bot is an AI assistant, not a teammate who can approve things"]),
    ],
  },
  {
    key: "first-day-prep",
    kind: "lesson",
    topic: "Getting started",
    title: "Getting ready for your first day",
    summary: "Arrival, clothing/PPE, tools, and the calendar — what to check before day one.",
    whyItMatters: "A smooth first morning starts the night before.",
    estimatedMinutes: 5,
    blocks: [
      text(`
Your manager will add the specifics for your first day to ProTech OS. Look for:

- **Arrival instructions** — where and when to meet
- **Clothing and PPE** — what to wear and any safety gear
- **Tool list** — what to bring vs. what ProTech provides

If any of these say "not supplied yet", that's on us, not you — ask your manager.
`),
      steps([
        ["Open your calendar", "Confirm you can see the approved schedule. The assigned calendar is always what counts."],
        ["Finish app setup", "Do the setup tasks in **Tools** (Onboarding → Tools) that you can do now. Some will be waiting on your manager — that's normal."],
        ["Confirm your details", "Check your preferred name and contact details in your profile. We only ask for what's needed."],
      ]),
      checklist("prep", ["I know where to find first-day instructions", "I've opened my calendar (or flagged that I can't)", "I know which app tasks are waiting on my manager"]),
    ],
  },
  {
    key: "asking-for-help",
    kind: "lesson",
    topic: "Getting started",
    title: "How to ask for help (and raise things privately)",
    summary: "Use \"Need a hand?\", what to include, and how to raise an access blocker or accommodation privately.",
    whyItMatters: "Getting unstuck fast is a skill. So is knowing what never to put in a message.",
    estimatedMinutes: 4,
    blocks: [
      text(`
Tap **Need a hand?** anywhere in ProTech OS. It attaches the step you're on, so your manager sees the context.

**Include:** what you were trying to do, what happened, and what you already tried.

**Never include:** passwords, MFA codes, customer alarm or gate codes, or private household details.
`),
      callout(
        "info",
        "**Private matters** — an access problem you'd rather not post in a channel, or an accommodation need — choose the **Private / accommodation** category. Only your manager (and the owner) can see it.",
      ),
      checklist("help", ["I know where the Need a hand? button is", "I know never to include passwords or customer codes", "I know how to raise something privately"]),
    ],
  },
];

// ---------------------------------------------------------------- content: Phase B
const PHASE_B: SeedContent[] = [
  {
    key: "professional-conduct",
    kind: "lesson",
    topic: "The ProTech way",
    title: "Working in occupied homes and businesses",
    summary: "Professional behavior when people live or work where you're installing.",
    whyItMatters: "Clients judge ProTech by how you behave in their space as much as by the finished system.",
    estimatedMinutes: 6,
    blocks: [
      text(`
You are a guest. Act like one.

- Greet the client, introduce yourself, and say what you'll be doing today.
- Ask before moving furniture, entering rooms not in scope, or using outlets/restrooms.
- Keep noise, music, and phone calls professional.
- Don't comment on the home, belongings, or other contractors' work.
- In commercial sites, follow the site's sign-in and access rules.
`),
      text(`
### Privacy
You'll see private things — family photos, documents, screens. Don't photograph, share, or discuss them. If something is in your way, ask the client to move it.
`),
      PROPOSED,
      checklist("conduct", ["I introduce myself and today's plan", "I ask before entering rooms or moving things", "I don't photograph or discuss private belongings"]),
    ],
  },
  {
    key: "communication-eta",
    kind: "lesson",
    topic: "The ProTech way",
    title: "Being on time and communicating ETAs",
    summary: "Arrive on time, send ETAs through the approved channel, and tell your manager about delays.",
    whyItMatters: "Clients plan their day around us. A heads-up turns a delay into a non-event.",
    estimatedMinutes: 4,
    blocks: [
      text(`
- **Arrive on time.** Plan for traffic and loading.
- **ETA messages** go through the approved channel your manager specifies — not from your personal number unless told to.
- **Running late?** Tell your manager first, then follow their direction on notifying the client.
- **Keep it short and specific:** "Running about 20 minutes behind — new ETA 9:20."
`),
      PROPOSED,
      checklist("eta", ["I know the approved channel for ETA messages", "I tell my manager before a delay affects the client"]),
    ],
  },
  {
    key: "protect-the-home",
    kind: "lesson",
    topic: "The ProTech way",
    title: "Protecting floors, finishes, and privacy — and cleaning up",
    summary: "Drop cloths, shoe covers, dust control, and leaving the space better than you found it.",
    whyItMatters: "A scratched floor or dusty TV room can undo a great install.",
    estimatedMinutes: 5,
    blocks: [
      steps([
        ["Before work", "Lay protection on floors and furniture in your work path. Note existing damage and tell your lead before you start."],
        ["During work", "Control dust when cutting or drilling. Keep tools and boxes off finished surfaces."],
        ["After work", "Vacuum, wipe down, remove all packaging and offcuts, and put moved items back."],
      ]),
      callout("warning", "If you damage something, tell your lead or the PM right away. Hiding it always makes it worse."),
      checklist("protect", ["I protect floors and furniture in my path", "I report pre-existing damage before starting", "I report any damage I cause immediately", "I leave the area clean"]),
    ],
  },
  {
    key: "scope-and-checklist",
    kind: "lesson",
    topic: "The ProTech way",
    title: "Scope and today's technician checklist",
    summary: "Read the confirmed scope and checklist before work; report surprises instead of expanding scope.",
    whyItMatters: "Silently adding work creates unpaid labor, billing disputes, and missing documentation.",
    estimatedMinutes: 6,
    sources: [SRC.projects, SRC.fieldHandoff],
    blocks: [
      text(`
Before you touch anything:

1. Open the project in **Projects** in ProTech OS and confirm it's the right job and phase.
2. Read the **confirmed scope**.
3. Read **today's technician checklist**.
4. Note anything that's unclear or looks blocked.
`),
      text(`
### When reality doesn't match the plan
Unexpected conditions happen — a wall with no access, a missing wire, a client who wants something different. **Report it. Don't silently expand scope.** Document what you found and contact the PM.
`),
      checklist("scope", ["I read scope and the checklist before starting", "I confirm the correct project and phase", "I report unexpected conditions instead of improvising extra work"]),
    ],
  },
  {
    key: "stop-and-escalate",
    kind: "lesson",
    topic: "Safety",
    title: "When to stop and call the PM",
    summary: "Clear triggers for stopping work and escalating — safety, scope, and uncertainty.",
    whyItMatters: "Stopping early is always cheaper than fixing a mistake, an injury, or a damaged home.",
    estimatedMinutes: 5,
    blocks: [
      SAFETY_STOP,
      text(`
**Stop and contact your lead or the PM when:**

- Anything involves electrical work beyond your authorization, or you find unexpected wiring
- Work at height, on ladders, or with heavy mounting feels unsafe
- You'd need to drill where you can't see what's behind the surface
- A client asks for something not in scope
- The equipment on site doesn't match the plan
- You're unsure — that alone is enough
`),
      callout("info", "Nobody at ProTech will be upset that you stopped to ask. Rushing ahead is the thing we want to avoid."),
      checklist("stop", ["I know the stop-and-escalate triggers", "I understand a quiz doesn't authorize hazardous work"]),
    ],
  },
  {
    key: "daily-summary-handoff",
    kind: "lesson",
    topic: "The ProTech way",
    title: "Daily work summaries and handoffs",
    summary: "What a useful end-of-day summary contains, with examples.",
    whyItMatters: "The next person on the job — or the PM talking to the client — depends on your summary.",
    estimatedMinutes: 6,
    sources: [SRC.fieldHandoff],
    blocks: [
      text(`
A good daily summary answers four questions:

1. **What got done?** Specific rooms/items.
2. **What's left?** Punch items and remaining checklist items.
3. **What's blocked or unexpected?** And who knows about it.
4. **What does the next visit need?** Parts, access, decisions.
`),
      callout(
        "training",
        "**Weak:** \"Worked on the theater.\"\n\n**Strong:** \"Mounted theater TV and ran HDMI to rack. Remaining: soundbar bracket (wrong bracket on site — PM notified). Client asked about an extra patio speaker — routed to PM, not promised.\"",
      ),
      checklist("summary", ["My summary covers done / left / blocked / next", "I name specific rooms and items"]),
    ],
  },
  {
    key: "van-tools-equipment",
    kind: "lesson",
    topic: "The ProTech way",
    title: "Van organization, tools, and equipment accountability",
    summary: "Keep the van organized, count tools, and treat physical equipment as accountable items.",
    whyItMatters: "Lost tools and misplaced equipment cost time and money and delay clients.",
    estimatedMinutes: 4,
    blocks: [
      text(`
- Load only after confirming what the job needs — and **record loadout only after you've physically verified it**.
- Keep a consistent layout so anyone can find things.
- Count tools at the end of the day.
- Equipment status in Projects should match where things physically are.
`),
      PROPOSED,
      checklist("van", ["I record loadout only after physically verifying it", "I count tools at the end of the day"]),
    ],
  },
  {
    key: "photo-documentation",
    kind: "lesson",
    topic: "Documentation",
    title: "Photo and video documentation",
    summary: "What to capture, where it goes, and what never to photograph.",
    whyItMatters: "Photos protect the client, the company, and you — and help the next tech.",
    estimatedMinutes: 6,
    sources: [SRC.sharedOps],
    blocks: [
      text(`
**Capture:** before/after of each work area, rack and wiring, labels, wall plates, mounting, and anything unexpected.

In **Photos**, check the project name and address before uploading.

**Never capture:** customer credentials, alarm/gate codes, private documents, family photos, or anything irrelevant to the work.
`),
      callout(
        "info",
        "**Cadence — proposed, pending owner review.** Earlier business context describes weekly photo/video documentation as part of the technician role (not a bonus program). Your manager will confirm the expected cadence.",
      ),
      checklist("photos", ["I check the project in Photos before uploading", "I never photograph codes, credentials, or private items"]),
    ],
  },
];

// ---------------------------------------------------------------- content: operational (section 8)
const OPS: SeedContent[] = [
  {
    key: "equipment-status",
    kind: "lesson",
    topic: "Operations",
    title: "Equipment status: ordered, delivered, staged, on-site, installed",
    summary: "Each status is a different fact. Learn the Projects status values and the separate Staged and Installed fields.",
    whyItMatters: "A wrong status sends people to the wrong place and tells the client something untrue.",
    estimatedMinutes: 7,
    sources: [SRC.equipment, SRC.projects],
    blocks: [
      text(`
Ordered, delivered, staged, on-site, and installed are **different facts**. Only record what you know to be true.

**Projects equipment status values:**
Not Ordered · Client Supplied · Ordered · Couriered · In Transit · Staples · Inventory · Locker · Returned · Van · Onsite

**Staged** and **Installed** are **separate fields**, not status values.
`),
      text(`
### Common traps
- A shipment arriving at **Staples** is not **staged** in the locker. Someone has to physically move it.
- A **tracking email** is not proof of delivery to the right place — and definitely not proof of installation.
- There is **no "Received" status**. Use the value that matches where the item physically is.
- Finishing the overall project doesn't mean every item is installed. Mark each item based on what actually happened.
`),
      callout("warning", "Only update statuses you're authorized to change, and only after you've physically verified them."),
      checklist("status", ["I know the Projects status values", "I know Staged and Installed are separate fields", "I know there's no \"Received\" status"]),
    ],
  },
  {
    key: "inventory-basics",
    kind: "lesson",
    topic: "Operations",
    title: "Inventory: what's really on hand",
    summary: "Exact model, quantity, location, and commitments — and how to report discrepancies.",
    whyItMatters: "Assuming stock exists can leave a crew on site without the part.",
    estimatedMinutes: 5,
    sources: [SRC.sharedOps],
    blocks: [
      text(`
**Inventory in ProTech OS is the source for on-hand stock.** When you look something up, check:

- the **exact model** (not a similar one)
- the **quantity**
- the **location**
- whether units are already **committed** to another job

A search result is not proof that an uncommitted unit exists. A **reservation is not physical staging.**
`),
      callout("warning", "If the count doesn't match what's on the shelf, **report the discrepancy**. Don't invent counts or change inventory unless you're authorized to."),
      checklist("inv", ["I check model, quantity, location, and commitments", "I report discrepancies instead of editing counts"]),
    ],
  },
  {
    key: "project-records",
    kind: "lesson",
    topic: "Operations",
    title: "Project records and checklists",
    summary: "Checklists live in Projects in ProTech OS. Use the right job and phase; record real exceptions.",
    whyItMatters: "Accurate records are how the office knows what to bill, order, and schedule next.",
    estimatedMinutes: 4,
    sources: [SRC.projects, SRC.fieldHandoff],
    blocks: [
      text(`
- Technician checklists belong in **Projects** in ProTech OS.
- Use the **correct job and phase**.
- Don't mark all equipment installed because the overall project finished.
- Record actual exceptions and **punch items** — what's left, and why.
`),
      checklist("records", ["I use the correct job and phase", "I record punch items and exceptions honestly"]),
    ],
  },
  {
    key: "documents-vs-photos",
    kind: "lesson",
    topic: "Documentation",
    title: "Documents vs. photos: where things go",
    summary: "Save documents in Projects and job photos in the matching project in Photos.",
    whyItMatters: "Files in the wrong place are effectively lost.",
    estimatedMinutes: 4,
    sources: [SRC.sharedOps, SRC.projects],
    blocks: [
      text(`
- **Approved non-photo project documents** (manuals, signed sheets, drawings) → the correct **Projects document area**.
- **Project photos** → the matching project in **Photos**.
- A legible **scan of a document is still a document**, even if the file is a JPG.
- Never upload customer credentials, security codes, private household information, or irrelevant images.
`),
      checklist("docs", ["I save documents in Projects and job photos in Photos", "I know a JPG scan of a document is a document"]),
    ],
  },
  {
    key: "time-entry",
    kind: "lesson",
    topic: "Operations",
    title: "Recording your time",
    summary: "Record your own actual time. Crew elapsed time and payroll hours are different things.",
    whyItMatters: "Accurate individual time keeps payroll right and project costs honest.",
    estimatedMinutes: 5,
    blocks: [
      text(`
**Each person records their own actual time** in Time Clock in ProTech OS, with a useful work summary.

**Crew elapsed time is not payroll hours.** If a two-person crew is on site for eight hours, the job has 8 elapsed hours on site — and **each person worked 8 hours**, not 16.
`),
      callout(
        "info",
        "Break, overtime, and rounding rules are set by the owner. Your manager will explain the configured policy — this lesson doesn't define one.",
      ),
      checklist("time", ["I record only my own time", "I understand crew elapsed time vs. individual hours"]),
    ],
  },
  {
    key: "scope-changes",
    kind: "lesson",
    topic: "Operations",
    title: "Handling scope-change requests",
    summary: "Document the request and route it to the PM. Don't promise pricing or approve changes.",
    whyItMatters: "Promises on site become disputes later. Routing it properly protects you and the client.",
    estimatedMinutes: 6,
    sources: [SRC.projects],
    blocks: [
      text(`
When a client asks for something extra, **capture**:

- what they asked for
- where (room/location)
- why, if they said
- quantities if known
- photos when appropriate

Then **route it to the PM** (or approved owner). A friendly line works: *"Great idea — I'll pass that to Mike so he can follow up with you."*
`),
      callout("warning", "**Don't** promise pricing, authorize purchases, or mark a change order accepted."),
      text(`
### Awareness: how the office handles it
The office keeps an **unsent rolling D-Tools draft** for change requests and starts a new draft after the previous one is actually sent. This is just so you understand the process — it doesn't give technicians billing authority.
`),
      checklist("scopechg", ["I capture what/where/why/quantity", "I route requests to the PM", "I never promise price or approve changes"]),
    ],
  },
  {
    key: "schedule-pattern",
    kind: "lesson",
    topic: "Operations",
    title: "How scheduling works",
    summary: "The general operating pattern and why your assigned calendar always controls.",
    whyItMatters: "Knowing the pattern helps you plan; the calendar tells you what's real.",
    estimatedMinutes: 3,
    sources: [SRC.projects],
    blocks: [
      text(`
**Operating pattern (as documented November 2026 — editable):** project work is scheduled primarily **Monday through Thursday, four ten-hour days**. Mike's schedule supports **Friday service** availability.

**Your assigned calendar always controls.** This pattern isn't anyone's contract, and it can change.
`),
      PROPOSED,
      checklist("sched", ["I know my assigned calendar controls my schedule"]),
    ],
  },
  {
    key: "ai-assistance",
    kind: "lesson",
    topic: "Operations",
    title: "Using the Team Bot well",
    summary: "Ask useful questions with project context, report errors, and remember: AI isn't permission.",
    whyItMatters: "A good question gets a useful answer; a wrong answer followed blindly can cause real damage.",
    estimatedMinutes: 5,
    blocks: [
      text(`
**Ask with context:** include the project name, room, and model number.
*"For Training Residence, living room: what's the scheduled TV mount model?"*

**Check it:** compare answers with the approved scope and checklist.

**Report errors:** tell your manager what you asked and what it said (no passwords or codes).
`),
      callout(
        "warning",
        "**An AI suggestion is not permission.** It can't authorize changing equipment, buying parts, or promising scope. If the bot conflicts with the approved scope, follow the scope and ask the PM.",
      ),
      callout("info", "The Team Bot only has restricted technician connections. It should never show finance or HR data — report it if it does."),
      checklist("ai", ["I include project context in questions", "I treat AI answers as suggestions, not permission", "I report wrong answers"]),
    ],
  },
];

// ---------------------------------------------------------------- content: Phase D (technical foundations)
const TECH_TOPICS: [string, string, string, string[]][] = [
  ["tech-networking", "Networking and Wi-Fi basics", "The network is the foundation: every other system depends on it.", [
    "Most systems we install — streaming, control, cameras — fail if the network is weak.",
    "Learn ProTech's standard: where gear lives, how access points are placed, and how things are labeled.",
    "Never change a live client network without authorization from your lead.",
  ]],
  ["tech-cabling", "Structured cabling and labeling", "Clean, labeled cabling makes every future visit faster.", [
    "Label both ends of every cable using the project's labeling scheme.",
    "Respect bend radius and keep low-voltage separated from power as the guide specifies.",
    "Leave service loops where the guide calls for them; document what you ran.",
  ]],
  ["tech-racks", "Racks and signal flow", "Understanding signal flow is how you troubleshoot quickly.", [
    "Trace the path: source → switching/processing → amplification → display/speakers.",
    "Rack layout follows the project drawings; ventilation and power matter.",
    "Photograph the finished rack front and back for the project record.",
  ]],
  ["tech-distributed-av", "Distributed audio and video", "Music and video throughout a space, done right.", [
    "Zones, sources, and control must match the design.",
    "Speaker placement and wiring follow the drawings — ask before deviating.",
    "Test every zone and source before calling it done.",
  ]],
  ["tech-tv-mounting", "TV mounting and protection", "A mount is a safety item, not just a bracket.", [
    "Confirm the mount, wall type, and what's behind the wall before drilling.",
    "Two people for large displays. Protect the screen and the floor.",
    "Mounting is supervised until your mentor signs off the practical safety check.",
  ]],
  ["tech-control", "Control systems", "Control ties everything together for the client.", [
    "Programming and dealer access are separate, role-specific permissions.",
    "Know which control platform the project uses before you arrive.",
    "Don't change programming on a live system without authorization.",
  ]],
  ["tech-lighting-shades", "Lighting and shades", "Lighting and shades touch line voltage and the client's daily routine.", [
    "Line-voltage work is only done by people authorized and qualified for it.",
    "Follow the manufacturer's education resources assigned to you.",
    "Stop and escalate if anything doesn't match the plan.",
  ]],
  ["tech-cameras-security", "Cameras and security", "Security systems demand extra care for privacy and access.", [
    "Never record or store customer alarm codes, camera passwords, or access codes.",
    "Alarm platforms are an authorized advanced track only.",
    "Camera placement must respect privacy and the approved scope.",
  ]],
  ["tech-troubleshooting", "Troubleshooting approach", "A calm, repeatable method beats guessing.", [
    "Start with the simplest layer: power, connections, network.",
    "Change one thing at a time and note what you changed.",
    "Escalate early with what you've tried — that's useful, not a failure.",
  ]],
  ["tech-commissioning", "Commissioning and handoff", "The job isn't done until it's tested, documented, and explained.", [
    "Test every system against the scope and checklist.",
    "Document final settings and labels in the right place (no passwords in ProTech OS).",
    "Record punch items honestly in the daily summary.",
  ]],
];

const TECH: SeedContent[] = TECH_TOPICS.map(([key, title, why, points]) => ({
  key,
  kind: "lesson",
  topic: "Technical foundations",
  title,
  summary: points[0],
  whyItMatters: why,
  estimatedMinutes: 5,
  blocks: [
    GUIDE_POINTER,
    ...(TECH_GUIDE_MODULES[key] ?? []).map(guideLink),
    text(points.map((p) => `- ${p}`).join("\n")),
    ...(["tech-tv-mounting", "tech-lighting-shades", "tech-networking", "tech-cabling"].includes(key) ? [SAFETY_STOP] : []),
    callout("info", "A completion badge in ProTech OS is **not** a manufacturer certification."),
    checklist(key, ["I read the matching section of the technician guide (or flagged that it isn't available yet)", "I know when to stop and ask my lead"]),
  ],
}));

// ---------------------------------------------------------------- quizzes
const QUIZZES: SeedContent[] = [
  {
    key: "quiz-protech-way",
    kind: "quiz",
    topic: "The ProTech way",
    title: "Check: the ProTech way",
    summary: "Conduct, communication, scope, and escalation.",
    whyItMatters: "Confirms you're ready to work respectfully in someone's home.",
    estimatedMinutes: 6,
    passMark: 80,
    blocks: [text("Answer each question. You'll get feedback after you submit. You can retry — there's no penalty.")],
    questions: [
      { kind: "mcq", prompt: "You need to move a client's armchair to reach a wall plate. What do you do?", options: opts("Move it carefully and put it back", "Ask the client first", "Skip the wall plate"), correct: ["b"], explanation: "You're a guest. Ask before moving belongings." },
      { kind: "mcq", prompt: "You'll be 25 minutes late. Who do you tell first?", options: opts("The client, from your personal phone", "Your manager, then follow their direction", "No one if you can make it up later"), correct: ["b"], explanation: "Tell your manager first and use the approved channel for client ETAs." },
      { kind: "mcq", prompt: "While working you find unexpected wiring behind a wall. What's correct?", options: opts("Work around it quietly", "Stop and contact your lead or the PM", "Remove it if it looks abandoned"), correct: ["b"], explanation: "Unexpected conditions are a stop-and-escalate trigger.", critical: true },
      { kind: "mcq", prompt: "You passed a ProTech OS quiz on ladder safety. Does that authorize you to do unsupervised high-wall mounting?", options: opts("Yes", "No — hazardous work needs supervisor sign-off and required training"), correct: ["b"], explanation: "A quiz never authorizes hazardous work or replaces required training.", critical: true },
      { kind: "mcq", prompt: "Which daily summary is most useful?", options: opts("Worked on theater.", "Mounted theater TV, ran HDMI to rack. Left: soundbar bracket (wrong one on site, PM notified).", "Busy day, will finish tomorrow."), correct: ["b"], explanation: "Specific done / left / blocked details help the next person." },
      { kind: "mcq", prompt: "Where do you record loadout?", options: opts("Before leaving the shop, based on the plan", "Only after physically verifying the items"), correct: ["b"], explanation: "Record only what you've physically verified." },
    ],
  },
  {
    key: "quiz-operations",
    kind: "quiz",
    topic: "Operations",
    title: "Check: equipment, inventory, documents, and time",
    summary: "The operational distinctions that keep ProTech's records accurate.",
    whyItMatters: "These mistakes are easy to make and costly to unwind.",
    estimatedMinutes: 8,
    passMark: 80,
    sources: [SRC.equipment, SRC.projects],
    blocks: [text("Answer each question. Feedback explains the reasoning and links back to the lesson.")],
    questions: [
      { kind: "mcq", prompt: "Which of these is NOT a Projects equipment status value?", options: opts("Staples", "Locker", "Received", "Onsite"), correct: ["c"], explanation: "There's no \"Received\" status. Use the value matching where the item physically is." },
      { kind: "mcq", prompt: "Staged and Installed are…", options: opts("Status values", "Separate fields from the status", "The same thing"), correct: ["b"], explanation: "Staged and Installed are separate fields." },
      { kind: "mcq", prompt: "A tracking email says the receiver was delivered. What does that prove?", options: opts("It's installed", "It's staged in the locker", "Only that the carrier reported a delivery"), correct: ["c"], explanation: "A tracking email isn't proof of staging or installation." },
      { kind: "mcq", prompt: "Inventory search shows 2 of a model. What else do you check?", options: opts("Nothing — 2 are available", "Location and whether they're committed to another job"), correct: ["b"], explanation: "A search result isn't proof of an uncommitted unit." },
      { kind: "mcq", prompt: "A legible scan of a signed equipment sheet is saved as a JPG. Where does it go?", options: opts("Photos, because it's an image", "The Projects document area, because it's a document"), correct: ["b"], explanation: "A scan of a document is still a document." },
      { kind: "mcq", prompt: "You and a partner were on site 8 hours. How many hours do you record?", options: opts("16", "8", "4"), correct: ["b"], explanation: "Each person records their own actual time." },
      { kind: "mcq", prompt: "May you change inventory counts to match what you see on the shelf?", options: opts("Yes, always", "Only if authorized — otherwise report the discrepancy"), correct: ["b"], explanation: "Report discrepancies; don't make unauthorized inventory changes.", critical: true },
    ],
  },
  {
    key: "quiz-documentation-ai",
    kind: "quiz",
    topic: "Documentation",
    title: "Check: photos, privacy, and the Team Bot",
    summary: "Documentation quality, privacy, and using AI responsibly.",
    whyItMatters: "Documentation and privacy mistakes can harm clients.",
    estimatedMinutes: 5,
    passMark: 80,
    blocks: [text("Answer each question. You can retry.")],
    questions: [
      { kind: "mcq", prompt: "Which photo should NOT be uploaded?", options: opts("Finished rack, front and back", "The client's alarm keypad showing the code on a sticky note", "Wall plate labels"), correct: ["b"], explanation: "Never capture codes, credentials, or private details.", critical: true },
      { kind: "mcq", prompt: "Before uploading photos, you should…", options: opts("Check the project in Photos matches the job", "Upload to the most recent project"), correct: ["a"], explanation: "Always confirm the matching project." },
      { kind: "mcq", prompt: "The Team Bot suggests swapping to a different amplifier model. You…", options: opts("Swap it — the bot knows", "Follow the approved scope and ask the PM"), correct: ["b"], explanation: "An AI suggestion is not permission.", critical: true },
      { kind: "mcq", prompt: "What makes a good Team Bot question?", options: opts("\"What's the mount?\"", "\"Training Residence, living room: what TV mount model is scheduled?\""), correct: ["b"], explanation: "Include project and location context." },
    ],
  },
  {
    key: "quiz-tech-safety",
    kind: "quiz",
    topic: "Safety",
    title: "Check: technical foundations and safety",
    summary: "Labeling, live systems, mounting, and when to stop.",
    whyItMatters: "Confirms the safety boundaries before supervised field work.",
    estimatedMinutes: 6,
    passMark: 80,
    blocks: [SAFETY_STOP],
    questions: [
      { kind: "mcq", prompt: "Where do you label a cable?", options: opts("One end", "Both ends, using the project scheme"), correct: ["b"], explanation: "Both ends, every time." },
      { kind: "mcq", prompt: "You have UniFi access for a client site. May you change the live network to test something?", options: opts("Yes", "Only with explicit authorization from your lead"), correct: ["b"], explanation: "Access is not authorization to change live systems.", critical: true },
      { kind: "mcq", prompt: "You're about to drill and can't see what's behind the wall. What do you do?", options: opts("Drill slowly", "Stop and check with your lead"), correct: ["b"], explanation: "Drilling blind is a stop-and-escalate trigger.", critical: true },
      { kind: "mcq", prompt: "Is a ProTech OS training badge a manufacturer certification?", options: opts("Yes", "No"), correct: ["b"], explanation: "Training badges are not manufacturer certifications." },
      { kind: "mcq", prompt: "First troubleshooting step for a dead zone?", options: opts("Replace the amplifier", "Check power, connections, and network first"), correct: ["b"], explanation: "Start with the simplest layer and change one thing at a time." },
    ],
  },
];

// ---------------------------------------------------------------- scenarios (≥10, all 8 spec examples)
const SCENARIOS: SeedContent[] = [
  {
    key: "scenarios-equipment",
    kind: "scenario",
    topic: "Operations",
    title: "Scenarios: equipment and stock",
    summary: "Realistic situations about deliveries, staging, stock, and installed items.",
    whyItMatters: "Practice the judgment calls before they happen on a real job.",
    estimatedMinutes: 8,
    passMark: 80,
    sources: [SRC.equipment],
    blocks: [callout("training", "All projects in these scenarios are fictional training examples.")],
    questions: [
      {
        kind: "scenario",
        scenario: "The tracking page says the Training Residence receiver was delivered to Staples this morning. The PM asks if it's ready for tomorrow's install.",
        prompt: "What's the accurate answer?",
        options: opts("Yes, it's staged", "It's at Staples — not staged in the locker yet; someone needs to pick it up and stage it", "It's installed"),
        correct: ["b"],
        explanation: "Delivered to Staples is not staged. Staging requires physically moving it.",
      },
      {
        kind: "scenario",
        scenario: "Inventory shows one network switch of the right model in the shop. When you get there, the shelf is empty.",
        prompt: "What do you do?",
        options: opts("Change the count to zero yourself", "Report the discrepancy and tell the PM the job may be short a switch", "Grab a similar model"),
        correct: ["b"],
        explanation: "Report discrepancies; don't invent counts or substitute models without approval.",
      },
      {
        kind: "scenario",
        scenario: "The project is wrapping up. Everything is installed except one in-ceiling speaker — the bracket didn't fit.",
        prompt: "How do you record it?",
        options: opts("Mark everything installed since the project is done", "Mark the installed items, leave the speaker not installed, and add a punch item with the reason"),
        correct: ["b"],
        explanation: "Don't mark all equipment installed because the project finished. Record real exceptions.",
      },
      {
        kind: "scenario",
        scenario: "A box of keypads shows as reserved for your project in Inventory.",
        prompt: "Is it staged?",
        options: opts("Yes — reserved means staged", "No — reservation isn't physical staging"),
        correct: ["b"],
        explanation: "Reservation is not staging.",
      },
    ],
  },
  {
    key: "scenarios-field",
    kind: "scenario",
    topic: "The ProTech way",
    title: "Scenarios: on site with the client",
    summary: "Scope requests, photos, time, and AI answers.",
    whyItMatters: "These are the moments where good judgment protects the client and the company.",
    estimatedMinutes: 10,
    passMark: 80,
    blocks: [callout("training", "All projects and people in these scenarios are fictional.")],
    questions: [
      {
        kind: "scenario",
        scenario: "The client at Training Residence asks you to add one more speaker on the patio. \"You've got the wire — can you just do it today?\"",
        prompt: "Best response?",
        options: opts("Install it — it's small", "Quote a price", "Note what/where/why, take a photo if appropriate, and route it to the PM without promising price or timing"),
        correct: ["c"],
        explanation: "Document and route scope changes. Don't promise pricing or authorize work.",
        critical: true,
      },
      {
        kind: "scenario",
        scenario: "You uploaded six rack photos to the wrong client’s project in Photos.",
        prompt: "What do you do?",
        options: opts("Leave them — photos are photos", "Tell your manager, and move/remove them per their direction so they're in the matching project"),
        correct: ["b"],
        explanation: "Wrong-project photos can expose one client's home to another record. Fix it and report it.",
      },
      {
        kind: "scenario",
        scenario: "You and a teammate were on site from 8:00 to 4:00. Your teammate suggests logging the crew's 16 hours on your entry.",
        prompt: "What do you record?",
        options: opts("16 hours", "Your own actual time — 8 hours", "4 hours each"),
        correct: ["b"],
        explanation: "Crew elapsed time isn't individual time. Each person records their own.",
      },
      {
        kind: "scenario",
        scenario: "Your Slack invitation link says it expired and you can't get in before tomorrow's start.",
        prompt: "What's the right move?",
        options: opts("Use a teammate's login for now", "Tap Need a hand? → App access and tell your manager the invite expired"),
        correct: ["b"],
        explanation: "Never share logins. Report access blockers so your manager can resend.",
        critical: true,
      },
      {
        kind: "scenario",
        scenario: "The Team Bot says the living room TV should be a 75-inch on a tilting mount. The approved scope says 65-inch on a fixed mount.",
        prompt: "What do you follow?",
        options: opts("The bot — it's newer information", "The approved scope, and ask the PM about the conflict"),
        correct: ["b"],
        explanation: "The approved scope controls. AI answers are suggestions and can be wrong.",
      },
      {
        kind: "scenario",
        scenario: "The client mentions their gate code so you can get in tomorrow. You want to remember it.",
        prompt: "Where should you store it?",
        options: opts("In your daily summary", "In a help request", "Nowhere in ProTech OS or photos — follow your manager's access instructions"),
        correct: ["c"],
        explanation: "Never store customer codes in ProTech OS, summaries, or photos.",
        critical: true,
      },
    ],
  },
];

// ---------------------------------------------------------------- simulation (Phase C, 10 steps)
const SIMULATION: SeedContent = {
  key: "sim-normal-workday",
  kind: "simulation",
  topic: "Field day",
  inLibrary: false,
  title: "Run a normal workday (training simulation)",
  summary: "Walk through a full day on a fictional project, from schedule to handoff.",
  whyItMatters: "Practicing the whole day end-to-end makes the real first day feel familiar.",
  estimatedMinutes: 20,
  passMark: 80,
  blocks: [
    callout(
      "training",
      "**TRAINING DATA — fictional project.** \"Training Residence\" isn't a real client. Nothing in this simulation is sent to real apps, customers, projects, inventory, time, or payroll.",
    ),
  ],
  steps: [
    {
      id: "s1",
      title: "1. Review today's schedule and scope",
      md: "Your calendar shows Training Residence today. The scope covers a living-room TV mount, two in-ceiling kitchen speakers, and a network access point in the hallway.",
      trainingData: { Project: "Training Residence (TRAINING DATA)", Address: "123 Example Lane, Sampletown", Phase: "Phase 2 — Trim-out", Arrival: "8:00 AM" },
      question: { prompt: "Before leaving, what do you confirm?", options: opts("Just the address", "The correct project and phase, and today's scope", "Nothing — the lead will tell you") },
      answerKey: { correctOptionIds: ["b"], explanation: "Confirm the correct project and phase and read the scope before work." },
    },
    {
      id: "s2",
      title: "2. Read the checklist and identify a blocker",
      md: "Today's checklist: (1) mount 65\" TV on fixed mount, (2) install kitchen speakers K1 and K2, (3) install hallway AP. A note says: \"Hallway AP: Cat6 not yet pulled — electrician blocking access.\"",
      trainingData: { "Checklist items": "3", "Note on item 3": "Cat6 not pulled; access blocked" },
      question: { prompt: "Which item is blocked?", options: opts("The TV mount", "The kitchen speakers", "The hallway access point") },
      answerKey: { correctOptionIds: ["c"], explanation: "The AP is blocked because the cable isn't pulled. Flag it; don't improvise a cable run." },
    },
    {
      id: "s3",
      title: "3. Confirm gear and where it actually is",
      md: "Projects shows: TV mount — Locker. Speakers K1/K2 — Staples. AP — Inventory.",
      trainingData: { "TV mount": "Locker", "Speakers K1/K2": "Staples", "Access point": "Inventory" },
      question: { prompt: "Which items can you load directly from the locker?", options: opts("Everything", "Only the TV mount — the speakers are still at Staples", "Nothing") },
      answerKey: { correctOptionIds: ["b"], explanation: "Staples isn't the locker. Someone has to pick the speakers up first." },
    },
    {
      id: "s4",
      title: "4. Record loadout after physical verification",
      md: "You pick up the speakers and load the mount. You open the speaker box and find only one speaker inside.",
      question: { prompt: "What do you record as loaded?", options: opts("Mount and both speakers", "Mount and one speaker, with a note about the missing speaker", "Nothing until tomorrow") },
      answerKey: { correctOptionIds: ["b"], explanation: "Record only what you physically verified and report the shortage." },
    },
    {
      id: "s5",
      title: "5. Practice an arrival/ETA message",
      md: "Traffic will make you about 15 minutes late. Write the ETA message you'd send through the approved channel. (Practice only — nothing is sent.)",
      freeText: { label: "Your ETA message", minLength: 30 },
    },
    {
      id: "s6",
      title: "6. Enter your time and a work summary",
      md: "You were on site 8:15 AM to 3:45 PM with a teammate. In this training simulation, write your individual time and a short work summary.",
      freeText: { label: "Your time entry and summary", minLength: 40 },
      question: { prompt: "How many hours do you record for yourself?", options: opts("15 (both of you)", "7.5 (your own time)", "Whatever the teammate records") },
      answerKey: { correctOptionIds: ["b"], explanation: "Each person records their own actual time." },
    },
    {
      id: "s7",
      title: "7. Capture photos for the right project",
      md: "You photographed the TV mount and the kitchen speaker. Photos lists \"Training Residence\" and \"Sample Office Suite\" (both TRAINING DATA).",
      question: { prompt: "Where do these photos go?", options: opts("Sample Office Suite", "Training Residence", "Your camera roll only") },
      answerKey: { correctOptionIds: ["b"], explanation: "Open the matching project in Photos." },
    },
    {
      id: "s8",
      title: "8. Record completed work and punch items",
      md: "TV mounted. One kitchen speaker installed; the second is missing from the box. AP not started (cable not pulled).",
      freeText: { label: "Completed work and punch items", minLength: 40 },
    },
    {
      id: "s9",
      title: "9. Handle an extra-scope request",
      md: "The client asks: \"While you're here, could you add a speaker in the powder room?\"",
      question: { prompt: "What do you do?", options: opts("Add it — you have wire", "Note the request (what/where/why) and route it to the PM without promising price", "Tell them it's impossible") },
      answerKey: { correctOptionIds: ["b"], explanation: "Document and route. Don't promise pricing or expand scope." },
    },
    {
      id: "s10",
      title: "10. Clean up, count tools, and hand off",
      md: "Clean the work area, count your tools, and write the daily handoff for the next visit.",
      freeText: { label: "Your daily handoff", minLength: 60 },
    },
  ],
};

// ---------------------------------------------------------------- guide check
const GUIDE: SeedContent = {
  key: "technician-guide-check",
  kind: "guide",
  topic: "Technical foundations",
  inLibrary: false,
  title: "ProTech Academy: read the core modules and check",
  summary: "Read ProTech Academy modules 00 (Safe Work), 02 (Networking) and 11 (Troubleshooting), then answer five questions.",
  whyItMatters: "ProTech Academy, written for ProTech technicians, is the primary technical resource for your work. These three modules cover the rules that keep people, homes and client systems safe.",
  estimatedMinutes: 45,
  passMark: 80,
  sources: [{ label: "ProTech Academy: modules 00, 02 (VLANs and change control), 11 (troubleshooting method)" }],
  blocks: [
    text(`
Open each module below. The guide opens in a new tab; come back here when you're done.

Opening the guide doesn't mark this step complete. When you've read the three modules, tick the confirmation and answer the questions.
`),
    guideLink("safe"),
    guideLink("net"),
    guideLink("ts"),
  ],
  questions: [
    {
      kind: "scenario",
      scenario: "You cut a ceiling opening for a speaker and find an open junction box with visible line-voltage conductors.",
      prompt: "What do you do?",
      options: opts("Move the wires aside carefully and keep going", "Stop work, don't touch it, and escalate with a clear message", "Test it with a non-contact tester and continue if it reads dead"),
      correct: ["b"],
      explanation: "Module 00: treat any wire as energized until a qualified person has proven otherwise. A non-contact tester is for hazard awareness only. It doesn't authorize work on circuits.",
      critical: true,
    },
    {
      kind: "mcq",
      prompt: "Before cutting or drilling into a wall or ceiling, you…",
      options: opts("Check both sides of the surface and the cavity for electrical, plumbing, gas and HVAC", "Only check where the stud finder beeps", "Drill a small pilot hole to see what's there"),
      correct: ["a"],
      explanation: "Module 00: inspect for concealed utilities on both sides and in the cavity before you cut or drill.",
      critical: true,
    },
    {
      kind: "mcq",
      prompt: "A client's cameras need a VLAN change on their live UniFi network. What has to happen first?",
      options: opts("Nothing if it's quick", "An approved, written change plan, a controller backup saved to the project location, and an agreed downtime window"),
      correct: ["b"],
      explanation: "Module 02: no changes on a live network without an approved plan and a backup. Save the backup where ProTech keeps it (never a personal device), write the change and rollback, and test every affected device class afterward.",
      critical: true,
    },
    {
      kind: "mcq",
      prompt: "A zone has no audio. Which approach follows the guide's troubleshooting method?",
      options: opts("Replace the amplifier first", "Confirm the symptom, check the simple things, half-split the signal path, change one thing at a time and record each result", "Factory-reset the processor"),
      correct: ["b"],
      explanation: "Module 11: a repeatable method from symptom to verified fix. Resets or firmware updates need approval.",
    },
    {
      kind: "mcq",
      prompt: "On a service call you find a speaker connector that a previous visit held in place with tape. What does the guide say?",
      options: opts("It works, so leave it", "Treat it as temporary: document the condition and arrange the approved repair"),
      correct: ["b"],
      explanation: "Module 11: don't treat an improvised fix as permanent. Document it and arrange the approved repair or RMA.",
    },
  ],
};

// ---------------------------------------------------------------- practicals
const PRACTICALS: SeedContent[] = [
  {
    key: "practical-scope-location",
    kind: "practical",
    topic: "First install",
    inLibrary: false,
    title: "Observed: locate scope and the correct project",
    summary: "Your mentor watches you find the right project, phase, scope, and checklist.",
    whyItMatters: "Working from the wrong project is the root of many field mistakes.",
    estimatedMinutes: 20,
    blocks: [text("With your mentor, open the day's real project and walk through scope and checklist out loud.")],
    rubric: [
      { id: "r1", text: "Opens the correct project and phase", critical: true },
      { id: "r2", text: "Reads scope and today's checklist before work", critical: true },
      { id: "r3", text: "Identifies at least one blocker or open question" },
      { id: "r4", text: "Knows who to contact for scope changes" },
    ],
  },
  {
    key: "practical-documentation",
    kind: "practical",
    topic: "First install",
    inLibrary: false,
    title: "Observed: documentation and equipment-status judgment",
    summary: "Your mentor reviews your photos, documents, and equipment status updates.",
    whyItMatters: "Accurate records keep the office and the client informed.",
    estimatedMinutes: 30,
    blocks: [text("Document a real work area and update equipment fields you're authorized to change, with your mentor observing.")],
    rubric: [
      { id: "r1", text: "Job photos uploaded to the matching project in Photos", critical: true },
      { id: "r2", text: "No codes, credentials, or private items photographed", critical: true },
      { id: "r3", text: "Equipment status reflects physical location only" },
      { id: "r4", text: "Staged/Installed fields used correctly" },
      { id: "r5", text: "Documents filed in the Projects document area" },
    ],
  },
  {
    key: "practical-daily-report",
    kind: "practical",
    topic: "First install",
    inLibrary: false,
    title: "Observed: daily report and a scope-change request",
    summary: "Submit a clear daily report and handle an example scope change.",
    whyItMatters: "Your handoff is what the next person and the PM rely on.",
    estimatedMinutes: 20,
    blocks: [text("Write your daily report for a real day (or a mentor-supplied example) and show how you'd route a scope-change request.")],
    rubric: [
      { id: "r1", text: "Report covers done / left / blocked / next" },
      { id: "r2", text: "Scope change documented (what, where, why, quantity) and routed to PM", critical: true },
      { id: "r3", text: "No price or approval promised to the client", critical: true },
      { id: "r4", text: "Time recorded as individual actual time" },
    ],
  },
  {
    key: "practical-safety-check",
    kind: "practical",
    topic: "Safety",
    inLibrary: false,
    title: "Supervisor check: ladders, drilling, and mounting",
    summary: "A hands-on supervisor check of physical safety practices. Not a certification.",
    whyItMatters: "Physical safety must be shown in person, not just answered in a quiz.",
    estimatedMinutes: 30,
    blocks: [
      SAFETY_STOP,
      callout("info", "This is an internal supervisor check, **not** a certification. It doesn't replace any training the owner requires."),
    ],
    rubric: [
      { id: "r1", text: "Inspects and sets up the ladder correctly", critical: true },
      { id: "r2", text: "Checks what's behind the surface before drilling", critical: true },
      { id: "r3", text: "Uses a second person for large displays", critical: true },
      { id: "r4", text: "Protects floors and finishes" },
      { id: "r5", text: "Knows when to stop and escalate" },
    ],
  },
  {
    key: "practical-ride-along",
    kind: "practical",
    topic: "First install",
    inLibrary: false,
    title: "First-week ride-along reflection",
    summary: "Shadow your mentor for a day, then discuss what you saw.",
    whyItMatters: "Seeing the whole day modeled by an experienced tech is the fastest way to learn.",
    estimatedMinutes: 15,
    blocks: [text("After a ride-along day, submit a short reflection: what went well, what surprised you, and one question.")],
    rubric: [
      { id: "r1", text: "Followed site conduct expectations" },
      { id: "r2", text: "Asked questions at appropriate times" },
      { id: "r3", text: "Reflection identifies at least one learning point" },
    ],
  },
];

export const APPS: SeedApp[] = ALL_APPS.filter((a) => !MODULE_APPS.has(a.key));

export const CONTENT: SeedContent[] = [...PHASE_A, ...PHASE_B, ...OPS, ...TECH, ...QUIZZES, ...SCENARIOS, SIMULATION, GUIDE, ...PRACTICALS];

// ---------------------------------------------------------------- templates
const appItem = (appKey: string, title: string, due = -3, required = true): SeedItem => ({
  key: `app-${appKey}`,
  phase: "A",
  kind: "app_access",
  title,
  appKey,
  dueOffsetDays: due,
  required,
  estimatedMinutes: 10,
});
const ackItem = (documentKey: string, title: string, phase: "A" | "B" = "A", due = 0): SeedItem => ({
  key: `ack-${documentKey}`,
  phase,
  kind: "acknowledgment",
  title: `Acknowledge: ${title}`,
  documentKey,
  dueOffsetDays: due,
  estimatedMinutes: 10,
});
const lessonItem = (contentKey: string, phase: SeedItem["phase"], title: string, opts: Partial<SeedItem> = {}): SeedItem => ({
  key: contentKey,
  phase,
  kind: "lesson",
  title,
  contentKey,
  estimatedMinutes: 5,
  ...opts,
});

const PHASE_A_ITEMS: SeedItem[] = [
  lessonItem("welcome-protech", "A", "Welcome to ProTech", { dueOffsetDays: -5 }),
  lessonItem("meet-the-team", "A", "Meet the team", { dueOffsetDays: -5 }),
  lessonItem("first-day-prep", "A", "Get ready for your first day", { dueOffsetDays: -2 }),
  lessonItem("asking-for-help", "A", "How to ask for help", { dueOffsetDays: -2 }),
];

const CORE_APPS: SeedItem[] = [
  appItem("google-workspace", "Set up company email and calendar", -5),
  { ...appItem("slack", "Join Slack and approved channels", -3), prerequisiteKeys: ["app-google-workspace"] },
  { ...appItem("protech-projects", "Get access to Projects in ProTech OS", -3), prerequisiteKeys: ["app-google-workspace"] },
  { ...appItem("protech-time-track", "Get access to Time Clock in ProTech OS", -1), prerequisiteKeys: ["app-google-workspace"] },
  { ...appItem("protech-inventory", "Get access to Inventory in ProTech OS", 3), prerequisiteKeys: ["app-google-workspace"] },
  { ...appItem("companycam", "Check Photos access", 3), prerequisiteKeys: ["app-google-workspace"] },
  { ...appItem("team-bot", "Get the Team Bot entry point", 7), prerequisiteKeys: ["app-slack"] },
];

const EMPLOYEE_ACKS: SeedItem[] = [
  ackItem("handbook", "Team handbook", "A", 0),
  ackItem("confidentiality-privacy", "Confidentiality and customer privacy", "A", 0),
  ackItem("acceptable-tech-use", "Acceptable technology use", "A", 0),
  ackItem("vehicle-tool-care", "Vehicle and tool care", "B", 3),
  ackItem("safety-policy", "Field safety policy", "B", 1),
];

const HR_PAPERWORK: SeedItem = {
  key: "hr-paperwork",
  phase: "A",
  kind: "external_doc",
  title: "Set up payroll in QuickBooks Workforce",
  description: "Your manager adds you to QuickBooks Online Payroll, and Intuit emails you a QuickBooks Workforce invite. Enter your address, W-4 and direct-deposit details there. They never go in ProTech OS. Mark this done when you've finished; your manager confirms it in QuickBooks.",
  dueOffsetDays: -1,
  estimatedMinutes: 30,
};

const PHASE_B_ITEMS: SeedItem[] = [
  lessonItem("professional-conduct", "B", "Working in occupied homes and businesses", { dueOffsetDays: 1 }),
  lessonItem("communication-eta", "B", "Being on time and communicating ETAs", { dueOffsetDays: 1 }),
  lessonItem("protect-the-home", "B", "Protecting the home and cleaning up", { dueOffsetDays: 1 }),
  lessonItem("scope-and-checklist", "B", "Scope and today's checklist", { dueOffsetDays: 2 }),
  lessonItem("stop-and-escalate", "B", "When to stop and call the PM", { dueOffsetDays: 1 }),
  lessonItem("daily-summary-handoff", "B", "Daily summaries and handoffs", { dueOffsetDays: 3 }),
  lessonItem("van-tools-equipment", "B", "Van, tools, and equipment", { dueOffsetDays: 3 }),
  lessonItem("photo-documentation", "B", "Photo and video documentation", { dueOffsetDays: 3 }),
  {
    key: "quiz-protech-way",
    phase: "B",
    kind: "quiz",
    title: "Check: the ProTech way",
    contentKey: "quiz-protech-way",
    dueOffsetDays: 4,
    estimatedMinutes: 6,
    prerequisiteKeys: ["professional-conduct", "communication-eta", "scope-and-checklist", "stop-and-escalate", "daily-summary-handoff"],
  },
];

const PHASE_C_ITEMS: SeedItem[] = [
  lessonItem("equipment-status", "C", "Equipment status", { dueOffsetDays: 5 }),
  lessonItem("inventory-basics", "C", "Inventory: what's really on hand", { dueOffsetDays: 5 }),
  lessonItem("project-records", "C", "Project records and checklists", { dueOffsetDays: 5 }),
  lessonItem("documents-vs-photos", "C", "Documents vs. photos", { dueOffsetDays: 5 }),
  lessonItem("time-entry", "C", "Recording your time", { dueOffsetDays: 5 }),
  lessonItem("scope-changes", "C", "Handling scope-change requests", { dueOffsetDays: 6 }),
  lessonItem("schedule-pattern", "C", "How scheduling works", { dueOffsetDays: 6 }),
  lessonItem("ai-assistance", "C", "Using the Team Bot well", { dueOffsetDays: 7 }),
  {
    key: "quiz-operations",
    phase: "C",
    kind: "quiz",
    title: "Check: equipment, inventory, documents, and time",
    contentKey: "quiz-operations",
    dueOffsetDays: 7,
    estimatedMinutes: 8,
    prerequisiteKeys: ["equipment-status", "inventory-basics", "documents-vs-photos", "time-entry"],
  },
  {
    key: "quiz-documentation-ai",
    phase: "C",
    kind: "quiz",
    title: "Check: photos, privacy, and the Team Bot",
    contentKey: "quiz-documentation-ai",
    dueOffsetDays: 7,
    estimatedMinutes: 5,
    prerequisiteKeys: ["photo-documentation", "ai-assistance"],
  },
  {
    key: "scenarios-equipment",
    phase: "C",
    kind: "scenario",
    title: "Scenarios: equipment and stock",
    contentKey: "scenarios-equipment",
    dueOffsetDays: 8,
    estimatedMinutes: 8,
    prerequisiteKeys: ["equipment-status", "inventory-basics"],
  },
  {
    key: "scenarios-field",
    phase: "C",
    kind: "scenario",
    title: "Scenarios: on site with the client",
    contentKey: "scenarios-field",
    dueOffsetDays: 8,
    estimatedMinutes: 10,
    prerequisiteKeys: ["scope-changes", "time-entry"],
  },
  {
    key: "sim-normal-workday",
    phase: "C",
    kind: "simulation",
    title: "Run a normal workday (training simulation)",
    contentKey: "sim-normal-workday",
    dueOffsetDays: 10,
    estimatedMinutes: 20,
    prerequisiteKeys: ["scope-and-checklist", "daily-summary-handoff", "equipment-status", "time-entry", "scope-changes"],
  },
];

const techItems = (requiredSet: Set<string> | "all"): SeedItem[] => [
  ...TECH_TOPICS.map(([key, title]) =>
    lessonItem(key, "D", title, { dueOffsetDays: 14, required: requiredSet === "all" || requiredSet.has(key) }),
  ),
  {
    key: "technician-guide",
    phase: "D",
    kind: "guide",
    title: "Read the technician training guide",
    contentKey: "technician-guide-check",
    dueOffsetDays: 14,
    estimatedMinutes: 30,
  },
  {
    key: "quiz-tech-safety",
    phase: "D",
    kind: "quiz",
    title: "Check: technical foundations and safety",
    contentKey: "quiz-tech-safety",
    dueOffsetDays: 15,
    estimatedMinutes: 6,
    prerequisiteKeys: ["stop-and-escalate"],
  },
];

const PHASE_E_ITEMS: SeedItem[] = [
  { key: "practical-ride-along", phase: "E", kind: "practical", title: "First-week ride-along reflection", contentKey: "practical-ride-along", actor: "trainee", dueOffsetDays: 5, estimatedMinutes: 15, helperLabel: "Your mentor" },
  { key: "practical-scope-location", phase: "E", kind: "practical", title: "Observed: locate scope and the correct project", contentKey: "practical-scope-location", actor: "mentor", dueOffsetDays: 14, prerequisiteKeys: ["scope-and-checklist"], helperLabel: "Your mentor" },
  { key: "practical-documentation", phase: "E", kind: "practical", title: "Observed: documentation and equipment status", contentKey: "practical-documentation", actor: "mentor", dueOffsetDays: 21, prerequisiteKeys: ["quiz-operations"], helperLabel: "Your mentor" },
  { key: "practical-daily-report", phase: "E", kind: "practical", title: "Observed: daily report and scope change", contentKey: "practical-daily-report", actor: "mentor", dueOffsetDays: 21, prerequisiteKeys: ["sim-normal-workday"], helperLabel: "Your mentor" },
  { key: "practical-safety-check", phase: "E", kind: "practical", title: "Supervisor check: ladders, drilling, mounting", contentKey: "practical-safety-check", actor: "mentor", dueOffsetDays: 14, prerequisiteKeys: ["quiz-tech-safety"], helperLabel: "Your supervisor" },
];

const CHECKINS: SeedItem[] = [7, 30, 60, 90].map((d) => ({
  key: `checkin-${d}`,
  phase: "F" as const,
  kind: "checkin" as const,
  title: `${d}-day check-in`,
  description: "Proposed milestone — your manager can change or remove it.",
  actor: "manager" as const,
  dueOffsetDays: d,
  estimatedMinutes: 20,
  required: d <= 30,
}));

const ALL_TECH = new Set(TECH_TOPICS.map(([k]) => k));
const EXPERIENCED_REQUIRED = new Set(["tech-tv-mounting", "tech-cameras-security", "tech-commissioning"]);

const ALL_TEMPLATES: SeedTemplate[] = [
  {
    key: "junior-technician",
    name: "Junior Technician",
    description: "Full new-hire path: connect, learn the ProTech way, practice a field day, technical foundations, and observed first-install readiness.",
    kind: "onboarding",
    items: [...PHASE_A_ITEMS, ...CORE_APPS, ...EMPLOYEE_ACKS, HR_PAPERWORK, ...PHASE_B_ITEMS, ...PHASE_C_ITEMS, ...techItems(ALL_TECH), ...PHASE_E_ITEMS, ...CHECKINS],
  },
  {
    key: "experienced-technician",
    name: "Experienced Technician",
    description: "For techs with prior integration experience: same ProTech-specific process training, with most technical foundations optional.",
    kind: "onboarding",
    items: [...PHASE_A_ITEMS, ...CORE_APPS, ...EMPLOYEE_ACKS, HR_PAPERWORK, ...PHASE_B_ITEMS, ...PHASE_C_ITEMS, ...techItems(EXPERIENCED_REQUIRED), ...PHASE_E_ITEMS.filter((i) => i.key !== "practical-ride-along"), ...CHECKINS],
  },
  {
    key: "lead-technician",
    name: "Lead Technician",
    description: "Experienced path plus role-specific remote-management access and lead responsibilities.",
    kind: "onboarding",
    items: [
      ...PHASE_A_ITEMS,
      ...CORE_APPS,
      { ...appItem("ovrc", "Get assigned-client OvrC access", 14), prerequisiteKeys: ["app-google-workspace"] },
      { ...appItem("unifi", "Get assigned-site UniFi access", 14), prerequisiteKeys: ["app-google-workspace"] },
      { ...appItem("protrack", "Get Package Track access (as assigned)", 14, false), prerequisiteKeys: ["app-google-workspace"] },
      ...EMPLOYEE_ACKS,
      HR_PAPERWORK,
      ...PHASE_B_ITEMS,
      ...PHASE_C_ITEMS,
      ...techItems(EXPERIENCED_REQUIRED),
      ...PHASE_E_ITEMS.filter((i) => i.key !== "practical-ride-along"),
      ...CHECKINS,
    ],
  },
  {
    key: "contractor",
    name: "Contractor",
    description: "Restricted path for contractors: site conduct, scope, documentation, and safety. No employee paperwork or broad internal access.",
    kind: "onboarding",
    items: [
      lessonItem("welcome-protech", "A", "Welcome to ProTech", { dueOffsetDays: -3 }),
      lessonItem("meet-the-team", "A", "Meet the team", { dueOffsetDays: -3 }),
      lessonItem("asking-for-help", "A", "How to ask for help", { dueOffsetDays: -1 }),
      appItem("slack", "Join Slack (project channels only)", -2),
      appItem("protech-projects", "Get access to Projects in ProTech OS", -2),
      appItem("companycam", "Check Photos access", 1),
      ackItem("confidentiality-privacy", "Confidentiality and customer privacy", "A", 0),
      ackItem("safety-policy", "Field safety policy", "A", 0),
      ackItem("contractor-site-rules", "Contractor site rules", "A", 0),
      lessonItem("professional-conduct", "B", "Working in occupied homes and businesses", { dueOffsetDays: 0 }),
      lessonItem("protect-the-home", "B", "Protecting the home and cleaning up", { dueOffsetDays: 0 }),
      lessonItem("scope-and-checklist", "B", "Scope and today's checklist", { dueOffsetDays: 0 }),
      lessonItem("stop-and-escalate", "B", "When to stop and call the PM", { dueOffsetDays: 0 }),
      lessonItem("photo-documentation", "B", "Photo and video documentation", { dueOffsetDays: 1 }),
      lessonItem("scope-changes", "B", "Handling scope-change requests", { dueOffsetDays: 1 }),
      lessonItem("equipment-status", "B", "Equipment status", { dueOffsetDays: 2, required: false }),
      {
        key: "scenarios-field",
        phase: "C",
        kind: "scenario",
        title: "Scenarios: on site with the client",
        contentKey: "scenarios-field",
        dueOffsetDays: 3,
        prerequisiteKeys: ["scope-changes"],
      },
      { key: "practical-safety-check", phase: "E", kind: "practical", title: "Supervisor check: ladders, drilling, mounting", contentKey: "practical-safety-check", actor: "mentor", dueOffsetDays: 7, prerequisiteKeys: ["stop-and-escalate"], helperLabel: "Your supervisor" },
    ],
  },
  {
    key: "annual-refresher",
    name: "Annual refresher",
    description: "A short refresher on the operational distinctions and site conduct. Assign without restarting the new-hire path.",
    kind: "refresher",
    items: [
      lessonItem("equipment-status", "F", "Refresher: equipment status"),
      lessonItem("scope-changes", "F", "Refresher: scope-change requests"),
      lessonItem("stop-and-escalate", "F", "Refresher: when to stop and call the PM"),
      { key: "scenarios-field", phase: "F", kind: "scenario", title: "Refresher scenarios: on site", contentKey: "scenarios-field" },
      { key: "scenarios-equipment", phase: "F", kind: "scenario", title: "Refresher scenarios: equipment", contentKey: "scenarios-equipment" },
    ],
  },
];

export const TEMPLATES: SeedTemplate[] = ALL_TEMPLATES.map((t) => ({ ...t, items: t.items.filter((i) => !i.appKey || !MODULE_APPS.has(i.appKey)) }));

// ---------------------------------------------------------------- self-check
export function validateCurriculum(): string[] {
  const problems: string[] = [];
  const dup = <T,>(arr: T[], key: (t: T) => string, label: string) => {
    const seen = new Set<string>();
    for (const x of arr) {
      const k = key(x);
      if (seen.has(k)) problems.push(`Duplicate ${label}: ${k}`);
      seen.add(k);
    }
  };
  dup(CONTENT, (c) => c.key, "content key");
  dup(APPS, (a) => a.key, "app key");
  dup(DOCUMENTS, (d) => d.key, "document key");
  dup(TEMPLATES, (t) => t.key, "template key");

  const contentKeys = new Set(CONTENT.map((c) => c.key));
  const appKeys = new Set(APPS.map((a) => a.key));
  const docKeys = new Set(DOCUMENTS.map((d) => d.key));
  const contentKind = new Map(CONTENT.map((c) => [c.key, c.kind]));

  for (const a of APPS) for (const d of a.dependsOnAppKeys) if (!appKeys.has(d)) problems.push(`App ${a.key} depends on unknown ${d}`);

  for (const c of CONTENT) {
    for (const b of c.blocks) {
      if (b.type === "checklist") dup(b.items, (i) => i.id, `checklist id in ${c.key}`);
    }
    for (const q of c.questions ?? []) {
      const ids = new Set(q.options.map((o) => o.id));
      if (!q.correct.length || q.correct.some((x) => !ids.has(x))) problems.push(`Question in ${c.key} has invalid correct ids: ${q.prompt}`);
      if (q.kind === "scenario" && !q.scenario) problems.push(`Scenario question in ${c.key} missing scenario text`);
    }
    if (["quiz", "scenario", "guide"].includes(c.kind) && !(c.questions ?? []).length) problems.push(`${c.key} needs questions`);
    if (c.kind === "practical" && !(c.rubric ?? []).length) problems.push(`${c.key} needs a rubric`);
    for (const s of c.steps ?? []) {
      if (s.answerKey) {
        if (!s.question) problems.push(`Step ${s.id} in ${c.key} has answerKey without question`);
        const ids = new Set((s.question?.options ?? []).map((o) => o.id));
        if (s.answerKey.correctOptionIds.some((x) => !ids.has(x))) problems.push(`Step ${s.id} in ${c.key} answerKey not in options`);
      }
    }
  }

  const kindMatches: Record<string, string[]> = {
    lesson: ["lesson"],
    quiz: ["quiz"],
    scenario: ["scenario"],
    simulation: ["simulation"],
    practical: ["practical"],
    guide: ["guide"],
  };
  for (const t of TEMPLATES) {
    dup(t.items, (i) => i.key, `item key in ${t.key}`);
    const keys = new Set(t.items.map((i) => i.key));
    for (const i of t.items) {
      if (!/^[a-z0-9][a-z0-9-]{1,60}$/.test(i.key)) problems.push(`Bad item key ${i.key} in ${t.key}`);
      if (i.contentKey) {
        if (!contentKeys.has(i.contentKey)) problems.push(`${t.key}/${i.key}: unknown content ${i.contentKey}`);
        else if (kindMatches[i.kind] && !kindMatches[i.kind].includes(contentKind.get(i.contentKey)!)) problems.push(`${t.key}/${i.key}: kind ${i.kind} vs content ${contentKind.get(i.contentKey)}`);
      } else if (kindMatches[i.kind]) problems.push(`${t.key}/${i.key}: ${i.kind} needs contentKey`);
      if (i.kind === "app_access" && (!i.appKey || !appKeys.has(i.appKey))) problems.push(`${t.key}/${i.key}: bad appKey`);
      if (i.kind === "acknowledgment" && (!i.documentKey || !docKeys.has(i.documentKey))) problems.push(`${t.key}/${i.key}: bad documentKey`);
      for (const p of i.prerequisiteKeys ?? []) if (!keys.has(p)) problems.push(`${t.key}/${i.key}: unknown prerequisite ${p}`);
    }
    if (t.key === "contractor") {
      for (const i of t.items) {
        if (i.kind === "external_doc") problems.push("Contractor template must not include employee paperwork");
        if (i.documentKey && DOCUMENTS.find((d) => d.key === i.documentKey)?.appliesTo === "employee") problems.push(`Contractor template has employee doc ${i.documentKey}`);
      }
    }
    // cycle detection
    const graph = new Map(t.items.map((i) => [i.key, i.prerequisiteKeys ?? []]));
    const state = new Map<string, number>();
    const visit = (k: string): boolean => {
      if (state.get(k) === 2) return false;
      if (state.get(k) === 1) return true;
      state.set(k, 1);
      for (const p of graph.get(k) ?? []) if (visit(p)) return true;
      state.set(k, 2);
      return false;
    };
    for (const k of graph.keys()) if (visit(k)) {
      problems.push(`Cycle in ${t.key} at ${k}`);
      break;
    }
  }
  return problems;
}
