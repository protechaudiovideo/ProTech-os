// The app logged with pino; ProTech OS logs to the console (Vercel captures it).
export const logger = {
  error: (fields: Record<string, unknown>, message: string) => console.error(`[rackbuilder] ${message}`, fields),
  warn: (fields: Record<string, unknown>, message: string) => console.warn(`[rackbuilder] ${message}`, fields),
};
