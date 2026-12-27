import {describe,it,expect} from 'vitest';
import { checkDependencies } from '../../server/proposals/consultations/estimate-dependencies';
import {wiringOnly,cleanTranscript} from '../../server/proposals/consultations/design';

describe('current quote boundary', () => {
  it.each([
    'Please send the estimate just for cabling.',
    'This is a prewire only project.',
    'This is a wiring-only quote.',
    'Our first estimate is only for rough-in.',
    'The quote will be just for the wiring.',
    'My initial proposal is just prewire.',
    'We need a quote only for the rough-in.',
    'Please give us a proposal just on wiring.',
    'We will postpone the hardware order until later. Just do the pre-wiring first.',
    'Equipment, we do not need to discuss right now. We just want to get a prewire done.',
    'I don’t want to quote the equipment now. Please quote the wiring.',
    'We do not need to discuss equipment now. Just run the pre wire.',
    'Hold off on the equipment for now. Start the rough in.',
  ])('defers finished systems on a clear first order: %s', order=>{
    expect(wiringOnly(cleanTranscript(order))).toBe(true);
  });
  it.each([
    'An estimate on the wiring would help.',
    'The previous quote was just for the wiring.',
    'This was a prewire only project.',
    'This is a wiring-only quote for the garage. Supply a display downstairs.',
    'The quote is only for cabling in the den. Install a TV in the loft.',
    'The first proposal is only for wiring. Actually, include equipment on this same proposal.',
    'The quote is just for the wiring and all finished devices.',
    'I might need a quote only for the cabling.',
    'Can you send me a proposal just for wiring?',
    'He did not want an estimate just for cabling.',
    'I need a quote only for wiring in the barn. Supply our network in the office.',
    'We need a separate estimate only for wiring.',
    'Please prepare a quote only for the wiring and the equipment.',
    'Please send the estimate just for cabling. Actually add the equipment to the same quote.',
    'For the patio please send me a quote just on wiring. Supply the kitchen speakers.',
    'Hold off on the equipment for now. We need to check the other trades.',
    'Do not postpone the equipment for now. Just do the cabling first.',
    'For the den defer the hardware until later. Please finish the cabling.',
    'Do not discuss the equipment now. The electrician will finish wiring.',
    'I want the equipment. Please quote the wiring.',
    'We do not want to discuss warranty costs. Please quote the wiring.',
    'Prewire the first floor and then install the hardware.',
    'Our last installer would send a proposal just on the wiring.',
  ])('keeps mixed or unspecified scope: %s', order=>{
    expect(wiringOnly(cleanTranscript(order))).toBe(false);
  });
});


it('does not ask for equipment in a later quote, yet still catches an unsupported promise or a reopened sale', () => {
  const request = 'Install three cameras at the restaurant. The first quote is only for wiring. Put the equipment on a separate proposal later.';
  const gaps = (text: string, scope='Run the cable.') =>
    checkDependencies({scope, summary:'', lines:[]},text).filter(g => g.key === 'scope.cameras');
  expect(gaps(request)).toEqual([]);
  const oversold = gaps(request,'Supply and install three cameras.');
  expect(oversold).toMatchObject([{critical:true, searches:[]}]);
  expect(gaps(request+' Actually, include the equipment on this same quote.')).toMatchObject([
    {critical:true, searches:['security camera'], question:expect.stringContaining('3 or more')},
  ]);
});
