import { z } from 'zod';

const terminal = z.object({
  unit: z.string().min(1).max(400),
  port: z.string().min(1).max(400),
}).strict();

export const routeSchema = z.object({route:terminal,input:terminal.nullable()}).strict();
