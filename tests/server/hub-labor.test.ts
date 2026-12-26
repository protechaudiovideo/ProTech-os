import { expect, it } from 'vitest';
import { hubProgramming, type HubItem } from '@shared/proposals/hub-labor';

function item(name: string, quantity = 1, changes: Partial<HubItem> = {}): HubItem {
  return { id: name, name, manufacturer: '', model: '', sku: '', category: '', system: '', quantity,
    kind: 'equipment', optional: false, selected: true, ...changes };
}

const gateway = item('UniFi Dream Machine Pro', 1, { id:'u', system:'Network' });
const core = item('Control4 CORE 3 Controller', 1, { id:'c', system:'Network' });
const ra = item('Lutron RadioRA 3 Processor', 1, { id:'l' });
const caseta = item('Lutron Caséta Smart Bridge Pro', 1, { id:'b' });
const aps = (qty: number) => item('Wi-Fi access point', qty, {sku:'U7-PRO', manufacturer:'Ubiquiti'});
const remotes = (qty: number) => item('Control4 Halo Touch Remote',qty);
const lights = (qty: number) => item('Lutron RadioRA 3 Sunnata Switch',qty);
const amount = (...lines: HubItem[]) => Object.fromEntries(hubProgramming(lines));

it('does not bill the setup already carried on the product', () => {
  expect(amount(gateway, core, ra, aps(3), remotes(2), lights(24))).toEqual({});
  expect(amount(aps(8), remotes(4), lights(34))).toEqual({});
});

it('counts the devices managed by each controller across rooms and imported system labels', () => {
  expect(amount(
    gateway, core, ra, aps(3), item('UniFi camera', 2, {system:'Security'}), item('UniFi Switch Flex'),
    remotes(2), item('In-wall display',2,{sku:'C4-T5IW8-WH'}), lights(24),
    item('Lutron RadioRA 3 Sunnata keypad',2),
  )).toEqual({ u:30, c:60, l:10 });
});

it('counts clearly assigned integrations and client equipment being connected but no generic AV gear', () => {
  expect(amount(core, remotes(2), item('Receiver',2,{system:'Control4', clientSupplied:true}),
    item('Control4 Zigbee Input and Output Module',1,{sku:'C4-Z2IO'}),
    item('TV',8,{system:'Video'}), item('Wall speakers',12), item('Denon receiver',1))).toEqual({c:30});
});

it('does not double count companions, software, material, stock or accessory names that resemble devices', () => {
  expect(amount(core, gateway, ra, remotes(2), aps(3), lights(24),
    item('Control4 Ring Video Driver'), item('Control4 CORE 3 Rack Kit'), item('Control4 Halo Touch Remote Case'),
    item('UniFi Camera Junction Box'), item('UniFi Switch Flex Utility'), item('UniFi U7 wall bracket'),
    item('UniFi Access Cards',10), item('UniFi camera',2,{sku:'UACC-Camera-JB-W'}),
    item('Lutron Sunnata Companion Dimmer',4), item('Lutron Shade Cable',2), item('Lutron Pico Wall Bracket'),
    item('Cat6 cable',15), item('Spare UniFi access point'), item('UniFi U6+',10,{description:'Supply only'}),
    item('UniFi camera',2,{kind:'labor'}), item('Control4 remote',2,{kind:'allowance'}),
    item('Lutron Sunnata dimmer',3,{system:'Delivery only'}), item('Araknis access point',15,{system:'Network'}),
  )).toEqual({});
});

it('uses the selected options and excludes unselected hubs or zeroed hub labor', () => {
  const option = {optional:true,selected:false};
  expect(amount(gateway, aps(3), {...remotes(3), ...option}, core, {...ra, ...option}, lights(50),
    {...aps(8), ...option})).toEqual({});
  expect(amount({...gateway, laborHours:0}, aps(9))).toEqual({});
  expect(amount({...gateway,optional:true}, {...aps(4),optional:true})).toEqual({u:10});
});

it('separates Caséta and RadioRA and avoids guessing which uses a shared remote', () => {
  const dimmers = item('Lutron Caseta Diva Smart Dimmer',6);
  const pico = item('Lutron Pico Paddle Remote',2);
  expect(amount(caseta,dimmers,pico,lights(40))).toEqual({b:10});
  expect(amount(ra,lights(24),pico,dimmers)).toEqual({l:10});
  expect(amount(caseta,ra,dimmers,lights(24),pico)).toEqual({});
  expect(amount(caseta,ra,{...dimmers,quantity:7},lights(27),pico)).toEqual({b:5,l:15});
});

it('allocates the total once, independent of hub quantity, input order, or fixed line position', () => {
  const other = item('UDM-SE',1,{id:'v'});
  expect(amount({...gateway, quantity:2}, aps(8))).toEqual({u:20});
  expect(amount(gateway, other, aps(8))).toEqual({u:20});
  expect(amount(other, aps(8), gateway)).toEqual({u:20});
  expect(Object.fromEntries(hubProgramming([gateway,other,aps(8)], l=>l.id!=='u'))).toEqual({v:20});
  expect(hubProgramming([gateway,other,aps(8)], ()=>false).size).toBe(0);
});

it('caps the provisional allowance at extreme counts without extrapolating fractional devices', () => {
  expect(amount(core, gateway, ra, remotes(200), aps(200), lights(500))).toEqual({c:480, u:360, l:120});
  expect(amount(core, gateway, ra, remotes(4.5), aps(-8), lights(NaN))).toEqual({});
});

it('recognizes approved catalog identifiers without inferring ownership from a cable note', () => {
  const blank = item('Outdoor access point', 4, {sku:'U7-PRO', description:'Wiring by others.'});
  expect(amount(gateway,blank)).toEqual({u:10});
  expect(amount(gateway,{...blank,description:'Installation by others.'})).toEqual({});
  expect(amount(item('Radio RA 3 Processor',1,{id:'l'}),lights(26))).toEqual({l:10});
});
