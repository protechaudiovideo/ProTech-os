import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { EquipmentArt } from '../../client/src/pages/rackbuilder/EquipmentArt';
import { specialArt } from '../../client/src/pages/rackbuilder/SpecialArt';

describe('reviewed shelf and rack illustrations', () => {
  it.each([
    ['Crestron', 'CP4', 'cp4', 1, 0],
    ['Lutron', 'Caséta Smart Hub', 'caseta', 1, 0],
    ['Episode', 'EA-AMP-8D-70A', 'ea-amp-8d-70a', 0, 16],
    ['Middle Atlantic', 'U1', 'u1', 0, 0],
    ['Sonos', 'Port', 'sonos-port', 2, 5],
    ['Sonos', 'Connect:Amp', 'connect-amp', 2, 3],
    ['Apple', 'A1842', 'a1842', 1, 0],
    ['Russound', 'D850', 'd850', 0, 12],
    ['Binary', 'B-660-MTRX-4x4', 'b-660-mtrx-4x4', 1, 8],
    ['Binary', 'B-660-MTRX-8X8', 'b-660-mtrx-8x8', 1, 16],
  ] as const)('maps both views of %s %s and its jacks', (manufacturer, model, key, ethernet, rca) => {
    const device = { manufacturer, model, ru: 1 };
    const front = renderToStaticMarkup(createElement(EquipmentArt, { device, face: 'front' }));
    const rear = renderToStaticMarkup(createElement(EquipmentArt, { device, face: 'rear' }));
    expect(front).toContain('data-front="' + key + '"');
    expect(rear).toContain('data-rear="' + key + '"');
    expect(front).not.toContain('data-jack');
    expect(rear.match(/data-jack="ethernet"/g) ?? []).toHaveLength(ethernet);
    expect(rear.match(/data-jack="rca"/g) ?? []).toHaveLength(rca);
    expect(front + rear).not.toMatch(/<img |gradient|<filter|shadow/i);
    expect(specialArt({ ...device, model: model + ' bracket' }, 'front')).toBeUndefined();
  });

  it.each([4, 8])('distinguishes the Binary %i-input matrix from its larger or smaller sibling', count => {
    const device = { manufacturer: 'Binary', model: 'Binary™ 660 Series 4K HDR HDMI Matrix Switcher - ' + count + 'x' + count, ru: 1 };
    const rear = renderToStaticMarkup(createElement(EquipmentArt, { device, face: 'rear' }));
    expect(rear.match(/data-jack="hdmi-in"/g)).toHaveLength(count);
    expect(rear.match(/data-jack="hdmi-out"/g)).toHaveLength(count);
    expect(rear.match(/data-jack="ethernet"/g)).toHaveLength(1);
  });

  it('resolves inventory names to the correct model', () => {
    const apple = specialArt({ manufacturer: null, model: 'Apple TV 4K (1st Gen)', ru: 1 }, 'rear');
    const russound = specialArt({ manufacturer: null, model: 'Russound D850 Digital Power Amplifier', ru: 2 }, 'front');
    expect(renderToStaticMarkup(apple)).toContain('data-rear="a1842"');
    expect(renderToStaticMarkup(russound)).toContain('data-front="d850"');
  });

  it('does not assign drawings to unrelated products or variants', () => {
    for (const model of ['D850i', 'A2169', 'B-660-MTRX-16x16', 'CP4N', 'CP4-R', 'U1V', 'Port', 'U1', 'EA-AMP-12D-70A']) {
      expect(specialArt({ manufacturer: null, model, ru: 1 }, 'front')).toBeUndefined();
    }
  });
});
