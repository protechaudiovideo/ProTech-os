import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { EquipmentArt } from '../../client/src/pages/rackbuilder/EquipmentArt';
import { rackArtModel } from '../../shared/rack-art';

describe('media player shelf illustrations', () => {
  it.each([
    ['Panasonic', 'DP-UB820 4K Ultra HD Blu-ray Player', 'dp-ub820-k', 2, 2, 10, 1, 'full'],
    ['Sony', 'UBP-X700/U', 'ubpx700u', 2, 2, 1, 0, 'full'],
    ['Verizon', 'VMS4100', 'fios-tv-one', 1, 1, 3, 1, 'full'],
    ['Verizon', 'IPC4100', 'fios-tv-one-mini', 1, 1, 0, 0, 'half'],
  ] as const)('resolves %s %s independently', (manufacturer, model, key, ru, hdmi, rca, optical, width) => {
    const device = { manufacturer, model, ru };
    expect(rackArtModel(device)).toMatchObject({ width, ru });
    const draw = (face: 'front' | 'rear') => renderToStaticMarkup(createElement(EquipmentArt, { device, face }));
    const front = draw('front');
    const rear = draw('rear');
    expect(front).toContain('data-front="' + key + '"');
    expect(rear).toContain('data-rear="' + key + '"');
    expect(rear.match(/data-jack="hdmi-out"/g)).toHaveLength(hdmi);
    expect(rear.match(/data-jack="rca"/g) ?? []).toHaveLength(rca);
    expect(rear.match(/data-jack="optical"/g) ?? []).toHaveLength(optical);
    expect(rear.match(/data-jack="ethernet"/g)).toHaveLength(1);
    expect(front + rear).not.toMatch(/<img |gradient|<filter|shadow|art-fallback/i);
  });
});
