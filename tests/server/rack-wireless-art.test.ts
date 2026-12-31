import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { EquipmentArt } from '../../client/src/pages/rackbuilder/EquipmentArt';
import { rackArtModel, rackArtwork } from '../../shared/rack-art';
import { wirelessModels } from '../../shared/rack-wireless-models';

function draw(model: string, face: 'front' | 'rear') {
  return renderToStaticMarkup(createElement(EquipmentArt, { device: { model, manufacturer: 'Shure', ru: 1 }, face }));
}

describe('Shure receiver kits', () => {
  it('matches complete kit identifiers and keeps the tabletop receiver off the rails', () => {
    for (const kit of wirelessModels) {
      const key = rackArtwork(kit).artKey;
      expect(key).toBeTruthy();
      for (const alias of kit.aliases ?? []) expect(rackArtModel({ name: alias })).toBe(kit);
      expect(draw(kit.model, 'front')).toContain('data-front="' + key + '"');
      expect(draw(kit.model, 'rear')).toContain('data-rear="' + key + '"');
    }
    expect(rackArtModel({ model: 'BLX14/SM31-H11' })?.ru).toBeNull();
    expect(rackArtModel({ model: 'SLXD24D/B58-G57' })).toBeUndefined();
    expect(rackArtModel({ model: 'BLX24/SM58-H10' })).toBeUndefined();
    expect(rackArtModel({ model: 'SM58S' })).toBeUndefined();
  });

  it.each([
    ['BLX14/SM31-H11', 'BLX4', 1, 0, 0],
    ['BLX24R/SM58-H10', 'BLX4R', 1, 2, 0],
    ['SLXD24/B58-H55', 'SLXD4', 1, 2, 1],
    ['SLXD14D-H55', 'SLXD4D', 2, 2, 1],
    ['SLXD24D/SM58', 'SLXD4D', 2, 2, 1],
    ['SLXD24D+/B58-G57', 'SLXD4D+', 2, 2, 1],
  ] as const)('maps %s to the receiver and physical connectors', (kit, receiver, outputs, antennas, network) => {
    const rear = draw(kit, 'rear');
    expect(rear).toContain('data-receiver="' + receiver + '"');
    expect(rear.match(/data-jack="xlr"/g) ?? []).toHaveLength(outputs);
    expect(rear.match(/data-jack="bnc"/g) ?? []).toHaveLength(antennas);
    expect(rear.match(/data-jack="ethernet"/g) ?? []).toHaveLength(network);
  });
});
