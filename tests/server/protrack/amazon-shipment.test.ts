import { createHash } from 'node:crypto';
import { expect, test } from 'vitest';
import { amazonShipmentId } from '../../../server/protrack/amazon-shipment';

const order = '111-2222222-3333333';
const other = '222-3333333-4444444';
const base = 'https://business.amazon.com/abredir/progress-tracker/package';
const direct = `${base}?orderId=${order}&packageIndex=0&shipmentId=SampleA01`;
const wrap = (target: string) => `https://www.amazon.com/gp/f.html?C=sample&U=${encodeURIComponent(target)}&H=sample`;
const html = (target: string) => `<a href="${wrap(target).replaceAll('&', '&amp;')}">Track package</a>`;

test('plain and HTML copies match across shipped and delivered messages without exposing IDs', () => {
  const expected = createHash('sha256').update('SampleA01').digest('hex');
  expect(amazonShipmentId(`${wrap(direct)}\n${html(direct)}`, order)).toBe(expected);
  expect(amazonShipmentId(html(direct + '&ref_=delivered'), order)).toBe(expected);
  expect(amazonShipmentId(direct, order)).toBe(expected);
  expect(amazonShipmentId(html(direct.replace('SampleA01', 'SampleB02')), order)).not.toBe(expected);
});

test('requires an exact order match and one unambiguous shipment for that order', () => {
  const split = direct.replace('SampleA01', 'SampleB02');
  expect(amazonShipmentId(html(direct) + html(split), order)).toBeUndefined();
  expect(amazonShipmentId(html(direct), other)).toBeUndefined();
  expect(amazonShipmentId(html(direct) + html(split.replace(order, other)), order)).toBe(amazonShipmentId(direct, order));
  expect(amazonShipmentId(html(direct + '&shipmentId=Other'), order)).toBeUndefined();
  expect(amazonShipmentId(html(direct + '&orderId=' + other), order)).toBeUndefined();
  expect(amazonShipmentId(wrap(direct) + '&U=' + encodeURIComponent(split), order)).toBeUndefined();
});

test('ignores malformed data, unrelated redirects, unsafe hosts and non-HTTPS links', () => {
  for (const value of [
    'shipmentId=SampleA01', wrap('%zz'), wrap(wrap(direct)), html(direct.replace('SampleA01', '')),
    html(direct.replace('SampleA01', 'xyz%XX')), html(direct.replace('SampleA01', 'a%2Fb')),
    html(direct.replace('https:', 'http:')), html(direct.replace('amazon.com', 'amazon.com.invalid')),
    html(direct.replace('business.', 'user@business.')), html(direct.replace('package', 'unknown')),
    wrap(direct).replace('www.amazon.com', 'example.org'), wrap(direct).replace('f.html', 'other'),
    'https://example.org/?url=' + direct,
  ]) expect(amazonShipmentId(value, order)).toBeUndefined();
});

test('never resolves a partial scan when the input or link budget is exceeded', () => {
  expect(amazonShipmentId(html(direct) + ' '.repeat(1_048_576), order)).toBeUndefined();
  expect(amazonShipmentId(html(direct).repeat(257), order)).toBeUndefined();
  expect(amazonShipmentId(direct + '&ref_=' + 'x'.repeat(8192), order)).toBeUndefined();
});
