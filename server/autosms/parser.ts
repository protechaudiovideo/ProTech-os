// Auto SMS event parser and template renderer: protech-auto-sms `server/parser.ts`, unchanged except
//  - normalizePhone is exported, so opt-outs and replies are stored and looked up in the same +1XXXXXXXXXX form (A-SMS-05)
//  - {timezone} renders the short zone name (EST / EDT) instead of the IANA id (A-SMS-17)
export interface ParsedEvent {
  firstName: string | null;
  lastName: string | null;
  fullName: string | null;
  phone: string | null;
  phoneNormalized: string | null;
  eventType: "consultation" | "meeting" | "project" | "service_call" | "unknown";
  address: string | null;
  notes: string | null;
}

const PHONE_REGEX = /(?:\+?1?\s*)?(?:\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4})/g;

export function normalizePhone(raw: string): string | null {
  const digits = raw.replace(/\D/g, "");
  if (digits.length === 10) {
    return `+1${digits}`;
  }
  if (digits.length === 11 && digits.startsWith("1")) {
    return `+${digits}`;
  }
  if (digits.length > 10) {
    return `+${digits}`;
  }
  return null;
}

function extractPhone(text: string): { raw: string; normalized: string } | null {
  const matches = text.match(PHONE_REGEX);
  if (!matches || matches.length === 0) return null;
  const raw = matches[0].trim();
  const normalized = normalizePhone(raw);
  if (!normalized) return null;
  return { raw, normalized };
}

function detectEventType(title: string, description: string): "consultation" | "meeting" | "project" | "service_call" | "unknown" {
  if (/\bservice\s+call\b/i.test(description)) return "service_call";
  if (/\bproject\b/i.test(description)) return "project";
  if (/\bconsult(ation)?\b/i.test(description)) return "consultation";
  if (/\bmeeting\b/i.test(description)) return "meeting";

  return "unknown";
}

function looksLikePersonName(text: string): boolean {
  const cleaned = text.replace(/\(.*?\)/g, '').trim();
  const words = cleaned.split(/\s+/).filter(Boolean);
  if (words.length < 2 || words.length > 4) return false;
  const jobWords = /\b(service|call|install|installation|prewire|upgrade|setup|review|meeting|weekly|quarterly|inventory|management|audio|video|network|camera|security|termination|access|point|fire|stick|tv|udm|pro)\b/i;
  if (jobWords.test(cleaned)) return false;
  const allCapitalized = words.every(w => /^[A-Z][a-z]/.test(w));
  return allCapitalized;
}

function parseNameFromText(text: string): string {
  const separators = /\s*[-–—]\s*/;
  const parts = text.split(separators).map((s) => s.trim()).filter(Boolean);

  if (parts.length >= 2) {
    const lastPart = parts[parts.length - 1];
    if (looksLikePersonName(lastPart)) {
      return lastPart;
    }
    for (const part of parts) {
      if (looksLikePersonName(part)) {
        return part;
      }
    }
  }

  const cleaned = text.replace(/\(.*?\)/g, '').trim();
  if (looksLikePersonName(cleaned)) {
    return cleaned;
  }

  return "";
}

function parseName(title: string, description: string): { firstName: string | null; lastName: string | null; fullName: string | null } {
  const descLines = description.split(/\n/).map(l => l.replace(/<[^>]*>/g, '').trim()).filter(Boolean);
  let bestName = "";
  for (const line of descLines) {
    bestName = parseNameFromText(line);
    if (bestName) break;
  }

  if (!bestName) {
    bestName = parseNameFromText(title);
  }

  if (!bestName) return { firstName: null, lastName: null, fullName: null };

  if (bestName.includes(",")) {
    const [last, first] = bestName.split(",").map((s) => s.trim());
    return {
      firstName: first || null,
      lastName: last || null,
      fullName: first && last ? `${first} ${last}` : bestName,
    };
  }

  const nameWords = bestName.split(/\s+/).filter(Boolean);
  if (nameWords.length === 0) return { firstName: null, lastName: null, fullName: null };
  if (nameWords.length === 1) {
    return { firstName: nameWords[0], lastName: null, fullName: nameWords[0] };
  }

  return {
    firstName: nameWords[0],
    lastName: nameWords.slice(1).join(" "),
    fullName: bestName,
  };
}

function extractAddress(text: string): string | null {
  const addressPatterns = [
    /(?:address|location|at)\s*[:\-]?\s*(.+)/i,
    /\d+\s+[\w\s]+(?:street|st|avenue|ave|road|rd|drive|dr|lane|ln|boulevard|blvd|way|court|ct|circle|cir|pike|highway|hwy)\b[^,\n]*/i,
  ];

  for (const pattern of addressPatterns) {
    const match = text.match(pattern);
    if (match) return match[1]?.trim() || match[0].trim();
  }
  return null;
}

export function parseEvent(title: string, description: string = ""): ParsedEvent {
  const phoneResult = extractPhone(description) || extractPhone(title);
  const nameResult = parseName(title, description);
  const eventType = detectEventType(title, description);
  const address = extractAddress(description);

  let notes: string | null = null;
  const notesMatch = description.match(/(?:notes?|memo|details?)\s*[:\-]?\s*(.+)/i);
  if (notesMatch) notes = notesMatch[1].trim();

  return {
    ...nameResult,
    phone: phoneResult?.raw || null,
    phoneNormalized: phoneResult?.normalized || null,
    eventType,
    address,
    notes,
  };
}

export function renderTemplate(
  template: string,
  data: {
    firstName?: string;
    lastName?: string;
    fullName?: string;
    eventType?: string;
    eventStart?: Date;
    timezone?: string;
    companyName?: string;
    senderName?: string;
    location?: string;
    address?: string;
    notes?: string;
  }
): string {
  const eventDate = data.eventStart ? data.eventStart : new Date();
  const tz = data.timezone || "America/New_York";

  const formatDate = (d: Date) => {
    return d.toLocaleDateString("en-US", {
      timeZone: tz,
      weekday: "short",
      month: "short",
      day: "numeric",
    });
  };

  const formatTime = (d: Date) => {
    return d.toLocaleTimeString("en-US", {
      timeZone: tz,
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    });
  };

  const replacements: Record<string, string> = {
    "{first_name}": data.firstName || "there",
    "{last_name}": data.lastName || "",
    "{full_name}": data.fullName || data.firstName || "there",
    "{event_type}": data.eventType || "appointment",
    "{date}": formatDate(eventDate),
    "{time}": formatTime(eventDate),
    "{time_window}": `${formatTime(eventDate)} - ${formatTime(new Date(eventDate.getTime() + 30 * 60 * 1000))}`,
    "{datetime}": `${formatDate(eventDate)} at ${formatTime(eventDate)}`,
    "{timezone}": shortZoneName(eventDate, data.timezone),
    "{company_name}": data.companyName || "ProTech Audio & Video",
    "{sender_name}": data.senderName || "Ben",
    "{location}": data.location || "",
    "{address}": data.address || "",
    "{notes}": data.notes || "",
  };

  let result = template;
  for (const [tag, value] of Object.entries(replacements)) {
    result = result.replaceAll(tag, value);
  }
  return result;
}

/** "EST" / "EDT" for America/New_York; the IANA id if the platform has no short name. Default "EST" as before. */
export function shortZoneName(at: Date, timezone?: string): string {
  if (!timezone) return "EST";
  try {
    const part = new Intl.DateTimeFormat("en-US", { timeZone: timezone, timeZoneName: "short" }).formatToParts(at).find((p) => p.type === "timeZoneName");
    return part?.value || timezone;
  } catch {
    return timezone;
  }
}
