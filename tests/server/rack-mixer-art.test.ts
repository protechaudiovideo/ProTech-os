import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { rackArtwork } from '../../shared/rack-art';
import { mixerModels } from '../../shared/rack-mixer-models';
import { EquipmentArt } from '../../client/src/pages/rackbuilder/EquipmentArt';

const draw = (model: string, face: 'front' | 'rear') => renderToStaticMarkup(createElement(EquipmentArt,
  { device: {manufacturer: null, model, ru: model.startsWith('CSMA') ? 1 : 3}, face }));

it('matches catalog mixer names and keeps dedicated audio and volume plugs off the data network', () => {
  for (const d of mixerModels) {
    const { artKey } = rackArtwork(d);
    expect(artKey).toBeTruthy();
    for (const model of d.aliases ?? []) expect(rackArtwork({...d, model}).artKey).toBe(artKey);
    for (const face of ['front', 'rear'] as const) expect(draw(d.model, face)).toContain('data-' + face + '="' + artKey + '"');
  }
  const rack = draw('X32 RACK', 'rear');
  expect(rack.match(/data-connector="in"/g)).toHaveLength(17); // Sixteen inputs and one talkback.
  expect(rack.match(/data-jack="ethernet"/g)).toHaveLength(1);
  expect(rack.match(/data-jack="aes50"/g)).toHaveLength(2);
  expect(draw('XR18', 'front').match(/data-connector="combo"/g)).toHaveLength(16);
  expect(draw('XR18', 'rear')).not.toContain('data-jack=');
  expect(draw('CSMA2120', 'front').match(/data-level=/g)).toHaveLength(10);
  expect(draw('CSMA2120', 'rear')).not.toContain('data-jack="ethernet"');
});
