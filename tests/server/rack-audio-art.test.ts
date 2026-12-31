import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { rackArtwork, rackArtModel } from '../../shared/rack-art';
import { audioModels } from '../../shared/rack-audio-models';
import { EquipmentArt } from '../../client/src/pages/rackbuilder/EquipmentArt';

const render = (model: string, face: 'front' | 'rear') => renderToStaticMarkup(createElement(EquipmentArt,
  { device: { manufacturer: null, model, ru: 1 }, face }));

describe('audio equipment artwork', () => {
  it('maps catalog identifiers to the same reviewed panel through the shared renderer', () => {
    for (const d of audioModels) {
      const { artKey, referenceUrl } = rackArtwork(d);
      expect(referenceUrl).toBe(d.productUrl);
      expect(artKey).toBeTruthy();
      for (const alias of d.aliases ?? []) {
        expect(rackArtModel({ manufacturer: d.manufacturer, model: alias })?.model).toBe(d.model);
      }
      expect(render(d.model, 'front')).toContain('data-front="' + artKey + '"');
      expect(render(d.model, 'rear')).not.toContain('data-front=');
      expect(render(d.model + ' bracket', 'front')).not.toContain('data-front=');
    }
  });

  it('keeps Response UPCs and channel counts distinct', () => {
    for (const [model, count] of [['EA-RSP-2D-200', 2], ['842822043274', 8],
      ['842822045001', 12], ['EA-RSP-16D-100', 16]] as const) {
      expect(render(model, 'front').match(/data-channel=/g)).toHaveLength(count);
    }
    expect(rackArtModel({ sku: '842822043274', model: 'EA-RSP-12D-100' })).toBeUndefined();
  });

  it('keeps source loop outputs, subwoofers and amplified zone connectors separate', () => {
    for (const zones of [4, 6, 8]) {
      const html = render('EA-RSP-' + zones * 2 + 'D-100', 'rear');
      expect(html.match(/data-jack="rca"/g)).toHaveLength(zones * 5);
      expect(html.match(/data-speaker-block=/g)).toHaveLength(zones);
      expect(html.match(/data-jack="ethernet"/g)).toHaveLength(1);
    }
    for (const zones of [4, 8]) {
      const html = render('TS-PAMP' + zones + '-125-V2', 'rear');
      expect(html.match(/data-jack="rca"/g)).toHaveLength(2 * (zones + 1));
      expect(html.match(/data-speaker-block=/g)).toHaveLength(zones);
      expect(html).not.toContain('data-jack="ethernet"');
    }
    expect(render('TS-AMS8-V2', 'rear').match(/data-jack="rca"/g)).toHaveLength(36);
    expect(render('TS-AMS16', 'rear').match(/data-jack="rca"/g)).toHaveLength(72);
  });

  it('distinguishes matrix heights and rejects different brands or Triad generations', () => {
    expect(rackArtModel({ manufacturer: 'Triad', model: 'TS-AMS8-V2' })?.ru).toBe(1);
    expect(rackArtModel({ manufacturer: 'Triad Speakers', model: 'TS-AMS16' })?.ru).toBe(2);
    expect(rackArtModel({ manufacturer: 'Triad', model: 'TS-AMS8' })).toBeUndefined();
    expect(rackArtModel({ manufacturer: 'Other', model: 'MA4' })).toBeUndefined();
  });
});
