import { z } from "zod";

/**
 * A project's CompanyCam photo page. Only https links on companycam.com
 * (or its subdomains, e.g. app.companycam.com) are accepted, so the project
 * page button can never point somewhere unexpected. Empty clears the link.
 */
export function isCompanyCamUrl(value: string): boolean {
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    return url.protocol === "https:" && (host === "companycam.com" || host.endsWith(".companycam.com"));
  } catch {
    return false;
  }
}

export const COMPANY_CAM_URL_MESSAGE =
  "CompanyCam link must be an https link on companycam.com, e.g. https://app.companycam.com/projects/12345";

/** Accepts a CompanyCam link, "" or null; trims and stores "" as null. */
export const companyCamUrlField = z
  .string()
  .trim()
  .max(2000)
  .refine(value => value === "" || isCompanyCamUrl(value), { message: COMPANY_CAM_URL_MESSAGE })
  .nullable()
  .optional()
  .transform(value => (value === "" ? null : value));
