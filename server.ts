// Vercel entry point (Express preset). The server is bundled into dist/vercel/handler.mjs by
// `npm run build:vercel`; see server/vercel.ts. Locally, use `npm run dev` or `npm start`.
import type { Express } from 'express';
// @ts-ignore generated at build time
import handler from './dist/vercel/handler.mjs';

const app: Express = handler;
export default app;
