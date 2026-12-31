import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { rackArtwork } from '@shared/rack-art';
import { gatewayModels } from '@shared/rack-gateway-models';
import { EquipmentArt } from '../../client/src/pages/rackbuilder/EquipmentArt';
import { gatewayArt } from '../../client/src/pages/rackbuilder/GatewayArt';

it('distinguishes UniFi rack gateways by their catalog identities and physical connection faces', () => {
  for (const [model, copper, optical, drives, fans] of [
    ['UDM-Beast', 10, 4, 2, 5], ['UDM-PRO-MAX', 9, 2, 2, 0], ['UDM-SE', 9, 2, 1, 0],
  ] as const) {
    const spec = gatewayModels.find(d => d.model === model)!;
    const key = model.toLowerCase();
    expect(spec).toMatchObject({ ru: 1, networkPorts: copper, productUrl: 'https://techspecs.ui.com/unifi/cloud-gateways/' + key });
    for (const alias of spec.aliases ?? []) {
      expect(rackArtwork({ manufacturer: 'UniFi', model: alias })).toMatchObject({ status: 'ready', artKey: key });
    }
    const device = { manufacturer: 'UniFi', model: model === 'UDM-SE' ? 'UDM-SE (180W)' : model, ru: 1 };
    const front = renderToStaticMarkup(createElement(EquipmentArt, { device, face: 'front' }));
    const rear = renderToStaticMarkup(createElement(EquipmentArt, { device, face: 'rear' }));
    expect(front).toContain('data-front="' + key + '"');
    expect(front.match(/data-jack="ethernet"/g)).toHaveLength(copper);
    expect(front.match(/data-jack="sfp"/g)).toHaveLength(optical);
    expect(front.match(/data-bay="hdd"/g)).toHaveLength(drives);
    expect(rear).toContain('data-rear="' + key + '"');
    expect(rear).toContain('data-jack="power"');
    expect(rear).toContain('data-jack="rps"');
    expect(rear.match(/data-fan=/g) ?? []).toHaveLength(fans);
    expect(rear).not.toMatch(/data-jack="(?:ethernet|sfp)"/);
    expect(front + rear).not.toMatch(/gradient|<filter|<img /i);
  }
  expect(gatewayArt({ manufacturer: 'UniFi', model: 'UDM-Pro', ru: 1 }, 'front')).toBeUndefined();
});
