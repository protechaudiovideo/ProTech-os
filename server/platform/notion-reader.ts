// An integration hands out just a reader for one permitted page. There is no
// callback, caller-provided URL or way for consumers to obtain its credential.
export function notionPageReader(pageId: string, token: string) {
  if (!/^[a-f0-9]{32}$/.test(pageId) || !/^[a-zA-Z0-9_-]{1,512}$/.test(token)) throw new Error('Unavailable');
  const signal = AbortSignal.timeout(8000);
  async function read(path: string): Promise<unknown> {
    const res = await fetch('https://api.notion.com/v1/' + path, {
      method: 'GET', cache: 'no-store', redirect: 'error', signal,
      headers: { Authorization: 'Bearer ' + token, 'Notion-Version': '2026-12-01', Accept: 'application/json' },
    });
    if (res.status !== 200 || res.redirected || !res.body || Number(res.headers.get('content-length')) > 512 * 1024) {
      await res.body?.cancel();
      throw new Error('Unavailable');
    }
    const reader = res.body.getReader();
    const parts: Uint8Array[] = [];
    let bytes = 0;
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.length;
      if (bytes > 512 * 1024) {
        await reader.cancel();
        throw new Error('Incomplete read');
      }
      parts.push(part.value);
    }
    return JSON.parse(Buffer.concat(parts).toString('utf8'));
  }
  return {
    metadata: () => read('pages/' + pageId),
    children(cursor: string | null) {
      const query = new URLSearchParams({ page_size: '100' });
      if (cursor) query.set('start_cursor', cursor);
      return read('blocks/' + pageId + '/children?' + query);
    },
  };
}
