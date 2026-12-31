import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { matrixArt } from '../../client/src/pages/rackbuilder/MatrixEquipmentArt';

it.each([
  ['Just Add Power', 'MC-TX1-RACK', 3, 3, 0, 0],
  ['OREI', 'UHD48-EX230-K', 8, 5, 4, 4],
  ['OREI', 'UHD44-EXB400R-K', 8, 5, 4, 10],
] as const)('renders the published panels of %s %s', (manufacturer, model, hdmi, rj45, video, ir) => {
  const device = { manufacturer, model, ru: 1 };
  const front = renderToStaticMarkup(matrixArt(device, 'front'));
  const rear = renderToStaticMarkup(matrixArt(device, 'rear'));
  expect(front).toContain('data-front="' + model.toLowerCase() + '"');
  expect(rear).toContain('data-rear="' + model.toLowerCase() + '"');
  expect(rear.match(/data-jack="hdmi"/g) ?? []).toHaveLength(hdmi);
  expect(rear.match(/data-jack="ethernet"/g) ?? []).toHaveLength(rj45);
  expect(rear.match(/data-link="(?:hdbaset|cat)"/g) ?? []).toHaveLength(video);
  expect(rear.match(/data-jack="ir"/g) ?? []).toHaveLength(ir);
  expect(front + rear).not.toMatch(/gradient|shadow|<img|<filter/i);
  expect(matrixArt({ ...device, model: model + ' remote' }, 'front')).toBeUndefined();
});
