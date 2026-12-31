import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { EquipmentArt } from '../../client/src/pages/rackbuilder/EquipmentArt';
import { rackArtModel, rackArtwork } from '../../shared/rack-art';
import { unifiModels } from '../../shared/rack-unifi-models';

const draw = (model: string, face: 'front' | 'rear' = 'front') =>
  renderToStaticMarkup(createElement(EquipmentArt, { device: { model, manufacturer: 'UniFi', ru: null }, face }));

describe('UniFi rack and shelf illustrations', () => {
  it('routes each reviewed identifier to both flat drawings and its product reference', () => {
    for (const d of unifiModels) {
      const art = rackArtwork(d);
      expect(art.status, d.model).toBe('ready');
      expect(art.referenceUrl).toBe(d.productUrl);
      for (const face of ['front', 'rear'] as const) {
        const html = draw(d.model, face);
        expect(html, d.model).toContain('data-' + face + '="' + art.artKey + '"');
        expect(html).not.toMatch(/<img |gradient|<filter|drop-shadow|box-shadow/i);
      }
    }
  });

  it('matches inventory and quote names but keeps accessories and other variants separate', () => {
    for (const [name, model] of [
      ['UniFi NVR G2 (UNVR-G2)', 'UNVR-G2'], ['UniFi Ultra 7-Port Switch', 'USW-Ultra'],
      ['UniFi Switch Ultra USW-Ultra', 'USW-Ultra'], ['UniFi Rack Mount for USW-Ultra', 'Rack Mount for USW-Ultra'],
      ['UniFi Flex', 'USW-Flex'], ['UniFi Flex USW-Flex (46W)', 'USW-Flex'],
      ['UniFi Switch Flex 2.5G PoE', 'USW-Flex-2.5G-8-PoE'], ['UniFi Mobile Router', 'Mobile Router'],
    ] as const) expect(rackArtModel({ name })?.model, name).toBe(model);
    for (const name of ['UniFi Flex Utility Pro', 'UniFi Reader Flex', 'UniFi Switch Flex Utility', 'USW-Flex-Mini',
      'Flex', 'Mobile Router', 'UniFi Mobile Router Ultra', 'UMR-Industrial-US', 'UniFi UNVR-G2-Pro']) {
      expect(unifiModels.some(d => d.model === rackArtModel({ name })?.model), name).toBe(false);
    }
    expect(draw('Rack Mount for USW-Ultra')).not.toContain('data-jack');
  });

  it('distinguishes drive bay counts and network, HDMI and power locations', () => {
    expect(draw('UNVR-G2').match(/data-bay=/g)).toHaveLength(4);
    expect(draw('UNVR-G2', 'rear')).toContain('data-jack="hdmi"');
    expect(draw('UNVR', 'rear')).not.toContain('data-jack="hdmi"');
    expect(draw('UNVR-Pro').match(/data-bay=/g)).toHaveLength(7);
    expect(draw('UNVR-Pro')).toContain('data-jack="sfp+"');
    expect(draw('UNVR-Pro', 'rear')).not.toContain('data-jack="ethernet"');
    expect(draw('UNVR-Instant', 'rear').match(/data-jack="ethernet"/g)).toHaveLength(7);
    expect(draw('UNVR-Instant', 'rear')).toContain('data-jack="ac"');
  });

  it('retains the separate feed and combo ports without assuming a rack height or budget', () => {
    for (const sku of ['USW-Ultra', 'USW-Ultra-60W', 'USW-Ultra-210W']) {
      expect(draw(sku).match(/data-jack="ethernet"/g)).toHaveLength(7);
      expect(draw(sku, 'rear').match(/data-jack="ethernet"/g)).toHaveLength(1);
      expect(draw(sku, 'rear')).toContain('data-port="8"');
      expect(rackArtModel({ sku })?.ru).toBeNull();
    }
    expect(rackArtModel({ sku: 'USW-Ultra' })?.poeBudgetW).toBeUndefined();
    expect(draw('USW-Flex').match(/data-jack="ethernet"/g)).toHaveLength(5);
    expect(draw('USW-Flex-2.5G-8-PoE').match(/data-jack="ethernet"/g)).toHaveLength(9);
    expect(draw('USW-Flex-2.5G-8-PoE')).toContain('data-combo="9"');
    expect(draw('UMR-US')).toContain('data-front="mobile-router"');
    expect(draw('UMR-US', 'rear')).not.toContain('data-jack');
  });
});
