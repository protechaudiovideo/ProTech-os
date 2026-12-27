import { it, expect } from 'vitest';
import { checkDependencies, reducedCoverage } from '../../server/proposals/consultations/estimate-dependencies';

const review = (speech: string, devices: string[], summary = '', scope = '') =>
  checkDependencies({ lines: devices.map(name => ({ name, quantity: 1, sku:'' })), summary, scope }, speech);
const ring = ['Ring Alarm Contact Sensor', 'Ring Glass Break Sensor'];
const pros = ['ProSeries glass break sensor', 'Resideo ProSeries wireless panel'];
const home = 'Our ProSeries alarm is staying and the existing panel already reports over cellular and Wi-Fi.';

it('checks retained controller compatibility without a new product search', () => {
  for (const words of ['Our existing Ring alarm base and both keypads work fine.', 'Keep our Ring base station.']) {
    const gaps = review(words + ' Fit a Ring glass break sensor in the hall.', ring);
    expect(gaps.flatMap(g => g.searches)).toEqual([]);
    expect(gaps).toContainEqual(expect.objectContaining({ key:'security.retained', critical:false }));
  }
});

it('requires actual radio evidence and preserves an unsupported promise of new equipment', () => {
  const continuation = 'Retain the working security panel and enroll new zones.';
  const known = review(home + ' Add the wireless panel by the entry.', pros, continuation);
  expect(known.flatMap(g => g.searches)).toEqual([]);
  expect(known.some(g => g.key === 'scope.alarm system')).toBe(false);
  const linked = 'Our ProSeries panel reports over Wi-Fi and LTE.';
  expect(review(linked, pros).flatMap(g => g.searches)).toEqual([]);
  expect(review(linked + ' Supply a new LTE communicator.', pros).map(g => g.key)).toContain('security.cellular');
  const unknown = review('Keep our existing ProSeries alarm. The office has Wi-Fi.', pros);
  expect(unknown.map(g => g.key)).toEqual(expect.arrayContaining(['security.wifi','security.cellular']));
  expect(review(home,pros,continuation,'Install a new alarm panel.').map(g => g.key)).toContain('scope.alarm system');
  expect(review(home + ' Install a new Wi-Fi module.',pros).map(g => g.key)).toContain('security.wifi');
});

it('does not presume the controller is retained when uncertain, being replaced or incompatible', () => {
  for (const text of [
    'The existing Ring alarm base might work.',
    'Keep our Ring base station?',
    'Order us a Ring alarm base that works.',
    'Keep our Ring base station cover.',
    'The Ring alarm base will work if we buy one.',
    'The Ring alarm base is not working.',
    'Keep our Ring base station. Actually supply a second base station.',
    'Keep our Ring base station. Actually swap it out.',
    'Keep our Ring base station. Include another alarm panel.',
    'Our Ring base station works. Actually replace the alarm panel.',
    'Keep our Ring base station. That controller has failed.',
    'Keep the existing Ring camera and existing baseboards.',
    'Keep the existing ProSeries alarm.',
  ]) expect(review(text, ring).map(g=>g.key),text).toContain('security.panel');
  expect(review(home + ' Actually install a new alarm panel.',pros).map(g=>g.key)).toContain('security.panel');
  expect(review('Keep our ProSeries alarm sensors.',pros).map(g=>g.key)).toContain('security.panel');
  expect(review('Keep our ProSeries alarm. The office control panel reports over Wi-Fi.',pros).map(g=>g.key)).toContain('security.wifi');
  expect(review(home, [...pros,...ring]).map(g=>g.key)).toContain('security.panel');
});

it('does not count driver software as a projector purchase or as hardware coverage', () => {
  const driver = 'Universal projector driver';
  const gaps = (text:string) => review(text,[driver],'Set up the projector driver.');
  for (const text of ['Keep the laser projector but include a projector driver.', 'Quote a control driver for the projector.', 'Get a driver for the Epson projector.'])
    expect(gaps(text).map(g=>g.key),text).not.toContain('scope.projectors');
  for (const text of ['Include one projector and a driver.', 'Include a projector driver. Add a projector downstairs.'])
    expect(gaps(text).map(g=>g.key),text).toContain('scope.projectors');
  expect(review('Include a projector.', ['Driver for a projector']).map(g=>g.key)).toContain('scope.projectors');
  const line = (name:string) => ({name,sku:'',quantity:1});
  expect(reducedCoverage([line('Laser projector')],[line(driver)])).toEqual(['projectors (1 → 0)']);
});
