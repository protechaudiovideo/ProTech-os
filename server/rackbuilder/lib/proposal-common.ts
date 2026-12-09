import { z } from "zod";
import type { Request } from "express";
import type { AuthedRequest } from "./auth";

export class InputError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}
export const actor = (req: Request) => (req as AuthedRequest).localUser;
export const id = (raw: unknown) => {
  const result = z.string().guid().safeParse(raw);
  if (!result.success) throw new InputError("Invalid resource ID");
  return result.data;
};
export function parse<T extends z.ZodTypeAny>(schema: T, raw: unknown): z.infer<T> {
  const result = schema.safeParse(raw);
  if (!result.success) throw new InputError(result.error.issues.map(i => `${i.path.join(".")}: ${i.message}`).join("; "));
  return result.data;
}