import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { networkArt } from '../../client/src/pages/rackbuilder/NetworkArt';
import { networkModels } from '../../shared/rack-network-models';

it.each([
  ['AN-520-RT', 0, 3, 1],
  ['AN-110-SW-R-8', 0, 8, 0],
  ['AN-220-SW-F-8-POE', 8, 0, 2],
  ['AN-220-SW-R-8-POE', 0, 8, 2],
  ['AN-210-SW-C-8-POE', 8, 0, 2],
  ['AN-620-SW-R-8-POE', 0, 8, 2],
  ['AMS-1816P', 0, 18, 2],
] as const)('draws %s with its documented connector face', (model, frontCount, rearCount, fiber) => {
  const d = networkModels.find(m => m.model === model)!;
  const device = { model, manufacturer: d.manufacturer, ru: 1 };
  const front = renderToStaticMarkup(networkArt(device, 'front'));
  const rear = renderToStaticMarkup(networkArt(device, 'rear'));
  expect(front.match(/data-jack="ethernet"/g) ?? []).toHaveLength(frontCount);
  expect(rear.match(/data-jack="ethernet"/g) ?? []).toHaveLength(rearCount);
  expect((front + rear).match(/data-jack="sfp"/g) ?? []).toHaveLength(fiber);
  expect(rear).toContain('data-jack="power"');
  expect(d.productUrl).toMatch(/^https:/);
  expect(networkArt({ ...device, model: model + ' bracket' }, 'front')).toBeUndefined();
});
