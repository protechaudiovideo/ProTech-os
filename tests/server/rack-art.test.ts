import { existsSync, readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { EquipmentArt, EquipmentGallery, type ArtDevice } from '../../client/src/pages/rackbuilder/EquipmentArt';

const draw = (model: string, face: 'front' | 'rear' = 'front', extra: Partial<ArtDevice> = {}) =>
  renderToStaticMarkup(createElement(EquipmentArt, { device: { model, manufacturer: null, ru: 1, ...extra }, face }));

describe('rack equipment illustrations', () => {
  it('maps project SKUs and product names to shipped WebP files', () => {
    for (const [name, file] of [
      ['AN-220-RT', 'an-220-rt'], ['C4-CORE1', 'core1'], ['Control4 CORE 3', 'core3'],
      ['CORE 5 Controller', 'core5'], ['MN893LL/A', 'apple-tv'], ['LUM-221-NVR-8CH-4T', 'lum-221'],
      ['WB-800-FP', 'wb-800-fp'], ['WB-OVRC-UPS-1100-1', 'wb-ups-1100'], ['DEN-AVR-S970H', 'avr-s970h'],
      ['AVR-S980H', 'avr-s980h'], ['Denon AVR-X2800H', 'avr-x2800h'],
    ] as const) {
      const url = '/rack-art/' + file + '.webp';
      expect(draw(name)).toContain('src="' + url + '"');
      expect(readFileSync('client/public' + url).toString('ascii', 8, 12)).toBe('WEBP');
      expect(draw(name, 'rear')).not.toContain(url);
    }
    expect(draw('C4-CORE1-RMK')).not.toContain('core1.webp');
    expect(draw('Apple TV wall mount')).not.toContain('apple-tv.webp');
  });

  it('illustrates conference equipment without mapping its accessories', () => {
    for (const [model, face] of [['Core Nano', 'core-nano'], ['AC-MX-42', 'ac-mx-42'], ['PROA250.1', 'proa250-1'],
      ['IP2IR', 'ip2ir'], ['ClickShare C-10', 'c-10'], ['Mini PC', 'mini-pc'], ['X1 TV Box', 'x1']]) {
      expect(draw(model)).toContain('data-front="' + face + '"');
      expect(draw(model, 'rear')).not.toContain('data-front="' + face + '"');
      expect(draw(model + ' bracket')).not.toContain('data-front="' + face + '"');
    }
  });

  it('shows the correct outlet count and the port side of rear and front Araknis models', () => {
    for (const count of [6, 12]) {
      expect(draw('WB-800-IPVM-' + count, 'rear').match(/CONTROLLED /g)).toHaveLength(count);
    }
    for (const count of [16, 24]) {
      const rear = 'AN-220-SW-R-' + count + '-POE';
      const front = 'AN-220-SW-F-' + count + '-POE';
      expect(draw(rear)).toContain('araknis');
      expect(draw(front, 'rear')).toContain('araknis');
      expect(draw(rear, 'rear').match(/data-jack="ethernet"/g)).toHaveLength(count);
      expect(draw(front).match(/data-jack="ethernet"/g)).toHaveLength(count);
    }
  });

  it('distinguishes the two Apple TV network variants', () => {
    expect(draw('Apple TV 4K 64GB', 'rear')).not.toContain('data-jack="ethernet"');
    expect(draw('Apple TV 4K 128 GB (Wi-Fi and Ethernet)', 'rear')).toContain('data-jack="ethernet"');
  });

  it('preserves custom uploads, displays the rack badge and offers the current device catalog', () => {
    expect(draw('C4-CORE3', 'front', { artworkUrl: '/api/assets/device' })).toContain('src="/api/assets/device"');
    expect(draw('ProTech Branded panel')).toContain('/brand/protech-logo-trim-dark.png');
    expect(existsSync('client/public/brand/protech-logo-trim-dark.png')).toBe(true);
    const gallery = renderToStaticMarkup(createElement(EquipmentGallery, { devices: [{ manufacturer: 'Shop', model: 'Custom', ru: 2 }] }));
    expect(gallery).toContain('Shop Custom');
    expect(gallery).toContain('Strong SR-VENT-2U');
    expect(draw('Custom')).toContain('Custom');
  });
});
