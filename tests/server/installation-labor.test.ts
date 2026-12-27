import { describe, expect, it } from 'vitest';
import type { EstimateHistory } from '@shared/estimating';
import type { DraftLine, DraftPlan, PrewireRoute } from '@shared/schema/consultations';
import { estimateLabor, installationWork, wiringDemand } from '../../server/proposals/consultations/estimate-labor';
import { installationLabor } from '../../server/proposals/consultations/installation-labor';

const history: EstimateHistory = { eligible: 0, matches: [], notes: [], adjustments: [], accessories: [] };
function line(name: string, laborHoursPerUnit = 1, room = 'Library'): DraftLine {
  return {
    name,
    key: name + room,
    sku: name,
    productId: name,
    room,
    laborHoursPerUnit,
    quantity: 1,
    source: 'catalog',
    category: '',
    system: '',
    manufacturer: '',
    model: '',
    note: '',
    imageUrl: '',
    priceCents: 1000,
    costCents: 600,
    msrpCents: null,
    taxable: true,
  };
}
function quote(...lines: DraftLine[]): DraftPlan {
  return {
    lines,
    rooms: lines.map((l) => l.room),
    title: '',
    summary: '',
    scope: '',
    assumptions: [],
    labor: [],
    openQuestions: [],
    finished: true,
  };
}
const route: PrewireRoute = {
  room: 'Library',
  endpoint: 'data',
  locations: 1,
  cablesPerLocation: 1,
  path: '',
  status: 'new',
  access: 'open',
  transition: false,
  cuts: false,
  evidence: 'Pull one Cat 6 cable.',
};
const keys = (p: DraftPlan) => p.labor.map((l) => l.key);

describe('agreed service work separate from catalog installation', () => {
  const project = 'Back up the existing project before editing it.';
  const source = 'We will back up the existing project first.';
  const moving = 'Protect and move the existing TV downstairs.';
  const remote = () => line('Control4 universal remote', 0.25);

  it('uses the original scope after catalog compilation and never exposes the raw consultation', () => {
    const p = quote(remote());
    p.scope = 'Install the listed controls.';
    const text = '[00:03:44] Installer: ' + source + ' Private identifying note here.';
    const tasks = estimateLabor(p, history, text, project);
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({ hours: 0.5, credit: 0 });
    expect(tasks[0].basis).toContain('Provisional');
    expect(keys(p)).toEqual(['task-backup']);
    expect(p.lines[0].laborHoursPerUnit).toBe(0.25);
    expect(p.finished).toBe(false);
    expect(JSON.stringify([tasks, p])).not.toContain('Private identifying');
    const previous = structuredClone(p);
    expect(estimateLabor(p, history, text, project)).toEqual(tasks);
    expect(p).toEqual(previous);
    expect(estimateLabor(p, history, text + ' Skip the backup.', project)).toEqual([]);
    expect(keys(p)).toEqual([]);
  });

  it.each([
    '',
    'There is already a battery backup.',
    'What does it cost to back up the existing project?',
    'At the previous house we would back up the project.',
    'We could back up the project later.',
    'Do not back up the project.',
    'The owner will back up the project.',
    'Back up the project. Actually, leave out the backup.',
    'Back up the project. The builder will handle the backup.',
    'If we get a new project we might back up the project.',
    'We discussed a way to back up the project.',
    'Back up the project. Actually skip that.',
    'Back up the project. Leave the backup for next phase.',
    'We may back up the project.',
    'At the last house we had to back up the project.',
  ])('does not charge from an extraction alone or a withdrawn or tentative mention in "%s"', (spoken) => {
    expect(installationLabor(quote(remote()), spoken, project)).toEqual([]);
  });
  it('requires the scope, the relevant retained work and an active system', () => {
    expect(installationLabor(quote(remote()), source, 'Pair a new remote.')).toEqual([]);
    expect(installationLabor(quote(line('Camera')), source, project)).toEqual([]);
    expect(installationLabor(quote(remote()), source, 'Back up the project only if the client approves.')).toEqual([]);
    expect(installationLabor(quote(remote()), source, 'Do not back up the project.')).toEqual([]);
  });

  it('isolates takeover, backup, controls and a retained rack map from device pairing and a new rack build', () => {
    const p = quote(remote());
    const scope =
      'Confirm the dealer transfer. ' + project + ' Trace the existing rack connections. Remove the old source.';
    const spoken =
      'We want to take over the system. ' + source + ' Please trace the existing rack. Remove the old source.';
    estimateLabor(p, history, spoken, scope);
    expect(keys(p)).toEqual(['task-transfer', 'task-backup', 'task-rack-map', 'task-controls']);
    expect(p.labor.map((l) => l.description).join(' ')).not.toMatch(/reset|recovery|monitoring|assembly/i);
    p.lines.push(line('Rolling equipment rack', 2));
    estimateLabor(p, history, spoken + ' Cancel the dealer transfer.', scope);
    expect(keys(p)).toEqual(['task-backup', 'task-controls']);
  });

  it('only covers the unpriced remainder of explicitly itemized service or manual labor', () => {
    const p = quote(remote());
    p.labor = [{ key: 'manual', description: 'Project backup', room: '', note: '', hours: 0.25 }];
    expect(estimateLabor(p, history, source, project)[0]).toMatchObject({ hours: 0.25, credit: 0.25 });
    expect(keys(p)).toEqual(['manual', 'task-backup']);
    p.lines.push(line('Project backup service', 0.25));
    expect(estimateLabor(p, history, source, project)[0]).toMatchObject({ hours: 0, credit: 0.5 });
    expect(keys(p)).toEqual(['manual']);
    p.labor[0].description = 'Complete work on all existing equipment';
    expect(estimateLabor(p, history, source, project)[0].hours).toBe(0);
    expect(keys(p)).toEqual(['manual']);
    expect(p.openQuestions.join(' ')).toContain('Reconcile existing standalone');
  });

  it('holds a lump sum that covers multiple services without counting the same credit twice', () => {
    const p = quote(remote());
    p.labor = [
      { key: 'prior', description: 'Control system takeover and project backup', note: '', room: '', hours: 1 },
    ];
    const tasks = estimateLabor(
      p,
      history,
      'We need to take over the system. ' + source,
      'Confirm dealer change. ' + project,
    );
    expect(tasks).toHaveLength(2);
    expect(tasks.every((t) => t.hours === 0 && /held for/i.test(t.basis))).toBe(true);
    expect(keys(p)).toEqual(['prior']);
    expect(tasks.reduce((h, t) => h + t.credit, 0)).toBe(1);
  });

  it('prices only the finishing of a confirmed existing cable, never a replacement pull', () => {
    const p = quote(line('Cat6 keystone', 0.1));
    const evidence = 'Reuse one existing Cat6 run in the Library.';
    p.prewire = [{ ...route, status: 'reuse', evidence }];
    const tasks = estimateLabor(p, history, evidence + ' Terminate both ends and test them.');
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({
      task: 'Existing wiring termination, labeling and testing',
      newRuns: 0,
      hours: 0.15,
      credit: 0.1,
    });
    expect(keys(p)).toEqual(['task-cable']);
    expect(estimateLabor(p, history, evidence + ' Test the working jack.')).toEqual([]);
  });

  it('keeps empty panel and mounting bracket time outside termination credits', () => {
    const p = quote(
      line('Vertical patch panel rack', 0.25),
      line('Blank rack patch panel', 0.08),
      line('Cat6 jack', 0.1),
    );
    p.prewire = [route];
    const tasks = estimateLabor(p, history, route.evidence);
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({ hours: 0.5, credit: 0.1, newRuns: 1 });
    expect(p.lines.map((l) => l.laborHoursPerUnit)).toEqual([0.25, 0.08, 0.1]);
  });

  it('distinguishes a supervised alarm practice session from ordinary sensor verification', () => {
    const p = quote(line('Alarm panel', 2.5));
    const scope = 'Check Stay and Away operation with both owners.';
    expect(installationLabor(p, 'Test the sensors in Stay and Away.', scope)).toHaveLength(0);
    const spoken = 'We will set it up with you so in Stay you can move around and then arm Away on exit.';
    expect(installationLabor(p, spoken, scope).map((t) => t.key)).toEqual(['alarm-training']);
    expect(installationLabor(p, spoken + ' Skip training.', scope)).toHaveLength(0);
  });

  it('keeps supervised operation separate from basic alarm tests and monitoring activation', () => {
    const p = quote(line('Alarm panel', 2.5));
    const spoken = 'I will have both of you do it a couple times.';
    for (const scope of [
      'Guide both homeowners through arming and disarming before they decide about monitoring.',
      'Demonstrate arming, disarming and entry timing with both owners.',
    ]) {
      expect(installationLabor(p, spoken, scope).map((t) => t.key)).toEqual(['alarm-training']);
      expect(installationLabor(p, 'Test the alarm before leaving.', scope)).toEqual([]);
      expect(installationLabor(p, spoken + ' Cancel the practice.', scope)).toEqual([]);
    }
    expect(installationLabor(p, spoken, 'Demonstrate alarm connectivity and setup.')).toEqual([]);
  });

  it('recognizes a fresh project copy and grouped shade buttons without charging for ordinary operation', () => {
    const p = quote(line('Control4 integration driver'), line('Motorized shade'));
    const spoken = 'Take a copy of the project before changing it. Press one button that raises both.';
    const scope = 'Save a fresh copy from the current controller. Program a single button that raises both shades.';
    expect(installationLabor(p, spoken, scope).map((t) => t.key)).toEqual(['backup', 'shade-scenes']);
    expect(installationLabor(p, spoken, 'Obtain the prior backup. Show how to raise both shades.')).toEqual([]);
    expect(installationLabor(p, 'An old project backup is available. The remote can raise both.', scope)).toEqual([]);
    expect(installationLabor(p, spoken + ' Skip the backup and shade controls.', scope)).toEqual([]);
  });

  it('ties existing menu edits and fault reproduction to the spoken work', () => {
    const p = quote(remote());
    const spoken = 'Clean up the menu. I will leave the disc out so you can play it.';
    const scope =
      'Rename the room and simplify Watch to the two active devices. Test the problem disc for picture loss.';
    expect(installationLabor(p, spoken, scope).map((t) => t.key)).toEqual(['controls', 'playback']);
    expect(installationLabor(p, spoken, 'Pair the remote and test playback.')).toEqual([]);
    expect(installationLabor(p, 'Pair the remote and test playback.', scope)).toEqual([]);
    expect(installationLabor(p, spoken + ' Skip the menu changes and problem disc.', scope)).toEqual([]);
  });

  it('recognizes the same remote work with the demonstration audience at the end', () => {
    const spoken = 'Clean up the menu. I’ll leave the disc out so you can play it. We’ll go through it with you.';
    const scope = 'Remove an obsolete cable choice and keep just the two players in Watch. ' +
      'Play the disc that sometimes drops the picture. Demonstrate room selection and source changes with both owners.';
    const read = (source: string, copy: string) => installationLabor(quote(remote()), source, copy).map(t => t.key);
    expect(read(spoken, scope)).toEqual(['controls', 'playback', 'control-training']);
    expect(read(spoken, 'Remove the old player. Play a disc. Demonstrate the remote.')).toEqual([]);
    expect(read(spoken + ' Skip menu changes, problem disc and training.', scope)).toEqual([]);
    expect(read('We can pair the remote.', scope)).toEqual([]);
  });

  it('includes a live Wi-Fi walk in the device setup across different descriptions without treating an ordinary check as a walk', () => {
    const source = 'We will walk it with a stream running.';
    const p = quote(line('Wireless access point'));
    for (const prose of [
      'Walk between the rooms with a movie running to check roaming.',
      'Test roaming, including the upper floor with the door shut.',
    ]) {
      expect(installationLabor(p, source, prose)).toMatchObject([{ key: 'roaming', target: 0 }]);
      expect(installationLabor(p, source + ' Skip the roaming test.', prose)).toEqual([]);
      expect(installationLabor(p, 'A stronger signal would help.', prose)).toEqual([]);
    }
    expect(installationLabor(p, source, 'Check the door and turn on Wi-Fi.')).toEqual([]);
  });

  it('distinguishes an agreed overlap check and a live device walk from turning on new radios', () => {
    const p = quote(line('Indoor access point'), line('Outdoor access point'));
    const walk = 'Your laptop decides when to switch. We will walk the route to test it.';
    const tune = 'We’ll check the existing coverage and make sure the radios are not competing.';
    const prose = 'Tune the new radios to work alongside the existing access point. Test a video call with the door closed.';
    const tasks = (s: string, text = prose) => installationLabor(p, s, text).map(t => t.key);
    expect(tasks(walk)).toEqual(['roaming']);
    expect(tasks(walk + ' ' + tune)).toEqual(['roaming', 'radio-tuning']);
    expect(tasks(tune)).toEqual(['radio-tuning']);
    expect(tasks(walk + ' ' + tune, 'Tune the new radios. Connect the laptop.')).toEqual([]);
    expect(tasks(walk + ' ' + tune + ' Skip the video call test and radio tuning.')).toEqual([]);
    expect(tasks('We might check the old coverage and see whether the radios are competing.')).toEqual([]);
    expect(tasks('We’ll check the labels and install the new units.')).toEqual([]);
  });

  it('retains named channel and power work only when the earlier radios are still in service', () => {
    const p = quote(line('Wireless access point'));
    const s = 'The new access point will come up the same way as the others. Check the transmit power and channels.';
    const copy = 'Check channels and transmit levels across the upstairs, garage and kitchen access points.';
    expect(installationLabor(p, s, copy)).toMatchObject([{ key: 'radio-tuning', target: 0 }]);
    expect(installationLabor(p, 'Check transmit power and channels on our replacement radios.', copy)).toEqual([]);
    expect(installationLabor(p, s, copy + ' Adjust new access points only.')).toEqual([]);
    expect(installationLabor(p, s + ' No channel tuning.', copy)).toEqual([]);
  });

  it('requires acoustic setup at the listening area and a separate recorded measurement or tuning commitment', () => {
    const p = quote(line('Subwoofer'));
    const source = 'We will listen and take measurements, then adjust the bass.';
    for (const scope of [
      'With seating in place, align the image and tune levels, timing and bass around the front row.',
      'Measure the audio at the listening positions.',
      'Calibrate speaker levels at the main seat.',
      'Tune levels and timing around the back row.',
    ]) {
      const tasks = installationLabor(p, source, scope);
      expect(tasks).toMatchObject([{ key: 'room-tuning', target: 2 }]);
      expect(installationLabor(p, 'We will install the receiver.', scope)).toEqual([]);
      expect(installationLabor(p, source + ' Defer calibration.', scope)).toEqual([]);
      expect(installationLabor(quote(line('TV')), source, scope)).toEqual([]);
    }
    expect(installationLabor(p, source, 'Tune picture levels from the front row.')).toEqual([]);
    expect(installationLabor(p, source, 'Tune the sound during setup.')).toEqual([]);
  });

  it('requires an actual recording export lesson, beyond an explanation or an unanswered question', () => {
    const p = quote(line('Network video recorder', 3));
    const scope = 'Show staff how to find and export clips.';
    const offer = 'You can export clips anytime. Can you show me that?';
    expect(installationLabor(p, offer, scope)).toHaveLength(0);
    const agreed = offer + ' Yes. We will walk you through it.';
    expect(installationLabor(p, agreed, scope).map((t) => t.key)).toEqual(['camera-training']);
    expect(
      installationLabor(p, agreed, 'Demonstrate playback and saving clips on both phones.').map((t) => t.key),
    ).toEqual(['camera-training']);
    expect(installationLabor(p, agreed, 'Demonstrate playback only.')).toEqual([]);
    expect(installationLabor(p, agreed + ' No training is needed.', scope)).toHaveLength(0);
    expect(installationLabor(p, 'We will walk you through it.', scope)).toHaveLength(0);
    expect(installationLabor(p, agreed, 'Set up local recording.')).toHaveLength(0);
  });

  it('includes one accepted staff clip exercise on a verified existing recorder and keeps camera hours intact', () => {
    const p = quote(line('UniFi G6 Turret', 1), line('IP camera', 1), line('Camera junction box', 0));
    const scope =
      'Connect these views to the existing switch and video recorder. Have each lead find a recording by time and save a clip on their phone.';
    const host = "Installer: You have room to record the new views. We'll put those on your recorder.";
    const request =
      'Client: Could you meet with my shift leads and show them how to go back to a particular time and save a clip?';
    const reply =
      "They have their logins. I can have them here after lunch. Installer: Absolutely. We'll have each of them try it on their phone.";
    const spoken = [host, request, reply].join(' ');
    const lessons = (text: string, work = scope) => installationLabor(p, text, work);
    expect(lessons(spoken)).toMatchObject([{ key: 'camera-training', target: 0.5 }]);
    expect(lessons(spoken + ' ' + request + ' ' + reply)).toHaveLength(1);
    expect(p.lines.map((l) => l.laborHoursPerUnit)).toEqual([1, 1, 0]);
    for (const text of [
      host + ' ' + request,
      host + ' ' + reply,
      request + ' ' + reply,
      spoken.replace('room to record', 'no room to record'),
      spoken.replace('room to record', 'available space for'),
      spoken + ' The recorder is full.',
      spoken + ' The NVR is offline.',
      spoken + ' We cannot do staff training.',
      spoken.replace('your recorder', 'a new recorder'),
      spoken.replace('Installer: Absolutely.', 'Client: Absolutely.'),
      spoken.replace('Installer: Absolutely.', 'Installer: Maybe later.'),
      spoken.replace('Installer: Absolutely.', 'Installer: Can we change the subject?'),
      spoken.replace('They have their logins.', 'One. Two. Three. Four. Five.'),
      spoken + ' Cancel the training.',
      spoken + ' No clip export.',
      spoken + ' The owner will train the staff.',
      spoken + ' We cannot use the recorder. No recording capacity.',
    ])
      expect(lessons(text), text).toEqual([]);
    expect(lessons(spoken, 'Connect the cameras to the existing recorder and check playback.')).toEqual([]);
    expect(lessons(spoken, scope.replace('existing', 'proposed'))).toEqual([]);
    expect(lessons(spoken, scope + ' Training by others.')).toEqual([]);
    expect(installationLabor(quote(line('Camera junction box')), spoken, scope)).toEqual([]);
  });

  it('protects a moved customer display without a second mount or equipment charge', () => {
    const television = {
      ...line('65-inch TV'),
      priceCents: 0,
      costCents: 0,
      note: 'Owner supplied, install on the new bracket',
    };
    const p = quote(television, line('TV mount'));
    estimateLabor(p, history, 'We will carry the existing TV downstairs.', moving);
    expect(keys(p)).toEqual(['task-relocation']);
    expect(p.lines[0]).toMatchObject({ laborHoursPerUnit: 1, priceCents: 0, costCents: 0 });
    estimateLabor(p, history, 'The owner will move the TV downstairs.', moving);
    expect(keys(p)).toEqual([]);
    estimateLabor(p, history, 'Move the new TV upstairs.', 'Move the new TV upstairs.');
    expect(keys(p)).toEqual([]);
    estimateLabor(p, history, 'Move the bookshelf downstairs.', 'Move the bookshelf downstairs.');
    expect(keys(p)).toEqual([]);
  });

  const relocate =
    'Move the existing 50-inch TV from the library to the home office on its feet. Connect your Fire TV Stick.';
  const agreement =
    'Installer: We will move your fifty-inch TV to the home office on its feet. We will connect your Fire Stick and test the apps.';
  const replacement = () => quote(line('New 65-inch TV'), line('TV wall mount'));

  it('keeps the agreed move and streamer setup provisional without selling or mounting another TV', () => {
    const p = replacement();
    const before = structuredClone(p.lines);
    const tasks = estimateLabor(p, history, agreement, relocate);
    expect(tasks[0]).toMatchObject({ hours: 1.33, credit: 0, basis: expect.stringContaining('Provisional') });
    expect(p.labor).toMatchObject([
      {
        key: 'task-display-reconnect',
        room: 'Home Office',
        description: 'Move the existing 50-inch TV on its feet and set up the existing Fire TV Stick',
      },
    ]);
    expect(p.finished).toBe(false);
    expect(p.openQuestions.join(' ')).toContain('Verify access, supplied models');
    expect(estimateLabor(p, history, agreement, relocate)).toEqual(tasks);
    expect(p.lines).toEqual(before);
  });

  it('keeps setup attached across details about the same TV and stops at a different job or room', () => {
    const [move, hookup] = relocate.split('. ');
    const work = (detail: string, setup = hookup, spoken = agreement) =>
      installationLabor(replacement(), spoken, [move + '.', detail, setup].join(' '));
    for (const detail of [
      'Use its internal speakers.',
      'Check the TV input. Test its built-in audio.',
      'Plug it into the existing outlet. Check the picture on the TV.',
    ]) expect(work(detail)).toMatchObject([{ key: 'display-reconnect', room: 'Home Office', target: 1.33 }]);
    for (const detail of [
      'Use the kitchen TV speakers.',
      'In the study, test the picture.',
      'Configure the router.',
      'Leave the TV where it is.',
      'The customer will handle it.',
    ]) expect(work(detail)).toEqual([]);
    expect(work('Use its internal speakers.', '')).toEqual([]);
    expect(work('Use its internal speakers.', 'Keep your Fire Stick where it is.')).toEqual([]);
    expect(work('Use its internal speakers.', 'Maybe connect your Fire Stick.')).toEqual([]);
    expect(work('Use its internal speakers.', hookup, agreement + ' Skip the Fire Stick.')).toEqual([]);
    expect(work('Use its internal speakers.', hookup, agreement + ' No, cancel the TV move.')).toEqual([]);
    expect(work('Use its internal speakers.', hookup, agreement.split('. ')[0])).toEqual([]);
  });

  it('resolves a walkthrough reference only for an accepted move to that room with matching size and setup', () => {
    const spoken = [
      'Owner: Let me show you the home office.',
      'Installer: Is this for the fifty?',
      'Owner: Yes. Please move it in and set it up here.',
      'Installer: Absolutely. This is a larger desk than the one in the study. We will leave the feet on it.',
      'Owner: Here is my Fire Stick.',
      'Installer: We will plug your stick in and check the sound.',
      'Installer: We will move your fifty in there and get your stick going.',
    ].join('\n');
    const tasks = (text: string) => installationLabor(replacement(), text, relocate);
    expect(tasks(spoken)).toMatchObject([{ key: 'display-reconnect', room: 'Home Office', target: 1.33 }]);
    for (const change of [
      spoken.replace('home office', 'bedroom'),
      spoken.replace('Is this', 'Let me show you the bedroom. Is this'),
      spoken.replace('the fifty', 'the sixty five'),
      spoken.replace('Absolutely', 'Perhaps'),
      spoken.replace('Installer: Absolutely', 'Owner: Absolutely'),
      spoken.replace('my Fire Stick', 'my controller'),
      spoken.replace('your fifty', 'your sixty five'),
    ])
      expect(tasks(change)).toEqual([]);
  });

  it('declines moves by others, reversals, deferrals, and mismatched destinations or evidence', () => {
    for (const text of [
      agreement.replace('Installer:', 'Homeowner:'),
      agreement.replace('will move', 'could move'),
      agreement.replace('home office', 'guest bedroom'),
      agreement.replace('fifty-inch TV', 'fifty-inch speaker'),
      agreement.replace('your fifty', 'your sixty'),
      agreement.replace('on its feet', 'on a mount'),
      agreement.replace('and test', 'in the kitchen and test'),
      agreement + ' Owner: We will move it.',
      agreement + ' The homeowner will carry the TV.',
      agreement + ' Cancel the move.',
      agreement + ' Defer the office TV until next phase.',
      agreement + ' Leave the TV where it is.',
      agreement + ' No Fire Stick setup.',
      agreement + ' Do not move it.',
      agreement + ' Hold off.',
      agreement + ' Actually, move it to the guest bedroom.',
      agreement + ' I will move it.',
      agreement + ' Skip that.',
    ])
      expect(installationLabor(replacement(), text, relocate), text).toEqual([]);
    expect(installationLabor(replacement(), agreement, relocate, ['Home Office'])).toEqual([]);
    expect(
      installationLabor(
        replacement(),
        agreement,
        relocate.replace('your Fire TV Stick', 'your Fire TV Stick in the kitchen'),
      ),
    ).toEqual([]);
    expect(installationLabor(replacement(), agreement, relocate + ' The owner will move it.')).toEqual([]);
    expect(installationLabor(replacement(), agreement, relocate.replace('existing', 'new'))).toEqual([]);
  });

  it('credits existing room labor and supplied products once without borrowing from the replacement installation', () => {
    const p = replacement();
    p.labor.push({ key: 'manual', description: 'Existing TV move', hours: 0.25, room: 'Home Office', note: '' });
    p.lines.push(line('TV setup service', 1, 'Family Room'));
    p.lines.push({ ...line('Fire TV Stick', 0.5, 'Home Office'), clientSupplied: true, priceCents: 0, costCents: 0 });
    expect(estimateLabor(p, history, agreement, relocate)[0]).toMatchObject({ hours: 0.58, credit: 0.75 });
    p.lines.push(line('TV setup service', 0.58, 'Home Office'));
    expect(estimateLabor(p, history, agreement, relocate)[0]).toMatchObject({ hours: 0, credit: 1.33 });
    expect(keys(p)).toEqual(['manual']);
  });

  it('holds setup time for unsupported sizes and incomplete player evidence', () => {
    const holds: string[] = [];
    const check = (spoken: string, scope: string) =>
      installationLabor(replacement(), spoken, scope, [], (q) => holds.push(q));
    expect(check(agreement.replace('fifty', 'eighty'), relocate.replace('50', '80'))).toEqual([]);
    expect(check(agreement.split('. ')[0], relocate)).toEqual([]);
    expect(holds).toHaveLength(2);
    expect(holds[0]).toContain('Confirm labor for the existing TV move');
  });

  it('does not add a player, credit a different size, or overlap a new sale in the destination', () => {
    const p = replacement();
    const spoken = 'We will carry your 60-inch TV to the study on its feet and reconnect it.';
    const scope = 'Carry your 60-inch TV to the study on its feet and reconnect it.';
    expect(installationLabor(p, spoken, scope)).toMatchObject([
      {
        room: 'Study',
        target: 0.83,
        task: 'Move the existing 60-inch TV on its feet and reconnect it',
      },
    ]);
    const tv = line('60-inch TV', 1, 'Study');
    expect(installationLabor(quote(...p.lines, tv), spoken, scope)).toEqual([]);
    const supplied: DraftLine = { ...tv, priceCents: 0, costCents: 0, clientSupplied: true };
    expect(installationLabor(quote(...p.lines, { ...supplied, name: '65-inch TV' }), spoken, scope)).toEqual([]);
    expect(estimateLabor(quote(...p.lines, supplied), history, spoken, scope)[0]).toMatchObject({ hours: 0, credit: 1 });
  });

  it('uses only the device minutes for displays and mounts in the same or different rooms', () => {
    const p = quote(
      line('Apple TV 4K', 0.25),
      line('TV mount', 0.25),
      line('OLED TV', 0.5, 'Porch'),
      line('TV mount for Beam', 0.25, 'Porch'),
    );
    expect(estimateLabor(p, history, '')).toEqual([]);
    p.lines.push(line('TV mount', 0.25, 'Porch'));
    expect(estimateLabor(p, history, '')).toEqual([]);
    expect(p.lines.map((l) => l.laborHoursPerUnit)).toEqual([0.25, 0.25, 0.5, 0.25, 0.25]);
  });

  const lead = 'Run the panel power wire to the existing outlet.';
  const panel = () => line('Alarm panel', 2.5);
  it('resolves panel lead references locally and distinguishes access checks from pending approval', () => {
    const p = quote(panel());
    const spoken = 'We will get the short power lead down to the existing outlet.';
    const follow = 'Pull its short power lead to the existing outlet.';
    const provisional = 'If suitable, route and test the panel power lead.';
    const check = 'Check the available power and a clear path through the wall. ';
    for (const scope of ['Fit the alarm panel. ' + follow, check + provisional]) {
      expect(installationLabor(p, spoken, scope).map((t) => t.key)).toEqual(['panel-lead']);
      expect(installationLabor(p, spoken + ' The electrician will pull the power lead.', scope)).toEqual([]);
    }
    expect(installationLabor(p, spoken, 'Fit the alarm panel. Fit the router. ' + follow)).toEqual([]);
    expect(installationLabor(p, spoken, 'Check for permission to use this path. ' + provisional)).toEqual([]);
    expect(installationLabor(p, spoken, 'Ask the owner. ' + provisional)).toEqual([]);
    expect(installationLabor(p, spoken, check + 'If approved, route the panel power lead.')).toEqual([]);
  });
  it('limits the panel lead to separate low-voltage routing, without monitoring, cellular or mains work', () => {
    const p = quote(panel());
    const spoken = 'We will pull the power wire through the wall. Show monitoring as an option.';
    const tasks = estimateLabor(p, history, spoken, lead);
    expect(keys(p)).toEqual(['task-panel-lead']);
    expect(tasks[0].basis).toMatch(/subject to clear access/);
    expect(p.lines[0].laborHoursPerUnit).toBe(2.5);
    expect(p.monitoringOffer).toBeUndefined();
    expect(installationLabor(p, spoken, 'If the owner approves, run the panel power wire.')).toEqual([]);
    expect(installationLabor(p, spoken + ' The electrician will pull the power wire.', lead)).toEqual([]);
    expect(installationLabor(p, 'There is power nearby. Ask about monitoring.', lead)).toEqual([]);
    expect(installationLabor(p, 'Pull a new 120V power wire.', lead)).toEqual([]);
    for (const status of ['new', 'others', 'reuse'] as const) {
      p.prewire = [{ ...route, endpoint: 'other', evidence: lead, status }];
      expect(installationLabor(p, spoken, lead)).toEqual([]);
    }
  });

  it('requires custom work beyond configuring a new wireless network', () => {
    const p = quote(line('Access point', 0.5));
    const scope = 'Disable the router radio. Test roaming under load.';
    const spoken = 'Turn off the router radio and test roaming.';
    const tasks = estimateLabor(p, history, spoken, scope);
    expect(keys(p)).toEqual([]);
    expect(tasks.filter((t) => t.basis.startsWith('Included in device setup'))).toMatchObject([
      { task: 'Change over the existing wireless network', hours: 0 },
      { task: 'Verify roaming under actual use', hours: 0 },
    ]);
    estimateLabor(p, history, spoken + ' Skip the cutover. Do not test roaming.', scope);
    expect(keys(p)).toEqual([]);
    estimateLabor(p, history, 'Configure the new Wi-Fi.', 'Check coverage and test the new Wi-Fi.');
    expect(keys(p)).toEqual([]);
  });

  it('matches channel balancing across retained radios and a dedicated room-to-room test independently', () => {
    const p = quote(line('Wireless access point'));
    const spoken = 'We will walk it. Check transmit power and channels across the existing and new units.';
    const setup = 'Review channels and transmit power across the access points, including the two retained units.';
    const walk = 'Test coverage while moving between rooms.';
    expect(installationLabor(p, spoken, setup + ' ' + walk).map((t) => t.key)).toEqual(['roaming', 'radio-tuning']);
    expect(installationLabor(p, spoken, setup.replace('retained', 'new')).map((t) => t.key)).toEqual([]);
    expect(installationLabor(p, 'Check coverage on the new units.', setup + ' ' + walk)).toEqual([]);
    expect(installationLabor(p, spoken + ' Skip channel tuning and the coverage test.', setup + ' ' + walk)).toEqual(
      [],
    );
  });

  it('keeps prewire and ordinary product setup separate from explicit cross-system tests', () => {
    const p = quote(line('OLED television'));
    const scope = 'Use the existing PC. Restore the projector and desk speakers after playback.';
    expect(
      installationLabor(p, 'Test the projector and desk speakers after switching.', scope).map((s) => s.key),
    ).toEqual(['source-switching']);
    expect(installationLabor(p, 'The projector is here.', scope)).toEqual([]);
    expect(installationLabor(p, 'Test the projector and desk speakers.', 'Pull one HDMI cable for the PC.')).toEqual(
      [],
    );
  });
});

describe('independent wording for the same verified tasks', () => {
  it('keeps an indoor radio change and roaming walk independent of unrelated wireless exclusions', () => {
    const p = quote(line('Wireless access point'));
    const text = 'We will turn off the wireless part of the router. We will walk between rooms with streaming audio.';
    const scope =
      'Disable just the router’s Wi-Fi. Walk between rooms while streaming to check roaming. Ongoing Wi-Fi service is excluded. No outdoor Wi-Fi.';
    const result = (spoken: string) => installationLabor(p, spoken, scope).map((t) => t.key);
    expect(result(text)).toEqual(['cutover', 'roaming']);
    expect(result(text + ' Skip the cutover.')).toEqual(['roaming']);
    expect(result(text + ' Do not test roaming.')).toEqual(['cutover']);
    expect(result('We will install an access point.')).toEqual([]);
    expect(installationLabor(p, text, 'Walk between rooms to check the finish.')).toEqual([]);
  });

  it('requires a verified same-room panel lead before treating an access check as provisional routing', () => {
    const p = quote(line('Alarm panel', 2.5));
    const scope = 'Install the alarm panel. Check the power source and wall route before installation.';
    const text = 'We will check that we can get the small power wire up the wall.';
    const pending: PrewireRoute = { ...route, endpoint: 'other', status: 'unknown', access: 'unknown', evidence: text };
    const services = (spoken = text, work = scope) => installationLabor(p, spoken, work);
    expect(services()).toEqual([]);
    p.prewire = [pending];
    expect(services()).toMatchObject([{ key: 'panel-lead', target: 0.5 }]);
    expect(
      services(text, 'Install the alarm panel. Check the wall first and, if accessible, run the panel power wire.'),
    ).toHaveLength(1);
    expect(services(text, 'Check the wall first and, if approved, run the panel power wire.')).toEqual([]);
    expect(services(text, 'Install a TV. Check the power source and wall route first.')).toEqual([]);
    expect(services(text + ' The electrician will run the power wire.')).toEqual([]);
    expect(services(text + ' Stop. No panel power lead.')).toEqual([]);
    for (const patch of [
      { room: 'Other' },
      { status: 'others' as const },
      { access: 'blocked' as const },
      { evidence: 'Pull the power cable.' },
    ]) {
      p.prewire = [{ ...pending, ...patch }];
      expect(services()).toEqual([]);
    }
  });

  it('requires user practice and explicit grouped actions, not a generic phone or panel setup', () => {
    const p = quote(line('Control4 shade driver'), line('Motorized shade'), line('Alarm panel'));
    const scope =
      'Set up phone controls to lower all shades and raise them together. Demonstrate Stay with the doors protected and Away with motion sensing.';
    const text =
      'Press one button that raises both. We will set up with you so in Stay you can move and outside arm Away.';
    expect(installationLabor(p, text, scope).map((t) => t.key)).toEqual(['shade-scenes', 'alarm-training']);
    expect(installationLabor(p, text, 'Set up phone controls. Test motion in Away mode.')).toEqual([]);
    expect(installationLabor(p, text + ' Skip training and group buttons.', scope)).toEqual([]);
  });

  it('covers a dealer access request, a reproducible disc fault and attended control practice only with corroboration', () => {
    const p = quote(line('Control4 universal remote'));
    const scope =
      'Request dealer release. Test the disc that drops the picture. With both owners present, demonstrate room selection and source changes.';
    const spoken =
      'We want to take over the system. I will leave the disc so you can play it. We will go through it with you.';
    expect(installationLabor(p, spoken, scope).map((t) => t.key)).toEqual(['transfer', 'playback', 'control-training']);
    expect(installationLabor(p, 'We will set up a new remote.', scope)).toEqual([]);
    expect(installationLabor(p, spoken, 'Request the invoice. Test a new disc. Explain the remote.')).toEqual([]);
  });

  it('requires an isolation agreement or commitment before pricing provider coordination', () => {
    const p = quote(line('Network router'));
    const scope = 'Coordinate payment isolation with the payment provider.';
    const offer = 'We can keep payments separate.';
    expect(installationLabor(p, offer, scope)).toEqual([]);
    expect(installationLabor(p, offer + ' Yes.', scope).map((t) => t.key)).toEqual(['segmentation']);
    expect(installationLabor(p, offer + ' Yes. The provider will handle isolation.', scope)).toEqual([]);
    expect(installationLabor(p, offer + ' Yes. Skip payment isolation.', scope)).toEqual([]);
  });

  it('holds licensed simulator setup and live testing without assuming more hours or equipment', () => {
    const p = quote(line('Golf simulator computer', 0.17));
    const scope = 'Install the simulator software and check sensor tracking with the owner.';
    const spoken = 'Put my golf software on that computer and let me hit some balls.';
    estimateLabor(p, history, spoken, scope);
    expect(p.openQuestions.join(' ')).toMatch(/licensed simulator software/);
    expect(p.finished).toBe(false);
    expect(p.lines.map((l) => l.laborHoursPerUnit)).toEqual([0.17]);
    expect(keys(p)).toEqual([]);
    const holds: string[] = [];
    installationLabor(p, spoken + ' I will install the software myself.', scope, [], (q) => holds.push(q));
    installationLabor(quote(line('Projector')), spoken, scope, [], (q) => holds.push(q));
    expect(holds).toEqual([]);
  });
});

describe('labor follows the affected equipment and room', () => {
  it('adds measured records only for explicitly counted concealed positions outside the prewire records allowance', () => {
    const p = quote(line('Wi-Fi access point'));
    const evidence = 'speaker wire to three spots';
    p.prewire = [{ ...route, endpoint: 'speaker', locations: 3, cablesPerLocation: 2, evidence }];
    const spoken = 'We will run speaker wire to three spots and leave loops. ';
    const promised =
      'We will run speaker wire to three spots and leave loops, take pictures and put measurements on them.';
    const scope =
      'Prewire the library only. Coil the future speaker lines and photograph their positions with measurements.';
    const counted = 'Library 3 × 2 (open framing).';
    const tasks = (speech: string, basis = counted, work = scope) =>
      installationLabor(p, speech, work, [], undefined, basis);
    expect(tasks(promised)).toMatchObject([{ key: 'concealed-records', target: 0.3 }]);
    p.prewire[0].evidence = promised;
    expect(tasks(promised)).toMatchObject([{ key: 'concealed-records', target: 0.3 }]);
    p.prewire[0].evidence = promised + ' Skip those records.';
    expect(tasks(promised)).toEqual([]);
    p.prewire[0].evidence = evidence;
    expect(tasks(promised, counted + ' Allow 0.3 crew h for measured location records and photos.')).toEqual([]);
    expect(tasks(promised + ' The owner will take pictures.')).toEqual([]);
    expect(tasks('Homeowner: ' + promised)).toEqual([]);
    expect(tasks(promised + ' Skip that.')).toEqual([]);
    expect(tasks(promised + ' Cancel the library wiring.')).toEqual([]);
    expect(tasks(promised, 'Library 2 × 2 (open framing).')).toEqual([]);
    expect(tasks(promised, counted, 'Label the speaker cables.')).toEqual([]);
    expect(tasks(spoken)).toEqual([]);
    expect(tasks(promised.replace('three', 'four'))).toEqual([]);
    expect(tasks(promised, '')).toEqual([]);
    p.prewire.push({ ...p.prewire[0] });
    expect(tasks(promised)).toEqual([]);
  });
  it('retains a single live roaming check when an installer promises a walk after the finishes', () => {
    const p = quote(line('Wireless access point'));
    const spoken = "We'll walk around after the installation and dial them in so you can move around.";
    for (const scope of [
      'Walk the home to check coverage and adjust the access points.',
      'Check roaming through the house and courtyard.',
      'Adjust the access points and walk through the house to check roaming and coverage.',
    ]) {
      expect(installationLabor(p, spoken, scope)).toMatchObject([{ key: 'roaming', target: 0 }]);
      expect(installationLabor(p, spoken + ' Skip the roaming test.', scope)).toEqual([]);
      expect(installationLabor(p, 'The access points provide coverage.', scope)).toEqual([]);
    }
    expect(installationLabor(p, spoken, 'Check Wi-Fi coverage.')).toEqual([]);
    expect(installationLabor(quote(line('Router')), spoken, 'Check roaming through the house.')).toEqual([]);
  });

  it('holds multi-system programming and staged handover for review without duplicating identified hardware setup', () => {
    const p = quote(
      line('Control4 controller'),
      line('Smart remote'),
      line('Laser projector'),
      line('Surround receiver'),
      line('Wall touchscreen'),
      line('Multizone amplifier'),
      line('Router'),
    );
    const scope = 'Program the remote for source selection and playback. Set station shortcuts if available.';
    const text =
      'Turn on the projector and receiver and select the input. If the stations work, use favorites. We need the network working early. Save the theater for last.';
    const reviews: string[] = [];
    expect(installationLabor(p, text, scope, [], (q) => reviews.push(q))).toEqual([]);
    expect(reviews).toHaveLength(3);
    expect(reviews.join(' ')).toMatch(/controller.*station availability.*early network/);
    const unrelated: string[] = [];
    expect(installationLabor(p, 'Set up the new equipment.', scope, [], (q) => unrelated.push(q))).toEqual([]);
    expect(unrelated).toEqual([]);
  });
  it('keeps installation and provisional routing in another room after a local delivery restriction', () => {
    const p = quote(line('Access point', 0.5), line('Access point', 0.5, 'Workshop'));
    p.prewire = [];
    const text = 'Supply only in the Workshop. Install wireless equipment in the Library.';
    expect(wiringDemand(p, text).networkRuns).toBe(1);
    expect(p.lines.map((l) => l.laborHoursPerUnit)).toEqual([0.5, 0.5]);
    expect(estimateLabor(p, history, text)[0]).toMatchObject({ newRuns: 1 });
    expect(p.lines.map((l) => l.laborHoursPerUnit)).toEqual([0.5, 0]);
    expect(p.lines.map((l) => l.priceCents)).toEqual([1000, 1000]);
  });
  it('cannot use another room’s device to authorize removed installation work', () => {
    const p = quote(line('TV', 1, 'Studio'), line('TV', 1, 'Office'));
    const text = 'Move the existing Studio TV upstairs. Actually the Studio is equipment only.';
    estimateLabor(p, history, text, 'Move the existing Studio TV upstairs.');
    expect(keys(p)).toEqual([]);
    expect(p.lines.map((l) => l.laborHoursPerUnit)).toEqual([0, 1]);
  });
  it('distinguishes actual delivery from deferred devices and mounting by others', () => {
    const p = quote(line('TV mount'), line('TV', 1, 'Loft'), line('Access point', 0.5, 'Lab'));
    const work = installationWork(p, 'Library mounting by others. Loft prewire only. Lab is supply only.');
    expect(work.supplyLines).toEqual(new Set([p.lines[2]]));
    expect(work.excluded.size).toBe(3);
    expect(work.supply).toBe(false);
    expect(work.wiringOnly).toBe(false);
    expect(installationWork(p, 'The other building is prewire only.').lines).toEqual(p.lines);
    expect(installationWork(p, 'The rooftop TV is equipment only.').lines).toEqual(p.lines);
  });

  it('does not add a full second route allowance to unidentified rough-in labor', () => {
    const p = quote(line('Cat6 keystone', 0.1));
    p.prewire = [route];
    p.labor = [{ key: 'prior', hours: 0.5, description: 'Complete installation', note: '', room: '' }];
    expect(estimateLabor(p, history, 'Rough-in only.')[0].hours).toBe(0);
    expect(keys(p)).toEqual(['prior']);
  });

  it('keeps a wiring-only room and its passive finishes separate from active systems', () => {
    const p = quote(line('Access point', 0.5), line('Cat6 keystone', 0.1), line('PoE switch', 0.25, 'Hall'));
    p.prewire = [route];
    const tasks = estimateLabor(p, history, 'Library is prewire only. Install the PoE switch in the Hall.');
    expect(tasks[0]).toMatchObject({ newRuns: 1, hours: 0.5, credit: 0.1 });
    expect(tasks).toHaveLength(1);
    expect(p.lines.map((l) => l.laborHoursPerUnit)).toEqual([0, 0.1, 0.25]);
  });
  it('respects project-wide delivery, rough-in and item-specific exclusions', () => {
    const p = quote(line('PoE switch', 0.5), line('Access point', 0.5));
    p.prewire = [route];
    expect(wiringDemand(p, 'This job is supply only.').networkRuns).toBe(0);
    expect(estimateLabor(p, history, 'This job is supply only.')).toEqual([]);
    expect(p.lines.every((l) => l.laborHoursPerUnit === 0)).toBe(true);
    const q = quote(line('PoE switch', 0.5), line('Cat6 keystone', 0.1));
    q.prewire = [route];
    expect(estimateLabor(q, history, 'Prewire only.')).toHaveLength(1);
    const r = quote(line('TV'), line('PoE switch', 0.25));
    expect(installationWork(r, 'The TV is equipment only. Install the switch.').lines).toEqual([r.lines[1]]);
    expect(installationWork(r, 'Is it equipment only? No, install it.').excluded.size).toBe(0);
  });
});

describe('combined outdoor work estimates', () => {
  const evidence = 'Two lines run together before splitting.';
  const undertaking = "Installer: We'll bury the speaker wire and restore the soil.";
  const range = 'Installer: Allow four to seven crew hours for the courtyard pull, burial trench and cleanup.';
  const transcript = [undertaking, evidence, range].join('\n');
  const scope = 'Bury both courtyard cables together and restore the soil.';
  function exterior() {
    const plan = quote(line('Direct-burial speaker wire', 0.01, 'Courtyard'));
    plan.prewire = [
      {
        ...route,
        endpoint: 'speaker',
        room: 'Courtyard',
        locations: 2,
        access: 'finished',
        path: 'bed',
        provisional: true,
        evidence,
      },
      { ...route, endpoint: 'speaker', room: 'Veranda', access: 'open', evidence: 'One new speaker wire.' },
    ];
    return plan;
  }
  const supplemental = (p: DraftPlan, raw = transcript, work = scope) =>
    estimateLabor(p, history, raw, work).find((t) => t.task.includes('surface restoration'));

  it('uses a stated combined low end, credits just its own shared pull once, and preserves the site review', () => {
    const p = exterior();
    const tasks = estimateLabor(p, history, transcript, scope);
    expect(tasks[0]).toMatchObject({ hours: 2.15, newRuns: 3 });
    expect(tasks[1]).toMatchObject({ hours: 2.45, credit: 1.55 });
    expect(tasks[1].basis).toMatch(/4 to 7 crew hours/);
    expect(tasks.reduce((h, t) => h + t.hours, 0)).toBe(4.6);
    expect(p.openQuestions.join(' ')).toMatch(/trenching.*utility clearance/);
    expect(p.finished).toBe(false);
    expect(p.lines[0].priceCents).toBe(1000);
    expect(estimateLabor(p, history, transcript, scope)).toEqual(tasks);
    expect(keys(p)).toEqual(['task-cable', 'task-burial']);
    expect(supplemental(p, transcript.replace('crew hours', 'hours'))?.hours).toBe(2.45);
    expect(supplemental(p, transcript.replace('four to seven crew hours', '6–8 crew-hours'))?.hours).toBe(4.45);
  });

  it.each([
    transcript.replace('crew hours', 'technician hours'),
    transcript.replace('crew hours', 'person-hours'),
    transcript.replace('crew hours', 'hours each'),
    transcript.replace('crew hours', 'extra hours'),
    transcript.replace('crew hours', 'crew hours per speaker'),
    transcript.replace('courtyard pull', 'courtyard mounting'),
    transcript.replace('courtyard', 'veranda and courtyard'),
    transcript.replace(' and cleanup', ''),
    transcript.replace('four to seven', 'seven to four'),
    transcript.replace('four to seven', '4 to 50'),
    transcript.replace('four to seven', 'four'),
    transcript.replace('Allow', 'Maybe allow'),
    transcript.replace('Allow', 'Allow at least'),
    transcript.replace('Allow', 'Customer: Allow'),
    transcript.replace('Installer: Allow', 'Customer: Allow'),
    transcript.replace(undertaking, 'The owner will bury the wire and restore the soil.'),
    transcript.replace(undertaking, ''),
    transcript.replaceAll('Installer: ', '').replace('crew hours', 'hours'),
    transcript.replaceAll('Installer: ', 'Electrician: '),
    transcript.replace(undertaking, '').replace('Allow', 'We will allow'),
    transcript.replace('crew hours', 'crew hours and two hours'),
    transcript + ' The landscaper will do the digging.',
    transcript + ' Homeowner: I will do the digging.',
    transcript + ' Sam: We can restore the soil.',
    transcript + ' That is per worker.',
    transcript + ' Cancel the courtyard wiring.',
    transcript + ' Trenching by others.',
    transcript + ' Actually, leave the burial for later.',
    transcript + ' We will handle the trench ourselves.',
    transcript + ' ' + range,
    transcript + ' Change that to three hours instead.',
    transcript.replace('Installer: Allow', 'Installer: These are technician hours. Allow'),
  ])('holds an ambiguous, conflicting or incomplete estimate in %s', (raw) => {
    expect(supplemental(exterior(), raw)).toBeUndefined();
  });
  it('does not infer scope, route credit or responsibility from a duration alone', () => {
    expect(supplemental(exterior(), transcript, 'Use direct burial wire.')).toBeUndefined();
    expect(supplemental(exterior(), transcript, 'Bury the driveway cable and restore the soil.')).toBeUndefined();
    for (const patch of [
      { status: 'unknown' as const },
      { status: 'others' as const },
      { status: 'reuse' as const },
      { evidence: 'unverified' },
      { access: 'unknown' as const },
      { locations: 3 },
      { path: '' },
    ]) {
      const p = exterior();
      Object.assign(p.prewire![0], patch);
      expect(supplemental(p)).toBeUndefined();
    }
    const shared = exterior();
    shared.prewire![1].path = 'bed';
    expect(supplemental(shared)).toBeUndefined();
    const manual = exterior();
    manual.labor.push({ key: 'manual', hours: 1, room: '', description: 'Cable installation', note: '' });
    expect(supplemental(manual)).toBeUndefined();
    const material = exterior();
    material.lines[0].laborHoursPerUnit = 1;
    expect(supplemental(material)).toBeUndefined();
  });
});
