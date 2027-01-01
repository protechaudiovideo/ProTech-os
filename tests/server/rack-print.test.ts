import { PDFDocument, PDFName } from 'pdf-lib';
import { PDFParse } from 'pdf-parse';
import { expect, it } from 'vitest';
import { rackChecks, rackTotals, type DeviceSpec, type RackDoc } from '@shared/rackbuilder-rules';
import { planWiring } from '@shared/rack-wiring';
import { planSignals } from '../../server/rackbuilder/lib/signals';
import { renderRackPdf, type PrintInput } from '../../server/rackbuilder/lib/print';
import { printArt } from '../../server/rackbuilder/lib/print-art';
import { outlinePanelLabels } from '../../server/rackbuilder/lib/print-lettering';

function sample(): PrintInput {
  const doc: RackDoc = {version:1, rack:{id:'one',name:'Studio',type:'floor',heightU:18,depthIn:24}, devices:[]};
  const specs = new Map<string, DeviceSpec>();
  function add(id:string, manufacturer:string, model:string, uBottom:number, ru=1) {
    specs.set(id,{id,manufacturer,model,ru,category:null,depthIn:14,weightLb:3,watts:10,
      width:'full',btuOverride:null,poeDrawW:null,poeBudgetW:null,networkPorts:null,outletCount:null});
    doc.devices.push({id,modelId:id,name:model,uBottom,sourceKey:id});
  }
  add('sw','Araknis','AN-210-SW-R-16-POE',18);
  add('core','Control4','CORE 3',16);
  add('multi','Sonos','Amp Multi',13,2);
  add('apple','Apple','MN893LL/A',11);
  add('avr','Denon','AVR-X2800H',5,4);
  add('power','WattBox','WB-800-IPVM-12',2,2);
  doc.devices.at(-1)!.face='rear';
  const wiring=planWiring(doc,specs,[]);
  const sw = wiring.panels.find(p=>p.deviceId==='sw')!;
  sw.sfp=2;
  sw.sfpSockets=[{number:17,medium:'sfp',sourceKey:'router',label:'Gateway uplink',note:'Confirm matching optics.'},
    {number:18,medium:'sfp',label:'Spare'}];
  const end = (unit:string,port:string)=>({unit,port});
  wiring.networkSkips=[{sourceKey:'wifi',label:'Patio player',reason:'Do not patch - Wi-Fi only'}];
  wiring.network={
    devices:[{
      key:'router',name:'Araknis router',
      profile:{model:'Router',source:'',face:'rear',ports:[
        {id:'up',label:'WAN',role:'wan',media:'copper'},{id:'down',label:'LAN 1',role:'lan',media:'fiber'}]},
    },{
      key:'modem',name:'Cable modem',
      profile:{model:'Modem',source:'',face:'rear',modem:true,ports:[
        {id:'ethernet',label:'Ethernet',role:'network',media:'copper'}]},
    }],
    links:[{a:end('modem','ethernet'),b:end('router','up')},{a:end('router','down'),b:end(sw.sourceKey,'socket-17')}],
  };
  wiring.signals=planSignals(doc.devices,specs,[]);
  const unit=(key:string)=>wiring.signals!.units.find(u=>u.placementId===key)!;
  wiring.signals.links=[{from:end(unit('apple').id,'hdmi-out-1'),to:end(unit('avr').id,
    unit('avr').ports.find(p=>p.direction==='in' && p.kind==='hdmi')!.id),label:'Media to receiver'}];
  return {doc,wiring,specs:Array.from(specs.values(),s=>({...s,missing:false})) as PrintInput['specs'],
    totals:rackTotals(doc,specs,wiring),checks:rackChecks(doc,specs),clientName:'Example',job:null,
    printedAt:new Date('2026-09-30'),locked:null,version:3,copy:'illustrated',prices:new Map([['sw',999]]),
    qrUrl:'https://example.invalid/racks/one'};
}

async function text(data:Uint8Array) {
  const parser = new PDFParse({data:Buffer.from(data),isEvalSupported:false} as any);
  try {return (await parser.getText()).text;} finally {await parser.destroy();}
}

it('prints the actual front and rear, both ends of each cable and port maps without prices or surprise QR labels',async()=>{
  const input=sample();
  const bytes=await renderRackPdf(input);
  const pdf=await PDFDocument.load(bytes);
  const images=pdf.getPages().map(page=>page.node.Resources()?.lookup(PDFName.of('XObject'))?.toString().match(/\b\d+ 0 R/g)?.length??0);
  // Header logo is optional. Rear must include the backs of front-facing gear.
  expect(images[0]).toBeGreaterThanOrEqual(5);
  expect(images[1]).toBeGreaterThanOrEqual(6);
  const result=await text(bytes);
  expect(result).toContain('Illustrated copy');
  expect(result).toContain('Rack elevation - rear');
  expect(result).toContain('Equipment connections');
  expect(result).toContain('Outlet 12');
  expect(result).toContain('SFP 17');
  expect(result).toContain('SFP 18');
  expect(result).toContain('Confirm matching optics.');
  expect(result).toContain('Araknis router · LAN 1');
  expect(result).toContain('Cable modem · Ethernet');
  expect(result).toContain('Araknis router · WAN');
  expect(result).toContain('Do not patch - Wi-Fi only');
  expect(result).toContain('Output 8');
  expect(result).toContain('HDMI in 1');
  expect(result).toContain('Apple TV 4K · HDMI out');
  expect(result).not.toMatch(/Avery|Labels:|\$999/);
});

it('falls back to the saved numbers for stale snapshots with mismatched physical counts',async()=>{
  const panels=sample().wiring!.panels;
  const art=printArt(await PDFDocument.create());
  expect((await art.panels(panels)).size).toBe(2);
  expect((await art.panels(panels.map(p=>({...p,sockets:p.sockets.slice(1)})))).size).toBe(0);
});

it('respects explicit label choices and keeps prices limited to the office copy',async()=>{
  const input=sample();
  const tech=await text(await renderRackPdf({...input,copy:'technician',labels:false}));
  const office=await text(await renderRackPdf({...input,copy:'office',labels:true}));
  expect(tech).not.toMatch(/Avery|\$999/);
  expect(office).toContain('Avery 5160');
  expect(office).toContain('$999.00');
});

it('prints equipment lettering without any fonts installed on the host', async () => {
  const render = (label:string) => outlinePanelLabels(
    '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="40" viewBox="0 0 240 40">' +
    '<g fill="#fff" transform="translate(10 2)" font-size="10" text-anchor="middle">' +
    '<text x="100" y="12" textLength="60">' + label + ' <tspan fill="#029ad4">1</tspan></text></g></svg>');
  const ir = await render('IR');
  expect(ir).not.toMatch(/<text|<tspan|NaN|Infinity/);
  expect(ir).toContain('viewBox="0 0 240 40"');
  expect(ir).toContain('translate(10 2)');
  expect(ir).toContain('translate(70 12)');
  expect(ir).toContain('fill="#029ad4"');
  expect(ir.match(/<path /g)).toHaveLength(3);
  // Distinct letters must survive conversion, including two runs of equal length.
  expect(ir.match(/ d="[^"]+"/g)).not.toEqual((await render('IN')).match(/ d="[^"]+"/g));
  expect(await render('AV &amp; IR')).not.toContain('&amp;');
});
