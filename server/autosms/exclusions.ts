// Calendar conferencing data can be the only sign of a virtual invite. Google also puts
// dial-in numbers in the description, which the appointment parser can mistake for a client.
interface Appointment {
  rawTitle: string;
  rawDescription?: string | null;
  rawLocation?: string | null;
  calendarId?: string | null;
  status?: string;
}

type Contact = { displayName?: string | null; email?: string | null };
export interface InviteDetails {
  organizer?: Contact | null;
  creator?: Contact | null;
  hangoutLink?: string | null;
  conferenceData?: {
    conferenceId?: string | null;
    conferenceSolution?: { name?: string | null } | null;
    entryPoints?: Array<{ entryPointType?: string | null; uri?: string | null }> | null;
  } | null;
}

const hba = /\b(?:h[.\s-]*b[.\s-]*a|home\s*builders[’']?\s+association)\b/i;
const meetingLink = /\b(?:meet\.google\.com|(?:[\w-]+\.)?zoom\.(?:us|com)|teams\.(?:microsoft|live)\.com|(?:[\w-]+\.)?webex\.com|meet\.goto\.com|(?:[\w-]+\.)?gotomeeting\.com|whereby\.com|join\.me|v\.ringcentral\.com)\/[^\s<]+/i;
const virtualMeeting = /\b(?:virtual|online|remote|video|zoom|teams|webex)[\s-]+(?:meeting|appointment|consult(?:ation)?|conference|call|session|demo|visit|interview)\b/i;
const inviteText = /\b(?:webinar|google\s+meet|(?:join|via|on)\s+(?:the\s+)?(?:zoom|teams|webex)|meeting\s+(?:link|id)\s*:)/i;
const formatLabel = /(?:^|[\n(—–:|-])\s*(?:virtual|online|zoom|webex|(?:microsoft\s+)?teams)\s*(?=$|[\n)—–:|-])/i;

export function excludedAppointment(event: Appointment, invite?: InviteDetails, calendarName?: string): boolean {
  // A skip is durable, including when a calendar-only signal is absent from the saved raw text.
  if (event.status === 'skipped' || event.status === 'opted_out') return true;
  const conference = invite?.conferenceData;
  if (invite?.hangoutLink?.trim() || conference?.conferenceId || conference?.conferenceSolution?.name ||
      conference?.entryPoints?.some(p => p.uri || p.entryPointType === 'video')) return true;

  const { rawTitle: title, rawDescription: description, rawLocation: location } = event;
  const text = [title, description, location].join('\n').replace(/&nbsp;|&#160;/gi, ' ');
  if ([text, event.calendarId, calendarName, invite?.organizer?.displayName, invite?.organizer?.email,
    invite?.creator?.displayName, invite?.creator?.email].some(value => value && hba.test(value))) return true;
  if (meetingLink.test(text)) return true;
  // Avoid joining the end of a title ("optical zoom") to the beginning of a description ("meeting").
  return [title, description, location].some(value => {
    if (!value) return false;
    const plain = value.replace(/<[^>]*>|&nbsp;|&#160;/gi, ' ');
    return virtualMeeting.test(plain) || inviteText.test(plain) || formatLabel.test(plain);
  }) || /^\s*(?:remote|video)\s*$/i.test(location ?? '');
}
