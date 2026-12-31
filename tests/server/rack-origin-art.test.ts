import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { originArt } from '../../client/src/pages/rackbuilder/OriginArt';
import { rackArtModel } from '../../shared/rack-art';
import { originModels } from '../../shared/rack-origin-models';

it.each(originModels)('matches $model and draws its rear connector layout', d => {
  const device = { model: d.model, manufacturer: d.manufacturer, ru: d.ru ?? 1 };
  for (const alias of d.aliases ?? []) expect(rackArtModel({ ...device, model: alias })).toBe(d);
  const front = renderToStaticMarkup(originArt(device, 'front'));
  const rear = renderToStaticMarkup(originArt(device, 'rear'));
  expect(front).toContain('viewBox="0 0 1000 ' + 90 * device.ru + '"');
  expect(front).not.toContain('data-jack=');
  expect(rear).toContain('data-jack="power"');
  expect(rear.match(/data-jack="ethernet"/g) ?? []).toHaveLength(d.model.endsWith('D') ? 2 : d.model.startsWith('PROA') ? 1 : 0);
  expect(rear.match(/data-jack="rca-pair"/g)).toHaveLength(d.model === 'A1650' ? 9 : d.model.endsWith('.4') ? 4 : 2);
  expect(originArt({ ...device, model: d.model + ' mount' }, 'front')).toBeUndefined();
});
