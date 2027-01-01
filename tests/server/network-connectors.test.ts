import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { NetworkConnectors, networkRegions } from '../../client/src/pages/rackbuilder/NetworkConnectors';
import { networkConnectors, networkTerminalProfile, type NetworkProfile } from '@shared/network-connectors';
import { rackModels } from '@shared/rack-art';

const get = (model: string, brand?: string) => networkConnectors({ model, brand })!;
const ids = (p: NetworkProfile) => p.ports.map(port => port.id);
const draw = (profile: NetworkProfile) => renderToStaticMarkup(createElement(NetworkConnectors, {
  profile, selected:profile.ports[0].id, disabled:true, onSelect:()=>{},
}));

describe('Model-specific cable endpoints', () => {
  it('separates the Araknis dedicated LAN and WAN from the single shared combo', () => {
    const single = get('AN-220-RT');
    expect(single.face).toBe('rear');
    expect(ids(single)).toEqual(['lan-1','wan-1']);
    expect(single.ports.map(p=>p.speed)).toEqual([2500,2500]);
    expect(networkRegions(single)[0].targets.map(t=>t[0])).toEqual(['lan-1','wan-1']);
    const dual = get('Araknis 520 Router');
    expect(dual.ports.filter(p=>p.combo).map(p=>[p.combo,p.media,p.speed]))
      .toEqual([['lan-2','fiber',1000],['lan-2','copper',1000]]);
    expect(dual.ports.filter(p=>!p.combo && p.role==='lan')).toHaveLength(1);
  });

  it('uses the printed Dream Machine front positions and keeps WAN cages off the LAN', () => {
    for (const model of ['UDM-Pro','Dream Machine Special Edition','UDM-PRO-MAX']) {
      const p = get(model);
      expect(p.face).toBe('front');
      expect(p.ports).toHaveLength(11);
      expect(p.ports.filter(p=>p.role==='wan').map(p=>p.number)).toEqual([9,10]);
      expect(p.ports[8].speed).toBe(model==='UDM-Pro'?1000:2500);
      expect(p.ports[10]).toMatchObject({id:'lan-11',format:'sfp+',speed:10000});
      const [one,two,three] = networkRegions(p)[0].targets;
      expect(two[1]).toBe(one[1]);
      expect(two[2]).toBeGreaterThan(one[2]);
      expect(three[1]).toBeGreaterThan(one[1]);
    }
    const beast = get('UDM-Beast');
    expect(beast.ports).toHaveLength(14);
    expect(beast.ports.filter(p=>p.role==='wan').map(p=>p.number)).toEqual([10,13]);
    expect(beast.ports[13]).toMatchObject({id:'lan-14',format:'sfp28'});
    expect(get('PoE Gateway','eero').ports.filter(p=>p.speed===10000)).toHaveLength(2);
  });

  it('preserves the reversed WattBox control banks and distinguishes dedicated patch leads from Ethernet', () => {
    const twelve = get('WB-800-IPVM-12');
    const six = get('WB-800-IPVM-6');
    expect(ids(twelve)).toEqual(['ups-1','accessory-1','network-1']);
    expect(ids(six)).toEqual([...ids(twelve)].reverse());
    for (const p of [twelve,six]) {
      expect(p.ports.map(j=>j.media==='copper'?j.role:'control').filter(t=>t!=='control')).toEqual(['network']);
      const targets = networkRegions(p)[0].targets;
      expect(targets.map(t=>t[0])).toEqual(ids(p));
      expect(targets[0][1]).toBeLessThan(targets[2][1]);
    }
    expect(get('WB-800-FP').ports.filter(x=>!x.reference).map(p=>p.id)).toEqual(['pdu-1','pdu-2','pdu-3']);
    expect(get('WB-OVRC-UPS-1100-1').ports).toMatchObject([{ id:'interface-1', role:'ups', media:'serial' }]);
    expect(get('WB-100-RSW-8')).toBeUndefined();
  });

  it('exposes one management port on power units without treating bypass or surge protection as management', () => {
    for (const model of ['UPS-2U-US','UPS-Tower-US','USP-PDU-Pro']) {
      const p = get(model);
      expect(p.ports.filter(j=>!j.reference)).toMatchObject([{ role:'network',speed:100 }]);
      expect(p.ports.filter(j=>j.role==='bypass').every(j=>j.reference)).toBe(true);
    }
    expect(networkRegions(get('USP-PDU-Pro')).map(r=>r.face)).toEqual(['front','rear']);
  });

  it('identifies provider modems, front vs rear NVR ports, and recorder-only camera sockets', () => {
    for (const model of ['UCI','S33']) {
      const modem = get(model);
      expect(modem.modem).toBe(true);
      expect(modem.ports.find(p=>p.role==='coax')).toMatchObject({ face:'rear',reference:true });
    }
    expect(get('UCI').face).toBe('front');
    expect(get('UNVR').face).toBe('rear');
    expect(get('UNVR-Pro').face).toBe('front');
    expect(get('UNVR-G2').ports.map(p=>p.speed)).toEqual([2500,10000]);
    for (const model of ['LUM-221-NVR-8CH-4T','NVR-EG08POE-1U4K1','UNVR-Instant']) {
      const p = get(model);
      expect(p.ports.filter(j=>!j.reference)).toHaveLength(1);
      expect(p.ports.filter(j=>j.reference)).toHaveLength(model==='UNVR-Instant'?6:8);
    }
  });

  it('does not promote signal, accessory or incomplete snapshot connections into Ethernet', () => {
    expect(get('B-660-MTRX-4x4').ports).toHaveLength(1);
    expect(get('XR18').face).toBe('front');
    expect(get('IP2IR')).toMatchObject({ face:'front', ports:[{ id:'network-1' }] });
    expect(get('IP2IR').ports[0].speed).toBeUndefined();
    expect(get('C4-CORE3').ports.map(p=>p.label)).toEqual(['ENET / PoE+ in','ENET out']);
    expect(get('Amp','Sonos').ports).toHaveLength(2);
    expect(get('Amp Multi','Sonos').ports).toHaveLength(1);
    expect(get('Amp Multi Rack Mount','Sonos')).toBeUndefined();
    expect(get('AN-220-RT rack kit')).toBeUndefined();
    expect(get('UDM-Pro','Araknis')).toBeUndefined();
    expect(get('WB-800-IPVM-12B')).toBeUndefined();
    expect(get('B-540-EXT-70-SLIM')).toBeUndefined();
    const old = get('UDM-Pro');
    old.ports.pop();
    expect(draw(old)).toContain('positions unverified');
    const stale = get('AN-220-RT');
    expect(networkRegions({...stale,source:''})).toEqual([]);
    expect(networkRegions({...stale,positionUnknown:true})).toEqual([]);
    stale.ports[1].role = 'lan';
    expect(networkRegions(stale)).toEqual([]);
    const c4 = get('C4-CORE1');
    const unit = { ...networkTerminalProfile('CORE 1')!, id:'1',name:'Controller',sourceKey:'one' };
    expect(networkRegions(c4,unit)).toHaveLength(1);
    expect(networkRegions(c4,{ ...unit,ports:[] })).toEqual([]);
    expect(networkRegions(c4,{ ...unit,label:'Another controller' })).toEqual([]);
  });

  it('renders one accessible target per reviewed jack, in bounds with disjoint tap areas', () => {
    const profiles = rackModels.flatMap(d=>networkConnectors(d) ?? []);
    expect(profiles.length).toBeGreaterThan(110);
    for (const p of profiles) {
      expect(p.source,p.model).toMatch(/^https:\/\//);
      expect(new Set(ids(p)).size,p.model).toBe(p.ports.length);
      const html = draw(p);
      if (p.positionUnknown) {
        expect(html).toContain('positions unverified');
        expect(html).not.toContain('<button');
        continue;
      }
      expect(html.match(/<button /g)?.length,p.model).toBe(p.ports.length);
      expect(html.match(/aria-pressed="true"/g)?.length,p.model).toBe(1);
      expect(html.match(/disabled=""/g)?.length,p.model).toBe(p.ports.length);
      expect(html).not.toMatch(/NaN|Infinity/);
      for (const {crop:[left,top,width,height],targets} of networkRegions(p)) {
        for (const [i,[id,x,y,,w=38,h=36]] of targets.entries()) {
          const name = p.model+' '+id;
          expect(html).toContain('data-testid="network-face-'+id+'"');
          expect(x-w/2,name).toBeGreaterThanOrEqual(left);
          expect(x+w/2,name).toBeLessThanOrEqual(left+width);
          expect(y-h/2,name).toBeGreaterThanOrEqual(top);
          expect(y+h/2,name).toBeLessThanOrEqual(top+height);
          for (const [other,xx,yy,,ww=38,hh=36] of targets.slice(i+1)) {
            expect(Math.abs(x-xx)>=(ww+w)/2 || Math.abs(y-yy)>=(hh+h)/2,name+' '+other).toBe(true);
          }
        }
      }
    }
  });
});
