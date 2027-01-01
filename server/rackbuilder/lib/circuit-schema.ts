import { z } from 'zod';
import { MAX_DROPS, type SignalCircuit } from '@shared/signal-circuit';

const key = z.string().min(1).max(400);
const reading = z.number().positive().max(10000).optional();

// A missing reading is an explicit planning gap. Never coerce a blank to zero.
export const circuitSchema = z.strictObject({
  mode: z.enum(['parallel','70V','100V']),
  zone: z.string().trim().min(1).max(80).regex(/^[^\p{Cc}\p{Zl}\p{Zp}]+$/u).optional(),
  role: z.enum(['left','right','mono']).optional(),
  limit: reading,
  drops: z.array(z.strictObject({
    terminal: z.strictObject({ unit: key, port: key }),
    value: reading,
  })).min(1).max(MAX_DROPS),
}) satisfies z.ZodType<SignalCircuit>;
