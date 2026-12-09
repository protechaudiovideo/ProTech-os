import { format, formatDistanceToNow } from "date-fns";

export const basePath = import.meta.env.BASE_URL.replace(/\/$/, "");

export function errorMessage(err: unknown, fallback = "Something went wrong."): string {
  if (!err) return fallback;
  const e = err as { data?: unknown; message?: string };
  const d = e.data as { error?: unknown; message?: unknown } | string | null | undefined;
  if (typeof d === "string" && d.trim()) return d;
  if (d && typeof d === "object") {
    if (typeof d.error === "string") return d.error;
    if (typeof d.message === "string") return d.message;
  }
  return e.message || fallback;
}

export function errorStatus(err: unknown): number | undefined {
  return (err as { status?: number } | null)?.status;
}

export function uuid(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
  });
}

export function fmtDate(v?: string | null, pattern = "MMM d, yyyy"): string {
  if (!v) return "—";
  try { return format(new Date(v), pattern); } catch { return "—"; }
}

export function fmtAgo(v?: string | null): string {
  if (!v) return "—";
  try { return formatDistanceToNow(new Date(v), { addSuffix: true }); } catch { return "—"; }
}

export const RECIPIENT_COLORS = [
  { bg: "hsl(19 72% 50% / 0.14)", border: "hsl(19 72% 46%)", text: "hsl(19 70% 32%)" },
  { bg: "hsl(205 60% 45% / 0.14)", border: "hsl(205 60% 40%)", text: "hsl(205 60% 28%)" },
  { bg: "hsl(160 40% 36% / 0.14)", border: "hsl(160 40% 34%)", text: "hsl(160 45% 22%)" },
  { bg: "hsl(268 30% 48% / 0.14)", border: "hsl(268 30% 45%)", text: "hsl(268 30% 30%)" },
  { bg: "hsl(42 75% 48% / 0.16)", border: "hsl(40 70% 40%)", text: "hsl(36 70% 26%)" },
  { bg: "hsl(340 45% 48% / 0.14)", border: "hsl(340 45% 44%)", text: "hsl(340 45% 30%)" },
];
export const colorFor = (i: number) => RECIPIENT_COLORS[((i % RECIPIENT_COLORS.length) + RECIPIENT_COLORS.length) % RECIPIENT_COLORS.length];

export const FIELD_LABELS: Record<string, string> = {
  signature: "Signature",
  initials: "Initials",
  date: "Date",
  text: "Text",
  checkbox: "Checkbox",
  name: "Full name",
};

export const FIELD_SIZES: Record<string, { w: number; h: number }> = {
  signature: { w: 0.26, h: 0.055 },
  initials: { w: 0.1, h: 0.05 },
  date: { w: 0.16, h: 0.032 },
  text: { w: 0.24, h: 0.032 },
  checkbox: { w: 0.03, h: 0.022 },
  name: { w: 0.22, h: 0.032 },
};

export const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));
