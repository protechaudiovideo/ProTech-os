import { expect, it } from 'vitest';
import { checkDependencies } from '../../server/proposals/consultations/estimate-dependencies';

const scope = (text: string, summary = '', scope = '') =>
  checkDependencies({ lines: [], summary, scope }, text).filter(g => g.key.startsWith('scope.'));

it.each([
  'We weren’t looking to replace our speakers.',
  "I didn't ask you to order a projector.",
  'Those are the displays we put in last year.',
  'The lock and the doorbell they put in are working.',
  'You will need to log in here in order to see the cameras.',
  'Two years from now we will need a new projector.',
  'If you were going to do a display, this would be the wall.',
  "If you're going to buy an alarm system, there are several options.",
  'Whenever we are ready to put in a projector.',
  'I need the TV remote.',
  'I need the speaker app.',
  'I need the camera app.',
  'I need the TV Wi-Fi.',
  'Add a new Apple Television to the cabinet.',
  'We need a socket for the back of the TV.',
  'The system is only going to do so much for the speakers.',
  'The receiver is going to do very little for the speakers.',
])('keeps background conversation out of the equipment order: %s', (remark) => {
  expect(scope(remark)).toEqual([]);
  const decision = 'Please supply three cameras for the lab.';
  for (const words of [remark + ' ' + decision, decision + ' ' + remark]) {
    const gaps = scope(words);
    expect(gaps).toHaveLength(1);
    expect(gaps[0]).toMatchObject({ key: 'scope.cameras', critical: true, searches: ['security camera'] });
    expect(gaps[0].question).toContain('3 or more');
  }
});

it.each([
  'Put in three cameras.',
  'Install three wireless cameras Wi-Fi.',
  'Supply one Apple Television and three cameras.',
  'We should replace three cameras in order to watch that hallway.',
  'In order to see the yard, install three cameras.',
  'We are going to do three cameras.',
  'We did not want a wired doorbell. Add three cameras.',
  "I didn't realize we need three cameras.",
  "I wasn't looking to replace my router and now I need three cameras.",
  "Order three cameras Wi-Fi enabled.",
  "We haven't yet decided the brand. We need three cameras.",
  'If we were going to do three cameras, what would that cost? We need three cameras.',
  'We need three cameras in order to see all the gates.',
  'We need to have a new router. Three cameras in total.',
  'Install three cameras for now. We may add one later.',
  'Those three cameras we put in last year need to be replaced. Install three cameras.',
  "We didn't order speakers. Add three cameras.",
  'The previous cameras were unreliable. Add three cameras.',
  'The system is new. We need three cameras and the camera app.',
])('keeps the actual device and its count open: %s', (words) => {
  expect(scope(words)[0]?.question).toContain('3 or more');
});

it('preserves a separate display ordered alongside a streaming source', () => {
  expect(scope('Order the Apple Television with a new display.')).toMatchObject([
    {key:'scope.displays', searches:['television']},
  ]);
});

it('still challenges unsupported narrative and checks other systems', () => {
  const speech = 'Two years from now I will need a new TV.';
  expect(scope(speech, 'Install a TV.')).toMatchObject([{ key: 'scope.displays', critical: true }]);
  expect(scope(speech, '', 'Install a TV.')).toMatchObject([{ key: 'scope.displays', critical: true }]);
  const gaps = checkDependencies({lines:[{ sku:'',name:'Wireless access point', quantity:3 }], summary:'', scope:''}, speech);
  expect(gaps.map(g => g.key)).toEqual(expect.arrayContaining(['network.switch','network.router']));
});
