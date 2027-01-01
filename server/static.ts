// Serves the built web app: from the embedded copy on Vercel, or from dist/public locally.
// Any non-API GET that is not a file gets the app shell, so client-side routes load directly.
import type { RequestHandler } from 'express';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

export interface StaticAsset {
  type: string;
  data: string; // base64
}

const CSP = [
  "default-src 'self'",
  // Stripe.js for Proposals' TEST milestone payments (as Fieldline allowed it).
  "script-src 'self' https://js.stripe.com",
  "style-src 'self' 'unsafe-inline'",
  // Proposals shows product photos from manufacturers' sites (Fieldline allowed any https image).
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  // Sign uploads go from the browser straight to private Vercel Blob (client upload); Stripe as above.
  // Files (docs/features/files.md): big files also upload straight to Blob, and big downloads and previews follow a
  // short-lived signed URL to the private store's host.
  "connect-src 'self' wss://api.deepgram.com https://vercel.com/api/blob/ https://blob.vercel-storage.com https://*.blob.vercel-storage.com https://api.stripe.com https://*.stripe.com",
  "media-src 'self' blob: https://*.blob.vercel-storage.com",
  "frame-src https://js.stripe.com https://*.stripe.com https://hooks.stripe.com",
  "worker-src 'self'",
  "manifest-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join('; ');

export function staticApp(opts: { indexHtml: string; assets: Record<string, StaticAsset> }): RequestHandler {
  const cache = new Map<string, Buffer>();
  return (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    if (req.path === '/api' || req.path.startsWith('/api/') || req.path === '/mcp' || req.path.startsWith('/mcp/')) return next();
    const asset = Object.hasOwn(opts.assets, req.path) ? opts.assets[req.path] : undefined;
    if (asset) {
      let bytes = cache.get(req.path);
      if (!bytes) cache.set(req.path, (bytes = Buffer.from(asset.data, 'base64')));
      res.setHeader('Content-Type', asset.type);
      res.setHeader(
        'Cache-Control',
        req.path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : req.path === '/sw.js' ? 'no-cache' : 'public, max-age=3600',
      );
      return void res.end(req.method === 'HEAD' ? undefined : bytes);
    }
    // A missing hashed file is a 404, not the app shell (a stale tab after a deploy must not get HTML as JS).
    if (req.path.startsWith('/assets/') || path.extname(req.path)) return void res.status(404).send('Not found');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Content-Security-Policy', CSP);
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Cache-Control', 'no-cache');
    res.end(opts.indexHtml);
  };
}

const TYPES: Record<string, string> = {
  '.gz': 'application/gzip', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.html': 'text/html; charset=utf-8',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp',
  '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff', '.txt': 'text/plain; charset=utf-8',
};

export function contentType(file: string): string | undefined {
  return TYPES[path.extname(file).toLowerCase()];
}

/** Loads dist/public from disk into the same shape (local production runs). */
export async function loadBuiltAssets(root: string) {
  const { readdir, stat } = await import('node:fs/promises');
  const walk = async (dir: string): Promise<string[]> =>
    (await Promise.all((await readdir(dir)).map(async (n) => ((await stat(path.join(dir, n))).isDirectory() ? walk(path.join(dir, n)) : [path.join(dir, n)])))).flat();
  const assets: Record<string, StaticAsset> = {};
  for (const file of await walk(root)) {
    const url = '/' + path.relative(root, file).split(path.sep).join('/');
    const type = contentType(file);
    if (url === '/index.html' || !type || url.endsWith('.map')) continue;
    assets[url] = { type, data: (await readFile(file)).toString('base64') };
  }
  return { indexHtml: await readFile(path.join(root, 'index.html'), 'utf8'), assets };
}
