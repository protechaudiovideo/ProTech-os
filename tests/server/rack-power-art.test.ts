import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { powerArt } from '../../client/src/pages/rackbuilder/PowerArt';
import { powerModels } from '../../shared/rack-power-models';

it('draws the correct power faces for catalog aliases without claiming a rack height for standalone units', () => {
  for (const entry of powerModels) {
    const device = { model: entry.model, manufacturer: entry.manufacturer, ru: entry.ru ?? 1 };
    const front = renderToStaticMarkup(powerArt(device, 'front'));
    const rear = renderToStaticMarkup(powerArt(device, 'rear'));
    expect(front).toContain('data-front="' + entry.model.toLowerCase() + '"');
    expect(rear).toContain('data-rear="' + entry.model.toLowerCase() + '"');
    expect((front + rear).match(/data-outlet=/g)).toHaveLength(entry.outletCount!);
    expect(front + rear).not.toMatch(/gradient|dropShadow|<image/i);
    for (const model of entry.aliases ?? []) {
      expect(renderToStaticMarkup(powerArt({ ...device, model }, 'front')) === front, model).toBe(true);
    }
    if (entry.model.startsWith('WB-') || entry.model === 'UPS-Tower-US') {
      expect(entry.ru).toBeNull();
      expect(entry.rackMountable).toBeNull();
    }
  }
  for (const model of ['UPS-2U-Pro-US', 'WB-250-IPW-2 replacement cord', 'OR700LCDRM1U']) {
    expect(powerArt({ model, manufacturer: null, ru: 1 }, 'front')).toBeUndefined();
  }
});
