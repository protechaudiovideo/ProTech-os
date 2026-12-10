// The app's own HTTP transport for Google (ported unchanged from server/gmail-transport.ts): every Google call in
// ProTrack goes through googleRequest, with a wall-clock deadline that covers DNS, TLS, headers and the whole body.
// ProTech OS calls Google's REST API directly, so the googleapis transport options are gone.
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { gunzipSync, inflateSync, brotliDecompressSync } from 'node:zlib';

// Own the socket and the entire response body. Do not rely on fetch's abort
// propagation to settle a stalled body reader in the production runtime.
export function googleRequest(input: any, init: any = {}, scanSignal?: AbortSignal, timeoutMs = 30_000): Promise<Response> {
  return new Promise((resolve, reject) => {
    const url = new URL(String(input));
    if (!['http:', 'https:'].includes(url.protocol)) {
      reject(new Error('Unsupported Google request protocol'));
      return;
    }
    const signals = [scanSignal, init.signal].filter(Boolean) as AbortSignal[];
    if (signals.some(signal => signal.aborted)) {
      reject(new Error('Google request cancelled before start'));
      return;
    }
    const headers = Object.fromEntries(new Headers(init.headers).entries());
    headers['accept-encoding'] = 'identity';
    let finished = false;
    let response: import('node:http').IncomingMessage | undefined;
    const chunks: Buffer[] = [];
    let size = 0;
    const limit = 50 * 1024 * 1024;
    const request = (url.protocol === 'https:' ? httpsRequest : httpRequest)(url, {
      method: init.method || 'GET', headers,
    });
    const cleanup = () => {
      clearTimeout(timer);
      for (const signal of signals) signal.removeEventListener('abort', cancel);
    };
    const fail = (error: Error) => {
      if (finished) return;
      finished = true;
      cleanup();
      response?.destroy();
      request.destroy();
      reject(error);
    };
    const cancel = () => fail(new Error('Google request cancelled by scan deadline'));
    // Absolute wall-clock deadline, not a socket-idle timeout. It includes DNS,
    // TLS, headers, and the complete body, even if data trickles in.
    const timer = setTimeout(() => fail(new Error('Google request exceeded its deadline')), timeoutMs);
    for (const signal of signals) signal.addEventListener('abort', cancel, { once: true });
    request.on('error', fail);
    request.on('response', incoming => {
      response = incoming;
      incoming.on('error', fail);
      incoming.on('aborted', () => fail(new Error('Google response interrupted')));
      incoming.on('data', chunk => {
        size += chunk.length;
        if (size > limit) fail(new Error('Google response exceeds size limit'));
        else chunks.push(Buffer.from(chunk));
      });
      incoming.on('end', () => {
        if (finished) return;
        try {
          let body = Buffer.concat(chunks);
          const encoding = incoming.headers['content-encoding'];
          const options = { maxOutputLength: limit };
          if (encoding === 'gzip') body = gunzipSync(body, options);
          else if (encoding === 'deflate') body = inflateSync(body, options);
          else if (encoding === 'br') body = brotliDecompressSync(body, options);
          const responseHeaders = new Headers();
          for (const [key, value] of Object.entries(incoming.headers)) {
            if (value !== undefined && !['content-encoding', 'content-length'].includes(key)) {
              responseHeaders.set(key, Array.isArray(value) ? value.join(', ') : value);
            }
          }
          const status = incoming.statusCode || 500;
          const result = new Response([204, 205, 304].includes(status) ? null : body, {
            status, headers: responseHeaders,
          });
          finished = true;
          cleanup();
          resolve(result);
        } catch (error) {
          fail(error as Error);
        }
      });
    });
    try {
      request.end(init.body);
    } catch (error) {
      fail(error as Error);
    }
  });
}

/** Amazon must not compete with unrelated mail for the broad search's 100 slots. */
export async function mergeAmazonCandidateMessages(
  gmail: any, after: number, messages: any[], existingIds: Set<any>,
) {
  let pageToken: string | undefined;
  const visited = new Set<string>();
  do {
    const response = await gmail.users.messages.list({
      userId: 'me',
      q: `in:anywhere after:${after} from:amazon.com`,
      maxResults: 100,
      includeSpamTrash: true,
      pageToken,
    });
    for (const message of response.data.messages || []) {
      if (message.id && !existingIds.has(message.id)) {
        messages.push(message);
        existingIds.add(message.id);
      }
    }
    pageToken = response.data.nextPageToken || undefined;
    if (pageToken && visited.has(pageToken)) throw new Error('Gmail repeated an Amazon page token');
    if (pageToken) visited.add(pageToken);
  } while (pageToken);
}
