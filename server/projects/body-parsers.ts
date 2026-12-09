import express, { type RequestHandler } from "express4";

// MCP requests must reach bearer authentication before any body parser runs.
// Even a parser that does not match Content-Type can initialize req.body to {},
// preventing the authenticated MCP parser from reading the JSON stream.
const appJsonParser = express.json({
  verify: (req, _res, buf) => {
    req.rawBody = buf;
  },
});
const appFormParser = express.urlencoded({ extended: false });

export const appBodyParsers: RequestHandler[] = [
  (req, res, next) => /^\/mcp\/?$/i.test(req.path) ? next() : appJsonParser(req, res, next),
  (req, res, next) => /^\/mcp\/?$/i.test(req.path) ? next() : appFormParser(req, res, next),
];
declare module "http" {
  interface IncomingMessage {
    rawBody: unknown;
  }
}
