import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { rackArtwork } from '@shared/rack-art';
import { processorModels } from '@shared/rack-processor-models';
import { EquipmentArt } from '../../client/src/pages/rackbuilder/EquipmentArt';

const render = (model: string, face: 'front' | 'rear') => renderToStaticMarkup(createElement(EquipmentArt, {
  device: { model, manufacturer: null, ru: 1 }, face,
}));

describe('rack processors, amplifiers and recorders', () => {
  it('renders both faces of each registered chassis and resolves the exact catalog aliases', () => {
    for (const d of processorModels) {
      const { artKey } = rackArtwork(d);
      expect(artKey, d.model).toBeTruthy();
      for (const model of d.aliases ?? []) {
        expect(rackArtwork({ model, manufacturer: d.manufacturer }).artKey, model).toBe(artKey);
      }
      expect(render(d.model, 'front')).toContain('data-front="' + artKey + '"');
      expect(render(d.model, 'rear')).toContain('data-rear="' + artKey + '"');
    }
  });

  it('distinguishes the Dante ports and the extra recorder uplink', () => {
    const ports = (model: string) => render(model, 'rear').match(/data-jack="ethernet"/g)?.length;
    expect(ports('ESP-880A')).toBe(1);
    expect(ports('MP-M80')).toBe(1);
    expect(ports('CS168')).toBe(1);
    expect(ports('CS168D')).toBe(3);
    expect(ports('CS354')).toBe(1);
    expect(ports('NVR-EG08POE-1U4K1')).toBe(9);
    expect(ports('NVR-MX08POE-1U16MP1-10TB')).toBe(9);
  });

  it('leaves bundles, unconfirmed models and separate rack kits distinct from controllers', () => {
    for (const model of ['C4-CORE-LITE-V-BL', 'C4-CORE-LITE-TS-V-BL', 'Single Room Bundle with CORE Lite + Halo',
      '32 Channel NVR w/ 16 PoE - 8TB', 'NVR-MX08POE-1U16MP1-16TB', 'ESP-880AD', 'CORE 8 FLEX bracket']) {
      expect(rackArtwork({ model }).artKey, model).toBeNull();
    }
    expect(render('C4-CORE1-RMK', 'front')).not.toContain('data-mark="control4"');
  });
});
