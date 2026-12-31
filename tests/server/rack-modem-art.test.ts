import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { rackArtwork } from '@shared/rack-art';
import { modemModels } from '@shared/rack-modem-models';
import { EquipmentArt } from '../../client/src/pages/rackbuilder/EquipmentArt';

it('matches modem and hub SKUs and preserves the physical side of the network ports', () => {
  for (const [model, front, back] of [
    ['UCI', 1, 0], ['UCK-G2-SSD', 0, 1], ['S33', 0, 2], ['PoE Gateway', 10, 0], ['OVRC-300-PRO', 0, 1],
  ] as const) {
    const spec = modemModels.find(x => x.model === model)!;
    const device = { manufacturer: spec.manufacturer, model, ru: spec.ru ?? null };
    const key = rackArtwork(device).artKey;
    expect(key).toBeTruthy();
    expect(spec.networkPorts).toBe(front + back);
    for (const alias of spec.aliases ?? []) expect(rackArtwork({ ...device, model: alias }).artKey).toBe(key);
    for (const face of ['front', 'rear'] as const) {
      const html = renderToStaticMarkup(createElement(EquipmentArt, { device, face }));
      expect(html).toContain('data-' + face + '="' + key + '"');
      expect((html.match(/data-jack="ethernet"/g) ?? []).length).toBe(face === 'front' ? front : back);
      expect(html.includes('data-jack="coax"')).toBe(face === 'rear' && (model === 'S33' || model === 'UCI'));
    }
  }
  expect(rackArtwork({ manufacturer: 'UniFi', model: 'CloudKey+', sku: 'UCK-G2-SSD' }).artKey).toBe('uck-g2-ssd');
  expect(rackArtwork({ manufacturer: 'UniFi', model: 'CloudKey+', sku: 'UCK-G2-PLUS' }).artKey).not.toBe('uck-g2-ssd');
  expect(rackArtwork({ manufacturer: 'OvrC', model: 'Pro Lifetime License' }).artKey).toBeNull();
});
