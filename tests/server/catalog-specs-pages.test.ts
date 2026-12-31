import { afterEach, expect, it, vi } from 'vitest';
import { canLookup, findSpecs, type Identity } from '../../server/catalog-specs/pages';
import { readDataSheet } from '../../server/catalog-specs/datasheet';

vi.mock('../../server/catalog-specs/datasheet', () => ({ readDataSheet: vi.fn() }));
const controller: Identity = { brand: 'Crestron', model: 'CP4', sku: '', url: 'https://www.crestron.com/Products/CP4' };
const lookup = (input: Partial<Identity>) => findSpecs({ ...controller, ...input }, new AbortController().signal);
const response = (body: string, type = 'text/html') => new Response(body, { headers: { 'content-type': type } });
const page = (model: string) => response('<h1>' + model + '</h1><dl><dt>Power consumption</dt><dd>12 W</dd></dl>');
const redirect = (location: string) => new Response(null, { status: 302, headers: { location } });
const mock = () => {
  const request = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', request);
  return request;
};
afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks(); });

it('queries only a named manufacturer host and sends neither query strings nor credentials', async () => {
  const request = mock().mockResolvedValueOnce(redirect('/Products/CP4-new?key=secret')).mockResolvedValueOnce(page('CP4'));
  for (const url of ['https://user:pass@crestron.com/cp4', 'http://www.crestron.com/cp4', 'https://www.crestron.com:444/cp4',
    'https://crestron.com.evil.example/cp4', 'https://other.crestron.com/cp4', 'https://www.sony.com/cp4', 'https://localhost/cp4']) {
    expect(await lookup({ url })).toBeNull();
  }
  expect(canLookup({ ...controller, brand: 'Unknown' })).toBe(false);
  expect(request).not.toHaveBeenCalled();
  const result = await lookup({ url: controller.url + '?session=token#spec' });
  expect(result).toEqual({ url: controller.url + '-new', fields: { 'Power consumption': '12 W' } });
  expect(request.mock.calls.map(([link]) => link)).toEqual([controller.url, controller.url + '-new']);
  for (const [, init] of request.mock.calls) expect(init).toMatchObject({ credentials: 'omit', redirect: 'manual' });
});

it('bounds redirects, body size and response types', async () => {
  const request = mock().mockImplementation(async () => redirect('/foo'));
  expect(await lookup({})).toBeNull();
  expect(request).toHaveBeenCalledTimes(4);
  request.mockClear().mockResolvedValueOnce(redirect('https://127.0.0.1/cp4'))
    .mockResolvedValueOnce(response('<h1>CP4</h1><dl><dt>Depth</dt><dd>4 in</dd></dl>', 'image/png'))
    .mockResolvedValueOnce(response('<h1>CP4</h1><dl><dt>Depth</dt><dd>4 in</dd></dl>' + ' '.repeat(3 * 1024 * 1024)));
  for (let i = 0; i < 3; i++) expect(await lookup({})).toBeNull();
  expect(request).toHaveBeenCalledTimes(3);
});

it('discovers a previously unseen model without leaking names or relying on a URL match alone', async () => {
  const request = mock().mockResolvedValueOnce(page('AN-999-RT')).mockResolvedValueOnce(page('USW-New-8'));
  expect(await lookup({ brand: 'Araknis', model: 'AN-999-RT', url: '', sku: 'Room name' })).toMatchObject({
    url: 'https://www.snapav.com/shop/en/snapav/an-999-rt',
  });
  expect(await lookup({ brand: 'Ubiquiti', model: 'USW-New-8', url: 'https://untrusted.example/' })).toMatchObject({
    url: 'https://techspecs.ui.com/unifi/switching/usw-new-8',
  });
  expect(await lookup({ brand: 'Araknis', model: 'Name with spaces', sku: '1234567890', url: '' })).toBeNull();
  expect(request).toHaveBeenCalledTimes(2);
  request.mockResolvedValueOnce(page('CP4N'));
  expect(await lookup({})).toBeNull();
});

it('uses an exact path match in a known US product sitemap and ignores other hosts', async () => {
  const url = 'https://www.denon.com/en-us/product/av-receivers/avr-x9900h/123.html';
  const xml = ['https://other.example/avr-x9900h', url.replace('9900h', '9900he'), url].map(s => '<loc>' + s + '</loc>').join('');
  const request = mock().mockResolvedValueOnce(response(xml, 'text/xml')).mockResolvedValueOnce(page('AVR-X9900H'));
  expect(await lookup({ brand: 'Denon', model: 'AVR-X9900H', url: '' })).toMatchObject({ url });
  expect(request.mock.calls.map(([link]) => link)).toEqual(['https://www.denon.com/en-us/sitemap_0.xml', url]);
});

it('does not treat a longer product name or bundle as the named model', async () => {
  const url = 'https://www.sonos.com/en-us/shop/amp';
  const request = mock().mockResolvedValueOnce(response('<loc>' + url + '-multi</loc><loc>' + url + '</loc>', 'text/xml'))
    .mockResolvedValueOnce(page('Amp'));
  expect(await lookup({ brand: 'Sonos', model: 'Amp', url: '' })).toMatchObject({ url });
  expect(request).toHaveBeenLastCalledWith(url, expect.anything());
});

it('supplements missing draw from a linked technical PDF without losing HTML fields on failure', async () => {
  const html = () => response('<h1>CP4</h1><dl><dt>Depth</dt><dd>4 in</dd></dl>' +
    '<a href="https://untrusted.example/CP4.pdf">Data sheet</a><a href="/manual.pdf">Quick start</a>' +
    '<a href="/spec.pdf">CP4 specification sheet</a>');
  const request = mock().mockResolvedValueOnce(html()).mockResolvedValueOnce(response('%PDF-1.7', 'application/pdf'))
    .mockResolvedValueOnce(html()).mockResolvedValueOnce(new Response(null, { status: 503 }));
  vi.mocked(readDataSheet).mockResolvedValue({ Depth: '7 in', 'Power consumption': '12 W' });
  expect(await lookup({})).toEqual({ url: controller.url, dataSheetUrl: 'https://www.crestron.com/spec.pdf',
    fields: { Depth: '4 in', 'Power consumption': '12 W' } });
  expect(await lookup({})).toEqual({ url: controller.url, fields: { Depth: '4 in' } });
  expect(request).toHaveBeenCalledTimes(4);
  expect(readDataSheet).toHaveBeenCalledWith(expect.any(Uint8Array), ['CP4']);
});

it('uses a sanitized retry signal for transient failures only', async () => {
  const request = mock().mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(new Response(null, { status: 429 })).mockRejectedValueOnce(new Error('unexpected vendor text'));
  expect(await lookup({})).toBeNull();
  await expect(lookup({})).rejects.toThrow('Manufacturer temporarily unavailable');
  await expect(lookup({})).rejects.toThrow('Manufacturer temporarily unavailable');
  await expect(findSpecs(controller, AbortSignal.abort())).rejects.toThrow('Manufacturer temporarily unavailable');
  expect(request).toHaveBeenCalledTimes(3);
});
