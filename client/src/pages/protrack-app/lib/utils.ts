import { clsx, type ClassValue } from "clsx"
import { twMerge } from "tailwind-merge"

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

/** ProTech OS: package photos are private files served by ProTrack behind login (server/protrack/objects.ts). The
 *  stored path keeps the app's /objects/uploads/<id> form. */
export function photoSrc(path: string): string {
  if (path.startsWith("http") || path.startsWith("/api/") || path.startsWith("blob:") || path.startsWith("data:")) return path;
  if (path.startsWith("/objects/")) return `/api/protrack${path}`;
  return `/api/protrack/objects/${path}`;
}
