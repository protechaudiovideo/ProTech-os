import { rackArtwork, rackArtModel, rackModels } from '../../shared/rack-art';
import { existsSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { EquipmentArt, EquipmentGallery, galleryExamples, type ArtDevice } from '../../client/src/pages/rackbuilder/EquipmentArt';

const draw = (model: string, face: 'front' | 'rear' = 'front', extra: Partial<ArtDevice> = {}) =>
  renderToStaticMarkup(createElement(EquipmentArt, { device: { model, manufacturer: null, ru: 1, ...extra }, face }));

describe('rack equipment illustrations', () => {
  it('maps project SKUs to flat drawings without applying front art to rears or accessories', () => {
    for (const [name, id] of [
      ['AN-220-RT', 'an-220-rt'], ['C4-CORE1', 'core1'], ['Control4 CORE 3', 'core3'],
      ['CORE 5 Controller', 'core5'], ['MN893LL/A', 'apple-tv'], ['LUM-221-NVR-8CH-4T', 'lum-221'],
      ['WB-800-FP', 'wb-800-fp'], ['WB-OVRC-UPS-1100-1', 'wb-ups-1100'], ['DEN-AVR-S970H', 'avr-s970h'],
      ['AVR-S980H', 'avr-s980h'], ['Denon AVR-X2800H', 'avr-x2800h'],
    ] as const) {
      expect(draw(name)).toContain('data-front="' + id + '"');
      expect(draw(name, 'rear')).not.toContain('data-front=');
      expect(draw(name + ' bracket')).not.toContain('data-front=');
    }
  });

  it('renders both faces of every gallery example without simulated lighting', () => {
    for (const device of galleryExamples) {
      for (const face of ['front', 'rear'] as const) {
        const html = draw(device.model, face, device);
        expect(html).toContain('<svg');
        expect(html).not.toMatch(/<img |Gradient|<filter|drop-shadow|box-shadow|<stop /i);
      }
    }
  });

  it('uses consistent vector marks across models', () => {
    for (const [mark, models] of [
      ['araknis', ['AN-220-RT', 'AN-110-SW-R-16', 'AN-220-SW-F-24-POE', 'AN-220-SW-R-48-POE', 'Araknis Router']],
      ['qsc', ['Core Nano', 'Q-SYS Core 110f']],
      ['wattbox', ['WB-800-IPVM-12', 'WB-800-FP', 'WB-OVRC-UPS-1500-1']],
      ['denon', ['AVR-X2800H', 'AVR-S970H', 'AVR-S980H']],
      ['control4', ['CORE 1', 'C4-CORE3', 'CORE 5']],
    ] as const) {
      for (const model of models) expect(draw(model)).toContain('data-mark="' + mark + '"');
    }
  });

  it('illustrates conference equipment without mapping its accessories', () => {
    for (const [model, face] of [['Core Nano', 'core-nano'], ['AC-MX-42', 'ac-mx-42'], ['PROA250.1', 'proa250-1'],
      ['IP2IR', 'ip2ir'], ['ClickShare C-10', 'c-10'], ['Mini PC', 'mini-pc'], ['X1 TV Box', 'x1']]) {
      expect(draw(model)).toContain('data-front="' + face + '"');
      expect(draw(model, 'rear')).not.toContain('data-front="' + face + '"');
      expect(draw(model + ' bracket')).not.toContain('data-front="' + face + '"');
    }
  });

  it('keeps the iTach learner and IR output bank on opposite faces',()=>{
    expect(draw('IP2IR')).toContain('IR LEARN');
    expect(draw('IP2IR')).not.toContain('data-ir="output"');
    expect(draw('IP2IR','rear').match(/data-ir="output"/g)).toHaveLength(3);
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


describe('rack artwork requirements', () => {
  it('requires a reviewed drawing, source and a gallery example for each identified model', () => {
    const keys = new Set<string>();
    const pending = [];
    for (const item of rackModels) {
      const art = rackArtwork(item);
      if (art.status === 'pending') { pending.push(item.model); continue; }
      expect(art.status, item.model).toBe('ready');
      expect(keys.has(art.artKey!), item.model).toBe(false);
      keys.add(art.artKey!);
      if (item.model !== 'Branded panel') expect(art.referenceUrl, item.model).toMatch(/^https:\/\//);
      const d = galleryExamples.find(d => d.model === item.model && d.manufacturer === item.manufacturer);
      expect(d, item.model).toBeDefined();
      const front = draw(item.model, 'front', d);
      expect(front, item.model).not.toMatch(/data-art-fallback|NaN|undefined/);
    }
    expect(pending).toEqual(['Mini PC', 'X1 TV Box']);
  });
  it('does not approve a similar accessory, variant, conflicting identity or unverified URL', () => {
    for (const d of [
      { manufacturer: 'Sonos', model: 'Amp 5', name: 'Amp', sku: 'AMP-1' },
      { manufacturer: 'Unknown', model: 'Amp' },
      { model: 'C4-CORE3 bracket' }, { model: 'SLXD24D/B58-G57' },
      { model: 'USW-24', sku: 'USW-48-POE' }, { model: 'UNVR-Extra' },
    ]) {
      expect(rackArtwork({ ...d, isRackItem: true, productUrl: 'https://example.org/image' })).toMatchObject({ status: 'pending', artKey: null });
    }
    expect(rackArtModel({ model: 'SLXD24D+/B58-G57' })?.model).toBe('SLXD24D+/B58-G57');
    expect(rackArtwork({ name: 'Strong Shelf | 2U' }).status).toBe('pending');
    expect(rackArtwork({ name: 'Strong Rack Screws' }).status).toBe('not_required');
    expect(rackArtwork({ name: 'Sonos Amp Multi' }).artKey).toBe('sonos-amp-multi');
    expect(rackArtwork({ name: 'Control4 CORE 3', sku: 'C4-CORE3' }).artKey).toBe('core-3');
  });
  it('includes rack devices listed under other product categories and keeps control drivers separate', () => {
    for (const name of ['Cable Matters 24-Port Patch Panel', 'Trendnet 24-Port Patch Pannel', 'OvrC Pro Hub', 'Roku Ultra', 'New HDMI Extender Matrix', 'Digital Rack Mixer']) {
      expect(rackArtwork({ name }).status, name).toBe('pending');
    }
    for (const name of ['Vertical Wall-Mount Patch Panel Rack', 'HDMI Matrix Driver', 'Patch Cord']) {
      expect(rackArtwork({ name }).status, name).toBe('not_required');
    }
    expect(rackArtwork({ model: 'UHD48-EX230-K', category: 'Control Systems > Software & Licenses' }).status).toBe('not_required');
    expect(rackArtwork({ manufacturer: 'UniFi', model: 'Cable Internet', sku: 'UCI' }).artKey).toBe('uci');
    expect(rackArtwork({ manufacturer: 'OvrC', model: 'Pro Lifetime License + Gigabit Hub', sku: 'OVRC-300-PRO' }).artKey).toBe('ovrc-300-pro');
  });
  it('fills a dedicated Amp cutout and both Amp Multi rails, retaining the bare half-width shelf option', () => {
    const unit = (model: string, mounted: boolean) => renderToStaticMarkup(createElement(EquipmentArt, {
      device: { manufacturer: 'Sonos', model, ru: 2 }, face: 'front', mounted,
    }));
    expect(unit('Amp', true)).toContain('data-mount=');
    expect(unit('Amp', false)).not.toContain('data-mount=');
    expect(unit('4S-AMPLTIUS1BLK', true)).toContain('data-mount="amp-multi-2u"');
    expect(draw('C4-CORE3')).toContain('data-mount="core3-ears"');
  });
});
