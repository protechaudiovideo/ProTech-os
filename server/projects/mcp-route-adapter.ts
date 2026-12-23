import type { Express } from "express4";
import { randomUUID } from "node:crypto";
import { Readable, Writable } from "node:stream";
import { INVALID_PICKUP_LOCATION_CODE } from "@shared/projects/pickup-locations";
import { DTOOLS_NOT_LINKED_CODE, DTOOLS_SCOPE_LOCKED_CODE } from "@shared/projects/dtools-scope-rules";
import { HUMAN_REQUIRED_CODE } from "@shared/projects/equipment-status";
import { productCheckHold } from "@shared/product-checks";

const PASSTHROUGH_CODES = new Set<unknown>([INVALID_PICKUP_LOCATION_CODE, DTOOLS_SCOPE_LOCKED_CODE, DTOOLS_NOT_LINKED_CODE, HUMAN_REQUIRED_CODE]);

export const MCP_FILE_LIMIT = 5 * 1024 * 1024;
export type McpUpload = { fileName: string; mimeType: string; buffer: Buffer };
export type McpBinary = { encoding: "base64"; mimeType: string; byteLength: number; data: string };

/** Invoke only the registered route selected by the fixed tool manifest.
 * Real authentication, roles, feature gates AND multer middleware still run.
 * Multipart requests use a bounded in-memory stream, not injected req.file.
 */
export function routeOperation(app: Express, method: string, path: string) {
  const layer = (app as any)._router.stack.find((entry: any) =>
    entry.route?.path === path && entry.route.methods[method.toLowerCase()]);
  if (!layer) throw new Error(`MCP route not found: ${method} ${path}`);
  const handlers = layer.route.stack.map((entry: any) => entry.handle);
  // ProTech OS: the caller passes the bot token's principal; isAuthenticated (replit_integrations/auth.ts)
  // turns it into the app's user, so role checks and feature gates run as for the UI.
  return (owner: { userId: string }, params: Record<string, string>, body: unknown,
    query: Record<string, unknown> = {}, upload?: McpUpload, binary = false) =>
    new Promise<unknown>((resolve, reject) => {
      let status = 200;
      let done = false;
      let size = 0;
      const chunks: Buffer[] = [];
      const headers: Record<string, string> = {};
      let requestData = Buffer.alloc(0);
      const requestHeaders: Record<string, string> = { "content-type": "application/json" };
      if (upload) {
        if (upload.buffer.length > MCP_FILE_LIMIT || !/^[a-zA-Z0-9][a-zA-Z0-9._ -]{0,199}$/.test(upload.fileName) || !/^[a-zA-Z0-9.+-]+\/[a-zA-Z0-9.+-]+$/.test(upload.mimeType)) {
          reject(new Error("Application operation rejected: invalid or oversized upload")); return;
        }
        const boundary = `mcp-${randomUUID()}`;
        const parts: Buffer[] = [];
        for (const [key, value] of Object.entries((body || {}) as Record<string, unknown>)) {
          if (!/^[a-zA-Z0-9_]+$/.test(key) || typeof value !== "string") {
            reject(new Error("Application operation rejected: invalid multipart field")); return;
          }
          parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${value}\r\n`));
        }
        parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${upload.fileName}"\r\nContent-Type: ${upload.mimeType}\r\n\r\n`), upload.buffer, Buffer.from(`\r\n--${boundary}--\r\n`));
        requestData = Buffer.concat(parts);
        requestHeaders["content-type"] = `multipart/form-data; boundary=${boundary}`;
        requestHeaders["content-length"] = String(requestData.length);
      }
      const req: any = Readable.from(requestData.length ? [requestData] : []);
      Object.assign(req, {
        method, params, body: upload ? undefined : body, query,
        // Internal-only execution bounds. An HTTP client's body/headers cannot
        // set request-object properties, so normal UI routes are unchanged.
        mcpFileLimit: MCP_FILE_LIMIT,
        session: { userId: owner.userId, destroy: (cb: () => void) => cb() },
        principal: owner,
        headers: requestHeaders, get: (name: string) => requestHeaders[name.toLowerCase()],
      });
      const fail = (message: string) => {
        if (!done) { done = true; reject(new Error(message)); }
      };
      const res: any = new Writable({
        write(chunk, _encoding, callback) {
          const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          size += buffer.length;
          if (size > MCP_FILE_LIMIT) { callback(new Error("Result too large; maximum file size is 5 MiB")); return; }
          chunks.push(buffer); callback();
        },
      });
      res.on("pipe", (source: Readable) => {
        res.once("error", () => source.destroy());
        res.once("close", () => { if (!source.readableEnded) source.destroy(); });
        source.once("error", () => res.destroy(new Error("Application operation failed while streaming")));
      });
      res.on("error", (error: Error) => fail(error.message.startsWith("Result too large") ? error.message : "Application operation failed while streaming"));
      res.on("close", () => { if (!done) fail("Application operation response closed before completion"); });
      res.on("finish", () => {
        if (done) return;
        if (status >= 400) return fail(`Application operation rejected (HTTP ${status})`);
        done = true;
        const buffer = Buffer.concat(chunks);
        resolve(binary ? { encoding: "base64", mimeType: headers["content-type"] || "application/octet-stream", byteLength: buffer.length, data: buffer.toString("base64") } satisfies McpBinary : { success: true });
      });
      Object.assign(res, {
        status(code: number) { status = code; return res; },
        setHeader(key: string, value: unknown) {
          headers[key.toLowerCase()] = String(value);
          if (key.toLowerCase() === "content-length" && Number(value) > MCP_FILE_LIMIT) {
            fail("Result too large; maximum file size is 5 MiB");
            // Routes that set a Content-Length receive an immediate failure,
            // before opening a cloud-object stream.
            throw new Error("Result too large; maximum file size is 5 MiB");
          }
          return res;
        },
        getHeader(key: string) { return headers[key.toLowerCase()]; },
        set(key: string, value: unknown) { return res.setHeader(key, value); },
        json(value: unknown) {
          if (done) return res;
          if (status >= 400) {
            // Only expose the fixed hold instruction, never equipment check evidence.
            const passMessage = status === 409 && (value as any)?.code === "product_check" ? `: ${productCheckHold}` :
              (status === 400 || status === 403) && PASSTHROUGH_CODES.has((value as any)?.code) &&
              typeof (value as any).message === "string" ? `: ${(value as any).message}` : "";
            fail(`Application operation rejected (HTTP ${status})${passMessage}`); res.destroy();
          }
          // An empty success body (e.g. res.status(204).send()) has no JSON
          // value; report it as success rather than undefined.
          else { done = true; resolve(value === undefined || value === "" ? { success: true } : value); }
          return res;
        },
        send(value: unknown) {
          if (binary && (Buffer.isBuffer(value) || typeof value === "string")) { res.end(value); return res; }
          return res.json(value);
        },
      });
      let index = 0;
      const next = (error?: unknown) => {
        if (done) return;
        if (error) { fail("Application operation failed"); return; }
        const handler = handlers[index++];
        if (!handler) { fail("Application operation did not return a response"); return; }
        try { Promise.resolve(handler(req, res, next)).catch(next); } catch (e) { next(e); }
      };
      next();
    });
}