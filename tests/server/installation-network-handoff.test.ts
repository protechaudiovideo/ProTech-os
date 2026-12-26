import { describe, expect, it } from 'vitest';
import type { DraftPlan, PrewireRoute } from '@shared/schema/consultations';
import type { Work } from '../../server/proposals/consultations/installation-scope';
import { networkHandoff } from '../../server/proposals/consultations/installation-network-handoff';

function work(role: Work['role'], room: string): Work {
  return { role, room, units: 1, owned: false, evidence: '', line: { room } as Work['line'] };
}
const wifi = [work('ap', 'Study')];
const cameras = [work('camera', 'Garage'), work('camera', 'Side path')];
const route: PrewireRoute = {
  room: 'Side path',
  endpoint: 'camera',
  status: 'new',
  locations: 1,
  cablesPerLocation: 1,
  path: '',
  access: 'attic',
  transition: false,
  cuts: false,
  evidence: 'One new Cat6 line.',
};
const read = (text: string, jobs: Work[] = wifi, prewire: PrewireRoute[] = [], service = '') => {
  const plan: DraftPlan = {
    title: '',
    rooms: [],
    summary: '',
    scope: '',
    assumptions: [],
    lines: [],
    labor: service ? [{ key: 'task-' + service, hours: 1, room: '', description: '', note: '' }] : [],
    finished: false,
    openQuestions: [],
    prewire,
  };
  const before = structuredClone({ plan, jobs });
  const copy: string[] = [];
  networkHandoff(plan, jobs, text, (_, s) => copy.push(s));
  expect({ plan, jobs }).toEqual(before);
  return copy.join(' ');
};
const keep = '[00:11] Owner: Can we keep the wireless name?\n[00:12] Installer: Yes.';
const print = 'Customer: Can you just make sure the printer in my office comes back?\nBen: Sure. We’ll check it.';
const closed =
  'Owner: Please make sure I can get online with the door closed.\nProTech: We’ll test it with you in the study.';
const existing = 'Integrator: Your recorder can stay. There is a free PoE port on your switch.';
const cable =
  "Installer: For the side path I'll run the camera line through the attic, stay inside and exit under the eave. One new Cat6 line.";
const studio = [
  'Ben: Your recorder has the storage and room for another pair. We leave the recorder alone.',
  'Owner: Leave the changing area out. We roll the screens in front of the display.',
  'Ben: I can adjust the areas and review playback with you. We can work one at a time and roll the screens. You’re supplying the platforms.',
].join('\n');
const bench = [
  'Ben: Will there be racks of supplies in front of it?',
  'Manager: Yes, that gets four high.',
  'Ben: We’ll put one above the service counter looking down. Can I reach behind the racks?',
  'Manager: We’ll roll them inside.',
  "Installer: That'll work.",
].join('\n');

describe('network promises tied to the installed work', () => {
  it('keeps only the agreed handoff and does not republish credentials, terms, site names or labels', () => {
    const copy = read([keep, print, closed, 'Owner: The password is NotForCopy22. It costs $700 Friday.'].join('\n'));
    expect(copy).toMatch(/network name will stay the same.*printer reconnects.*in the study with the door closed/i);
    expect(copy).not.toMatch(/password|NotForCopy|\$|Friday|owner|protech|office|\d/i);
    expect(read(keep, [])).toBe('');
    expect(read(print, cameras)).toBe('');
    expect(read(closed, [work('ap', 'Kitchen')])).toBe('');
    expect(read('Ben: That includes getting your current wireless name and password back in and testing it.')).toMatch(
      /network name and sign-in will stay the same/,
    );
  });
  it('retains provider equipment only with explicit agreement and never discloses a sign-in', () => {
    const hardware = [...wifi, work('router', 'Closet'), work('switch', 'Closet')];
    const t =
      "Ben: The box belongs to the internet company?\nOwner: Yes. Can we keep it?\nInstaller: Absolutely. We'll leave their box and replace your router. The visit includes getting your current wireless name and password back in.";
    expect(read(t, hardware)).toMatch(/provider’s equipment.*network name and sign-in/);
    expect(read(t, wifi)).not.toMatch(/provider|password/);
    expect(read(t + '\nOwner: Use a different password.', hardware)).not.toMatch(/sign-in|password/);
    expect(read(t + '\nOwner: Replace their box.', hardware)).not.toContain('provider');
    expect(read(keep)).not.toContain('sign-in');
  });
  it('requires the open chase to be tied to the single approved pull', () => {
    const evidence = 'pull one Cat6 to the study ceiling through here.';
    const t = "Installer: There's an open chase. We could " + evidence + " That's the only new line.";
    const pull = { ...route, endpoint: 'ap' as const, room: 'Study', access: 'unknown' as const, evidence };
    expect(read(t, wifi, [pull])).toContain('open chase');
    expect(read(t, wifi, [{ ...pull, provisional: true }])).toBe('');
    expect(read(t, wifi, [{ ...pull, status: 'reuse' }])).toBe('');
    expect(read(t, wifi, [pull, pull])).toBe('');
    expect(read(t + '\nOwner: The chase is blocked.', wifi, [pull])).toBe('');
  });
  it.each([
    'Installer: Keep the same password.',
    'Client: Can we keep the SSID?',
    'Owner: Can we keep the wireless name? Is that the switch?\nInstaller: Yes.',
    'Owner: Can we keep the wireless name?\nOwner: Yes.',
    'Owner: Can we keep the wireless name?\nInstaller: Sure, if it works.',
    'Owner: Can we keep the wireless name?\nInstaller: Maybe.',
    'Owner: Can we keep the wireless name?\nInstaller: Yes, but only if the router allows it.',
    'Installer: As an example we will keep your existing wireless name.',
    'Installer: We’ll keep your wireless name.\nClient: No.',
    keep + '\nClient: Rename the network.',
    keep + '\nClient: Forget that.',
    print + '\nOwner: Skip the printer.',
    'Owner: Please test my wireless printer.',
    'Ben: I’ll check your wired printer.',
    'Client: We usually sit in there with the door closed.',
    closed + '\nOwner: Please leave the door open.',
    closed + '\nOwner: Cancel the whole project.',
  ])('holds an unconfirmed or changed request (%#)', (t) => expect(read(t)).toBe(''));
  it('leaves the paid tuning and call checks to the original handoff', () => {
    expect(read('Ben: We’ll test the Wi-Fi with the door shut.', wifi, [], 'radio-tuning')).toBe('');
    expect(read('Ben: We’ll test a Wi-Fi call with the door shut.')).toBe('');
  });
});

describe('camera handoff after device and route verification', () => {
  it('distinguishes existing hardware, accepted angles, and the approved concealed cable', () => {
    const text = [
      existing,
      cable,
      'Ben: We’ll point the camera down the side path.',
      "Customer: I don't want a shot of the neighbor's window. Can we check the view on my phone?",
      "Ben: Sure, we'll look at it together.",
    ].join('\n');
    const copy = read(text, cameras, [route]);
    expect(copy).toMatch(/existing recorder and powered switch.*attic.*your phone.*side path.*neighbor/);
    expect(read(text, wifi, [route])).toBe('');
    expect(read(existing, [...cameras, work('recorder', 'Closet')])).toBe('');
    expect(read(existing, [...cameras, work('switch', 'Closet')])).not.toContain('powered switch');
    expect(read(existing + '\nOwner: Replace the recorder.', cameras)).toBe('');
    expect(read(existing, cameras, [], 'camera-training')).toBe('');
  });
  it.each([
    { status: 'unknown' },
    { status: 'others' },
    { status: 'reuse' },
    { provisional: true },
    { access: 'open' },
    { access: 'unknown' },
    { room: 'Shed' },
    { room: 'Garage' },
    { cablesPerLocation: 2 },
    { locations: null },
    { evidence: 'We measured the panel.' },
    { endpoint: 'ap' },
  ] as Partial<PrewireRoute>[])('never promises a concealed route for %o', (change) =>
    expect(read(cable, cameras, [{ ...route, ...change }])).toBe(''),
  );
  it('ties replacement to the damaged camera at the agreed view', () => {
    const speech =
      'Customer: I can barely see the driveway.\nBen: Is the garage camera broken?\nOwner: Yes.\nBen: We’ll replace that broken camera.';
    const jobs = [work('camera', 'Garage driveway')];
    expect(read(speech, jobs)).toContain('replacement garage camera');
    expect(read(speech, cameras)).toBe('');
    expect(read(speech + '\nCustomer: Keep the garage camera.', jobs)).toBe('');
  });
  it('requires a unique approved camera pull and installer evidence', () => {
    expect(read(cable, cameras, [route, route])).toBe('');
    for (const t of [
      cable.replace('Installer:', 'Customer:'),
      cable.replace('camera', 'TV'),
      cable.replace("I'll", 'Maybe I’ll'),
      cable + '\nOwner: Skip the new cable.',
      cable + '\nClient: The electrician will pull that cable.',
      cable + '\nManager: Run it outside.',
    ])
      expect(read(t, cameras, [route])).toBe('');
  });
  it('only includes the agreed privacy boundary, protection and shared playback for this installation', () => {
    const jobs = [work('camera', 'Display shelf'), work('camera', 'Display table')];
    expect(read(studio, jobs)).toMatch(
      /existing recorder.*play back.*shelf.*changing area.*platforms.*protective screens/,
    );
    expect(read(studio + '\nOwner: No platforms.', jobs)).not.toContain('screens');
    expect(read(studio + '\nCustomer: No playback.', jobs)).not.toContain('play back');
    expect(read(studio, jobs.slice(1))).not.toMatch(/platforms|changing area/);
  });
  it('keeps responsibility for moving obstructions with the site team when confirmed', () => {
    const positions = [work('camera', 'Arch'), work('camera', 'Service counter')];
    expect(read(bench, positions)).toMatch(/height of the racks.*work surface.*Your team will move/);
    expect(read(bench, positions.slice(1))).toBe('');
    expect(read(bench.replace("That'll work.", 'Is that possible?'), positions)).not.toContain('Your team');
    expect(read(bench + '\nManager: Leave the racks in place.', positions)).toBe('');
  });
});
