import {expect,it} from 'vitest';
import {storeOrderPage} from '../../../server/protrack/store-order';
const from = 'Ubiquiti Store <store@ui.com>';
const auth = 'mx.google.com; dmarc=pass header.from=ui.com';
const url = 'https://store.ui.com/us/en/order/01234567-89ab-4cde-a012-345678901234/status?customerId=12345678-1234-4321-9012-123456789abc';
it('opens only the exact authenticated order and strips tracking wrappers',()=>{
  const wrapped = 'https://example.r.us-west-2.awstrack.me/L0/'+encodeURIComponent(url).replace('%3A',':')+'/1/demo';
  expect(storeOrderPage(from,auth,'<a href="'+wrapped+'">Store</a>'+url)).toBe(url);
  expect(storeOrderPage(from,'',url)).toBeUndefined();
  expect(storeOrderPage(from,auth,url.replace('ui.com','ui.com.evil.test'))).toBeUndefined();
  expect(storeOrderPage(from,auth,url+' '+url.replace('01234567','76543210'))).toBeUndefined();
  expect(storeOrderPage('someone@else.test',auth,url)).toBeUndefined();
});
