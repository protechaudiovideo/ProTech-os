import { lookup } from "node:dns/promises";
import https from "node:https";
import ipaddr from "ipaddr.js";
import { load } from "cheerio";
import { InputError } from "./proposal-common";

const domains = ["ui.com", "snapav.com", "snapone.com"];
export function officialUrl(raw: string) {
  let url: URL;
  try { url = new URL(raw); } catch { throw new InputError("Enter a valid official HTTPS product URL"); }
  if (raw.length > 2048 || url.protocol !== "https:" || url.username || url.password ||
    (url.port && url.port !== "443") || !domains.some(d => url.hostname === d || url.hostname.endsWith(`.${d}`)))
    throw new InputError("Only public HTTPS SnapAV, SnapOne and UniFi (ui.com) URLs are allowed. Upload an image for other sources.");
  url.hash = "";
  return url;
}
export const publicAddress = (address: string) => {
  try { return ipaddr.process(address).range() === "unicast"; } catch { return false; }
};
// Resolve all addresses, reject private ranges, and PIN the verified IP into the TLS request.
// TLS still validates the original hostname; no DNS rebinding window and no ambient cookies.
export async function fetchOfficial(raw: string, maxBytes: number, redirects = 0): Promise<{ bytes: Buffer; mime: string; url: string }> {
  const url = officialUrl(raw);
  if (redirects > 3) throw new InputError("Too many official-page redirects; upload the product image instead");
  const addresses = await lookup(url.hostname, { all: true });
  if (!addresses.length || addresses.some(a => !publicAddress(a.address))) throw new InputError("Non-public product host blocked");
  const pinned = addresses[0];
  return new Promise((resolve, reject) => {
    const request = https.get(url, {
      headers: { "User-Agent": "ProTechRackBuilder/1.0 (product image preview)", Accept: "text/html,image/png,image/jpeg,image/webp", "Accept-Encoding": "identity" },
      lookup: (_host, opts, cb) => {
        if (opts.all) cb(null, [{ address: pinned.address, family: pinned.family }]);
        else cb(null, pinned.address, pinned.family);
      },
      servername: url.hostname,
    }, response => {
      const status = response.statusCode ?? 500;
      if ([301, 302, 303, 307, 308].includes(status)) {
        response.resume();
        if (!response.headers.location) return reject(new InputError("Invalid redirect; upload image instead"));
        fetchOfficial(new URL(response.headers.location, url).href, maxBytes, redirects + 1).then(resolve, reject);
        return;
      }
      if (status !== 200) {
        response.resume();
        return reject(new InputError(`Official page returned HTTP ${status}. It may require login or block automated access; upload a product image instead.`, 422));
      }
      if (response.headers["content-encoding"] && response.headers["content-encoding"] !== "identity") {
        response.destroy();
        return reject(new InputError("Compressed official response unsupported; upload image instead"));
      }
      if (Number(response.headers["content-length"] ?? 0) > maxBytes) {
        response.destroy(); return reject(new InputError("Official content exceeds size limit"));
      }
      let total = 0;
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => {
        total += chunk.length;
        if (total > maxBytes) { response.destroy(); reject(new InputError("Official content exceeds size limit")); }
        else chunks.push(chunk);
      });
      response.on("error", reject);
      response.on("end", () => resolve({ bytes: Buffer.concat(chunks), mime: String(response.headers["content-type"] ?? "").split(";")[0].trim(), url: url.href }));
    });
    const timer = setTimeout(() => request.destroy(new InputError("Official page timed out; upload image instead", 422)), 12000);
    request.on("close", () => clearTimeout(timer));
    request.on("error", reject);
  });
}
export function imageCandidates(html: string, pageUrl: string): string[] {
  const $ = load(html);
  const raw: string[] = [];
  $("meta[property='og:image'],meta[property='og:image:secure_url'],meta[name='twitter:image']").each((_, element) => {
    const value = $(element).attr("content"); if (value) raw.push(value);
  });
  function images(value: unknown, depth = 0) {
    if (depth > 8 || raw.length >= 50 || !value || typeof value !== "object") return;
    if (Array.isArray(value)) { value.slice(0, 50).forEach(v => images(v, depth + 1)); return; }
    const item = value as Record<string, unknown>;
    if (item["@type"] === "Product") {
      const values = Array.isArray(item.image) ? item.image : [item.image];
      for (const image of values) {
        if (typeof image === "string") raw.push(image);
        else if (image && typeof image === "object" && "url" in image && typeof image.url === "string") raw.push(image.url);
      }
    }
    Object.values(item).slice(0, 50).forEach(v => images(v, depth + 1));
  }
  $("script[type='application/ld+json']").slice(0, 20).each((_, element) => {
    try { images(JSON.parse($(element).text())); } catch { /* unusable metadata is not a candidate */ }
  });
  return [...new Set(raw.flatMap(value => {
    try { return [officialUrl(new URL(value, pageUrl).href).href]; } catch { return []; }
  }))].slice(0, 12);
}
export async function findCandidates(raw: string) {
  const page = await fetchOfficial(raw, 3 * 1024 * 1024);
  if (page.mime !== "text/html") throw new InputError("Expected a public product page. Upload the source photo instead.", 422);
  const candidates = imageCandidates(page.bytes.toString("utf8"), page.url);
  if (!candidates.length) throw new InputError("No allowed public product images found. Login-protected or blocked pages are not bypassed; upload an image instead.", 422);
  return { sourceUrl: page.url, candidates };
}