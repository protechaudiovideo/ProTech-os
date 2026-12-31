import { expect, it } from 'vitest';
import { parseSpecs } from '../../server/catalog-specs/parse';

const jsonLd = (value: unknown) => '<script type="application/ld+json">' + JSON.stringify(value) + '</script>';
const row = (...cells: string[]) => '<tr>' + cells.map(c => '<td>' + c + '</td>').join('') + '</tr>';
const power = '<dl><dt>Power Consumption</dt><dd>24 W</dd></dl>';
const none = { matched: false, fields: {} };

it('reads explicit Product data, quantities and units without collecting commercial data', () => {
  const page = jsonLd({ '@graph': [{ '@type': 'Organization', name: 'Brand' }, {
    '@type': 'Product', sku: 'SW-16', description: 'Great switch!', offers: { price: 10 },
    weight: { value: 2.4, unitText: 'kg' }, additionalProperty: [
      { name: 'PoE budget', value: 130, unitText: 'W' }, { name: 'Power Consumption', value: { value: 22, unitText: 'W' } },
      { name: 'Price', value: 200 }, { name: 'Color', value: '<b>black</b>' }, { name: 'Login password', value: 'no' },
      { name: '__proto__', value: 'no' }, { name: 'Support', value: 'support@example.org' },
    ],
  }] });
  expect(parseSpecs(page, ['sw-16'])).toEqual({ matched: true, fields: { weight: '2.4 kg', 'PoE budget': '130 W', 'Power Consumption': '22 W' } });
  expect(parseSpecs('<h1>SW-1</h1>' + page, ['SW-1'])).toEqual(none);
});

it('selects only the requested column in split Snap One tables and fails closed on shifted labels', () => {
  const values = '<table class="border-table">' + row('AN-24','AN-16','AN-8') + row('24','16','8')
    + row('135 W','Max: 95W<br>Device: 12W','65 W') + '</table>';
  const labels = '<table class="border-table-float-cols">' + row('&nbsp;') + row('LAN Ports') + row('Power Consumption') + '</table>';
  expect(parseSpecs(values + labels + power, ['AN-16'])).toEqual({
    matched: true, fields: { 'LAN Ports': '16', 'Power Consumption': 'Max: 95W Device: 12W' },
  });
  expect(parseSpecs(values + labels, ['AN-16','AN-24'])).toEqual(none);
  expect(parseSpecs(values + labels.replace(row('LAN Ports'), ''), ['AN-16'])).toEqual(none);
});

it('isolates a comparison column and ignores common page figures', () => {
  const table = '<table>' + row('Model', 'X1', 'X10') + row('Rated input power', '30 W', '75 W') + '</table>';
  expect(parseSpecs(table + power, ['X1'])).toEqual({ matched: true, fields: { 'Rated input power': '30 W' } });
  expect(parseSpecs('<h1>X2</h1>' + table + power, ['X2'])).toEqual(none);
});

it('reads only the selected product from LG state even when JSON-LD includes other TV sizes', () => {
  const group = jsonLd({ '@type':'ProductGroup', hasVariant: ['TV55', 'TV65'].map(sku => ({ '@type':'IndividualProduct', sku })) });
  const productData = { product: { sku: 'TV65' }, allInfo: [{ tableData: [
    { term: 'HDMI Input', description: '4 (eARC)' }, { term: 'Power Consumption', description: '126 W' },
  ] }] };
  const page = group + '<script id="__NEXT_DATA__" type="application/json">' + JSON.stringify({ props: { pageProps: { productData } } }) + '</script>';
  expect(parseSpecs(page, ['TV65']).fields).toEqual({ 'HDMI Input': '4 (eARC)', 'Power Consumption': '126 W' });
  expect(parseSpecs(page, ['TV55'])).toEqual(none);
  expect(parseSpecs(group + power, ['TV65'])).toEqual(none);
});

it('separates an explicitly named model from an internal fulfillment SKU', () => {
  const page = '<h1>AVR-X200</h1>' + jsonLd({ '@type': 'WebPage', mainEntity: { '@type': 'Product', name: 'AVR-X200', sku: '500038-US' } })
    + '<ul class="specifications-list"><li><span class="name">Power Consumption in W</span><span class="value">750</span></li></ul>';
  expect(parseSpecs(page, ['AVR-X200']).fields).toEqual({ 'Power Consumption in W': '750' });
  expect(parseSpecs(page, ['AVR-X20'])).toEqual(none);
});

it('reads UniFi label/value rows without applying an adjacent SKU to them', () => {
  const page = '<p class="ProductDetail-styles__Description-abc">USW-48</p>' +
    '<div class="TechnicalSpecificationTable-styles__Row"><div class="label">Max. Power Consumption</div>' +
    '<div class="value"><span>40W (Excluding PoE Output)\n300W (Including PoE Output)</span></div></div>';
  expect(parseSpecs(page,['USW-48']).fields).toEqual({ 'Max. Power Consumption': '40W (Excluding PoE Output) 300W (Including PoE Output)' });
  expect(parseSpecs('<h1>USW-24</h1>' + page,['USW-24'])).toEqual(none);
});

it('reads the technical tab of an exactly identified product without matching just its family name', () => {
  const page = '<h1>Amp Multi</h1><div id="tech-spec-audio" role="tabpanel" style="display:none"><div>' +
    '<p data-testid="subhead-sm">Channels</p><p>8</p></div></div>';
  expect(parseSpecs(page,['Amp Multi']).fields).toEqual({ Channels: '8' });
  expect(parseSpecs(page,['Amp'])).toEqual(none);
});

it('rejects hidden references, siblings, conflicting labels and promotional content', () => {
  for (const ref of ['<script>ABC-10</script>', '<h1 hidden>ABC-10</h1>', '<h1>ABC-10-B</h1>', '<h1>ABC-10 / ABC-11</h1>',
    '<h1>Mount for ABC-10</h1>', '<div class="related-products"><h1>ABC-10</h1></div>']) {
    expect(parseSpecs(ref + power,['ABC-10'])).toEqual(none);
  }
  const page = '<h1>Brand ABC-10</h1>' + power + '<table>' + row('Power consumption:', '35 W') + row('HDMI', '3') +
    row('MSRP', '199') + row('Website', 'https://example.org') + row('Notes', 'a'.repeat(700)) + '</table>';
  expect(parseSpecs(page, ['ABC-10']).fields).toEqual({ HDMI: '3' });
});
