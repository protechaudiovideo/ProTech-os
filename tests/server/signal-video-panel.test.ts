import { expect, it } from 'vitest';
import { videoProfiles } from '@shared/signal-video';
import { videoFace } from '../../client/src/pages/rackbuilder/faces-video';

function device(brand:string, model:string) {
  const [profile] = videoProfiles({brand, model, name:'', sku:'', category:''});
  return { ...profile, id:'fixture', name:profile.label, sourceKey:model };
}

it('separates each AVPro AC-MV-41 audio bank from the multiview audio outputs',()=>{
  const unit = device('AVPro Edge','AC-MV-41');
  const profile = unit.ports;
  const targets = videoFace(unit)!.sockets;
  expect(profile.filter(p=>p.kind==='analog' && p.direction==='in')).toHaveLength(4);
  expect(profile.filter(p=>p.kind==='balanced' && p.direction==='out')).toHaveLength(5);
  expect(profile.find(p=>p.id==='optical-out')?.connector).toBe('TOSLINK');
  expect(targets.filter(t=>t.kind==='analog').map(t=>t.id)).toEqual(['audio-in','audio-in-2','audio-in-3','audio-in-4']);
  expect(targets.filter(t=>t.kind==='balanced').map(t=>t.id)).toEqual(['audio-loop-1','audio-loop-2','audio-loop-3','audio-loop-4','audio-out']);
  expect(profile.map(p=>p.id).sort()).toEqual(targets.flatMap(t=>t.id?[t.id]:[]).sort());
});

it('keeps the Binary 8x8 three-pin serial and front IR window distinct from 4x4 rear control jacks',()=>{
  for(const eight of [false,true]) {
    const unit = device('Binary',eight?'B-660-MTRX-8X8':'B-660-MTRX-4x4');
    const targets = videoFace(unit)!.sockets;
    expect(unit.ports.find(p=>p.id==='serial')?.connector).toBe(eight?'3-pin terminal':'RJ45');
    expect(targets.find(t=>t.id==='serial')?.jack).toBe(eight?'serial':'rj45');
    expect(unit.ports.find(p=>p.id==='ir-in')?.connector).toBe(eight?'IR emitter':'3.5 mm');
    expect(targets.find(t=>t.id==='ir-in')?.jack).toBe(eight?'ir-window':'ir');
    if (eight) {
      expect(unit.ports.find(p=>p.id==='ir-in')?.face).toBe('front');
      expect(videoFace({...unit,ports:unit.ports.map(p=>({...p,face:undefined}))})).toBeUndefined();
    }
    expect(targets.filter(t=>t.jack==='block5').map(t=>t.id)).toEqual(eight?['balanced-7','balanced-8']:[]);
  }
});

it('keeps Barco C-10 front USB separate from rear HDMI and avoids presuming Gen2 video',()=>{
  const unit = device('Barco','ClickShare C-10');
  const face = videoFace(unit)!;
  expect(unit.ports.map(p=>[p.id,p.face])).toEqual([['hdmi-out-1','rear'],['usb-a','front'],['usb-c','front']]);
  for (const t of face.sockets.filter(t=>t.id)) expect(t.x<face.split!).toBe(t.kind==='usb');
});

it('pairs the four OREI outputs with the matching receiver model and number',()=>{
  for (const model of ['UHD48-EX230-K','UHD44-EXB400R-K']) {
    const profiles = videoProfiles({brand:'OREI',model,name:'',sku:'',category:''});
    for (const [index,profile] of profiles.entries()) {
      const unit = {...profile,id:'fixture',name:profile.label,sourceKey:model};
      const targets = videoFace(unit)!.sockets.filter(t=>t.id);
      expect(targets.map(t=>t.id).sort()).toEqual(profile.ports.map(p=>p.id).sort());
      if (index) {
        expect(videoFace({...unit, part:index===1?'rx2':'rx1'})).toBeUndefined();
        expect(targets.find(t=>t.id==='cat-in-1')?.kind).toBe('hdmiCat');
      } else {
        expect(targets.filter(t=>t.kind==='hdmiCat').map(t=>t.id)).toEqual(['cat-out-1','cat-out-2','cat-out-3','cat-out-4']);
        expect(targets.find(t=>t.id==='serial')?.jack).toBe(model==='UHD48-EX230-K'?'serial':'db9');
      }
    }
  }
});
