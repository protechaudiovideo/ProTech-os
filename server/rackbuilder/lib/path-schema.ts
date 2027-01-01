import { z } from 'zod';
import { pathMax } from '@shared/wiring-paths';

const label = z.string().trim().min(1).max(pathMax).regex(/^[^\p{Cc}\p{Zl}\p{Zp}]+$/u);

export const wiringPathSchema = z.object({
  deviceId: z.string().min(1).max(100),
  number: z.number().int().positive().max(128),
  path: z.object({
    patch: label.optional(),
    run: label.optional(),
    jack: label.optional(),
    adapter: label.optional(),
    injector: label.optional(),
    feed: label.nullable().optional(),
  }).strict().nullable(),
}).strict();
