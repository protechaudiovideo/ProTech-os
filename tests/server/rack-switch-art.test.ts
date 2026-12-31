import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { switchArt } from '../../client/src/pages/rackbuilder/SwitchArt';
import { rackArtwork } from '../../shared/rack-art';
import { switchModels } from '../../shared/rack-switch-models';

it.each([
  ['USW-24', 24, 2, 0], ['USW-Pro-XG-24', 24, 2, 4],
  ['USW-48-POE', 48, 4, 0], ['USW-Pro-48-POE', 48, 4, 0],
  ['USW-Pro-Max-48-POE', 48, 4, 4], ['USW-Pro-XG-48-POE', 48, 4, 5],
] as const)('draws %s copper and fiber at the front, cooling and power at the back', (model, copper, fiber, fans) => {
  const device = { manufacturer: 'UniFi', model, ru: 1 };
  const front = renderToStaticMarkup(switchArt(device, 'front'));
  const rear = renderToStaticMarkup(switchArt(device, 'rear'));
  expect(front.match(/data-jack="ethernet"/g)).toHaveLength(copper);
  expect(front.match(/data-jack="sfp"/g)).toHaveLength(fiber);
  expect(rear.match(/data-fan=/g) ?? []).toHaveLength(fans);
  expect(rear).not.toContain('data-jack="ethernet"');
  expect(rear).toContain('data-jack="power"');
  expect(rear.includes('data-jack="backup"')).toBe(model.includes('Pro'));
  expect(switchArt({ ...device, model: model + ' replacement' }, 'front')).toBeUndefined();
});

it('keeps passive panel cutouts separate from network jacks', () => {
  for (const d of switchModels) {
    const { model, manufacturer } = d;
    const device = { model, manufacturer, ru: d.ru ?? 1 };
    for (const alias of d.aliases ?? []) {
      expect(rackArtwork({ manufacturer, model: alias }).artKey).toBe(model.toLowerCase());
    }
    if (d.category !== 'accessories') continue;
    for (const face of ['front', 'rear'] as const) {
      const markup = renderToStaticMarkup(switchArt(device, face));
      expect(markup).toContain('viewBox="0 0 1000 ' + device.ru * 90 + '"');
      expect(markup).not.toContain('data-jack=');
      expect(markup.match(/data-keystone=/g) ?? []).toHaveLength(model.endsWith('-24') ? 24 : 0);
    }
  }
});
