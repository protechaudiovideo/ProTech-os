// Vercel entry point (Express preset). The server is bundled into dist/vercel/handler.mjs by
// `npm run build:vercel`; see server/vercel.ts. Locally, use `npm run dev` or `npm start`.
// @ts-ignore generated at build time
import handler from './dist/vercel/handler.mjs';

export default handler;
