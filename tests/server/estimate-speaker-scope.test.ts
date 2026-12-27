import { expect, it } from 'vitest';
import { matchesSpeakerOrder } from '../../server/proposals/consultations/speaker-order';

const stock = {name:'Valley Coaxial Ceiling Speaker',sku:'Z924',manufacturer:'Valley Audio'};
it.each([
  'Make it four Z924s for the cafe.',
  'Please make that four Valley Audio Z924s in the cafe.',
  'Put four Valley Z924 speakers in the cafe where the wire comes out.',
  'The cafe is where we meet so make the four in the ceiling the upgraded Valley Z924s.',
  'In the cafe, add four Z924 speakers.',
  'Reuse the amplifier but order four Valley Audio Z924s for the cafe.',
])('binds an order to the speaker model and destination in %s',text=>{
  expect(matchesSpeakerOrder(text,stock,4,'Cafe',false)).toBe(true);
  expect(matchesSpeakerOrder(text,stock,2,'Cafe',false)).toBe(false);
  expect(matchesSpeakerOrder(text,stock,4,'Lounge',true)).toBe(false);
});
it.each([
  'Make it four Z924s for the cafe unless we can use the existing ones.',
  'Make that two Z924s and four mounts for the cafe.',
  'Order four subwoofers plus a Z924 for the cafe.',
  'Maybe install four Z924s in the cafe.',
  'Install four existing Valley Z924s in the cafe.',
  'Install four Z924s in the cafe and two in the study.',
  'Order four Z924 mounting brackets in the cafe.',
  'Order four Z924s in the west cafe.',
  'Get four Valley Z924s in the new cafe.',
  'Use four Z924s in the cafe where we have a different brand instead.',
  'Install four Z924s.',
])('holds the named order for uncertain product, count or destination in %s',text=>{
  expect(matchesSpeakerOrder(text,stock,4,'Cafe',false)).toBe(false);
});
