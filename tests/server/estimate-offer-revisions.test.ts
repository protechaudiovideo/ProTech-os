import { it,expect } from 'vitest';
import { cleanTranscript } from '../../server/proposals/consultations/design';
import { acceptedOffer } from '../../server/proposals/consultations/design-agreement';

function decision(gap='', next='', buyer='Owner') {
  const offer='Designer: We can add an eight-port network switch in the office.';
  const raw=[offer,gap,buyer+': Please include the switch.',next].filter(Boolean).join('\n');
  const speech=cleanTranscript(raw);
  return acceptedOffer({room:'Office', cites:[1,gap ? 3 : 2]},speech,raw,offer,/^the switch$/);
}

it('does not bind a short approval to the wrong offer or a third party',()=>{
  for (const change of ['We could also use a 16-port switch.', 'A different switch would work.',
    'For the music room I prefer a different 16-port switch.',
    'Actually I would use two switches.', 'Cancel that.'])
    expect(decision('Designer: '+change),change).toBeUndefined();
  for (const buyer of ['Designer','Builder','Contractor','Electrician'])
    expect(decision('','',buyer),buyer).toBeUndefined();
});

it('withholds the earlier decision after a change in supplier, order size, model or scope',()=>{
  for (const change of ['Have the electrician supply the switch.', 'Buy two switches.', 'I have a switch on order.',
    'Scratch that and order three.', 'Use another model instead.', 'Price that separately.', 'I just changed my mind.',
    'Actually order two.', 'Please add another.', 'Our electrician supplies the switch.',
    'We will supply everything.', 'We already paid for one.', 'Please hold it for now.',
    'Order a second one in there.', 'Mark that item as optional.', 'Bill me only for installation.'])
    expect(decision('','09:21 [speaker 2] '+change),change).toBeUndefined();
});

it('keeps independent devices and references to an accessory apart',()=>{
  expect(decision('Designer: We can add an injector.','Owner: Cancel the camera.')).toBeTruthy();
  expect(decision('Designer: I can also add a radio.','Owner: Order a cable for the switch.')).toBeTruthy();
  expect(decision('','Owner: Actually order two injectors.')).toBeTruthy();
  const speech=['Tech: Add one access point in the office.', 'Tech: We could use two access points.',
    'Client: Include that access point.'];
  expect(acceptedOffer({room:'Office', cites:[1,3]},speech,speech.join('\n'),speech[0],/^that access point$/)).toBeUndefined();
});
