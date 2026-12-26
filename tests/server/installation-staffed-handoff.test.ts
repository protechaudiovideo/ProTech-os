import { describe, expect, it } from 'vitest';
import type { DraftPlan, PrewireRoute } from '@shared/schema/consultations';
import type { Work } from '../../server/proposals/consultations/installation-scope';
import { visitHandoff } from '../../server/proposals/consultations/installation-visit-handoff';

const tilt = 'We’ll supply the tilt mount and locate the studs.';
const hdmi = 'The in-wall HDMI cable is working.';
const amp = 'We’ll supply a Sonos Amp and connect the existing study speaker wires.';
const speakers = 'Both study speakers tested good.';
const display = [
  'Installer: ' + tilt,
  'Installer: Your TV is on its feet. I tried your Apple TV over HDMI. ' + hdmi,
  'Installer: I’ll set up the Apple TV remote for power and volume.',
  'Installer: Allow two hours with both of us to fit the mount, hang the TV and reconnect it. Then I’ll stay by myself another 45 minutes to set up the remote, check the picture and walk you through it.',
  'Owner: Sounds good.',
  'Installer: You can move the chair without affecting where the TV goes.',
].join('\n');
const audio = [
  'Owner: We have Sonos in the den.',
  'Installer: ' + speakers,
  'Installer: ' + amp,
  'Installer: I’ll add Study to your Sonos system. I’ll check both phones, play music, set a volume limit and show you how to group it with the den.',
  'Installer: Give me ninety minutes total. It’s just me. That covers installing the Amp, connecting the existing pair, setting up the app and going through it with you.',
  'Client: Works for me.',
].join('\n');

function fixture(role: 'mount' | 'amp') {
  const tv = role === 'mount';
  const route: PrewireRoute = {
    endpoint: tv ? 'display' : 'speaker',
    evidence: tv ? hdmi : amp,
    room: 'Study',
    status: tv ? 'unknown' : 'reuse',
    locations: null,
    cablesPerLocation: null,
    path: '',
    access: 'unknown',
    cuts: false,
    transition: false,
  };
  const task = {
    task: 'Additional installation and setup',
    hours: tv ? 1.75 : 1,
    credit: tv ? 1 : 0.5,
    basis: 'Agreed on site.',
  };
  const plan: DraftPlan = {
    title: '',
    summary: '',
    scope: '',
    assumptions: [],
    rooms: ['Study'],
    openQuestions: ['Review fit.'],
    finished: false,
    prewire: [route],
    labor: [{ key: 'task-crew-total', description: task.task, room: '', note: '', hours: task.hours }],
    lines: [
      {
        key: 'item',
        productId: 'catalog-item',
        source: 'catalog',
        sku: 'sku',
        name: tv ? 'Tilt TV Mount' : 'Sonos Amp',
        manufacturer: '',
        category: '',
        model: '',
        quantity: 1,
        system: '',
        room: 'Study',
        note: '',
        imageUrl: '',
        laborHoursPerUnit: task.credit,
        priceCents: 10000,
        costCents: 5000,
        msrpCents: null,
        taxable: true,
      },
    ],
  };
  const job: Work = { role, line: plan.lines[0], units: 1, owned: false, evidence: tv ? tilt : amp, room: 'Study' };
  const summary = tv
    ? 'Tilt mount and Apple TV remote on existing HDMI.'
    : 'Sonos Amp for existing speakers. Check both phones.';
  const run = (text = tv ? display : audio, suggestion = summary) =>
    visitHandoff(plan, [job], [task], text, suggestion);
  return { run, plan, task, job, route };
}

describe('client handoff on a paid visit with one sold item', () => {
  it('keeps the separate setup and training, with no staffing, billing or copied notes', () => {
    const { run, plan, task } = fixture('mount');
    const initial = structuredClone({ plan, task });
    const copy = run(display + '\nOwner: Private code 723921, email client@example.test.');
    expect(copy?.scope).toMatch(/tilting mount.*studs.*hang your existing TV.*reconnect your Apple TV.*in-wall HDMI/);
    expect(copy?.scope).toMatch(
      /Once the TV is in place.*remote for power and volume.*check the picture.*walk you through/,
    );
    expect(JSON.stringify(copy)).not.toMatch(
      /hours?|minutes?|installer|technician|labor|Agreed|723921|example|feet|screws|4K/i,
    );
    expect({ plan, task }).toEqual(initial);
  });

  it('describes only the agreed app and speaker work without manufacturing other sales or settings', () => {
    const { run, plan, task } = fixture('amp');
    const initial = structuredClone({ plan, task });
    const copy = run();
    expect(copy?.scope).toMatch(/Sonos Amp.*existing pair of speakers.*add this room to your Sonos system/);
    expect(copy?.scope).toMatch(/both phones.*playback.*volume limit.*group this room/);
    expect(JSON.stringify(copy)).not.toMatch(/Wi-Fi|shelf|disconnected|staff|installer|hour|minute|den\b/i);
    expect({ plan, task }).toEqual(initial);
    const basic = run(
      audio.replace(/Installer: I’ll add Study.+\n/, ''),
      'Sonos Amp, existing speakers, both phones, Wi-Fi, grouping and volume limit.',
    );
    expect(basic?.scope).toContain('existing pair of speakers');
    expect(basic?.scope).not.toMatch(/phones?|volume limit|group|Sonos system|Wi-Fi/);
  });

  it('allows a witnessed channel check, never labels or an offer to test alone', () => {
    const { run } = fixture('amp');
    const check = [
      'Can I put my tester on the study leads?',
      'Owner: Sure.',
      'Installer: Here goes the left channel. Now the right.',
      'Owner: Those sound great.',
      'Installer: We’ll keep them.',
    ].join('\n');
    expect(run(audio.replace(speakers, check))?.scope).toContain('existing pair');
    expect(run(audio.replace(speakers, 'Study left, study right. Can I test both speakers?'))).toBeUndefined();
    expect(run(audio.replace(speakers, check.replace('Now the right.', '')))).toBeUndefined();
    expect(run(audio.replace(speakers, 'Both garage speakers tested good.'))).toBeUndefined();
    expect(run(audio.replace(speakers, 'Both study speakers should work.'))).toBeUndefined();
  });

  it.each(['amp', 'mount'] as const)(
    'rejects absent, stale, held, underfunded or unrelated evidence for %s',
    (role) => {
      const variants: ((f: ReturnType<typeof fixture>) => void)[] = [
        (f) => {
          f.job.owned = true;
        },
        (f) => {
          f.job.line.priceCents = 0;
        },
        (f) => {
          f.job.units = 2;
        },
        (f) => {
          f.job.line.note = 'Optional alternative';
        },
        (f) => {
          f.job.evidence = 'Some other call';
        },
        (f) => {
          f.job.line.laborHoursPerUnit = 0;
        },
        (f) => {
          f.plan.labor.length = 0;
        },
        (f) => {
          f.plan.labor[0].key = 'task-other';
        },
        (f) => {
          f.plan.labor[0].room = 'Garage';
        },
        (f) => {
          f.task.basis = 'Held for manual review';
        },
        (f) => {
          f.task.credit += 0.25;
        },
        (f) => {
          f.task.hours = f.plan.labor[0].hours = 0.25;
        },
        (f) => {
          f.route.status = 'new';
        },
        (f) => {
          f.route.room = 'Loft';
        },
        (f) => {
          f.route.evidence = role === 'mount' ? 'Sounds good.' : 'Works for me.';
        },
        (f) => {
          f.route.provisional = true;
        },
        (f) => {
          f.route.access = 'blocked';
        },
        (f) => {
          f.plan.lines.push({ ...f.job.line, key: 'other' });
        },
      ];
      for (const change of variants) {
        const f = fixture(role);
        change(f);
        expect(f.run()).toBeUndefined();
      }
    },
  );

  it('respects reversals, speaker roles, incomplete handoffs and failed hookups', () => {
    const { run } = fixture('mount');
    for (const change of [
      'Skip remote training.',
      'Do not hang the TV.',
      'The cable failed.',
      'Cancel the visit.',
      'Leave the remote for later.',
      'I’ll supply my own mount.',
    ])
      expect(run(display + '\nOwner: ' + change)).toBeUndefined();
    expect(run(display.replace('Sounds good.', 'I’ll think about it.'))).toBeUndefined();
    expect(run(display.replace('Installer: Your TV', 'Owner: Your TV'))).toBeUndefined();
    expect(run(display.replace('walk you through it', 'label the cable'))).toBeUndefined();
    expect(run(display.replace('your Apple TV over HDMI', 'an antenna'))).toBeUndefined();
    const { run: music } = fixture('amp');
    for (const change of [
      'Cancel the Amp.',
      'No phone setup.',
      'One speaker is broken.',
      'Forget about the group lesson.',
      'I’ll buy the amplifier.',
    ])
      expect(music(audio + '\nOwner: ' + change)).toBeUndefined();
    expect(music(audio + '\nInstaller: We’ll keep the study pair disconnected.')).toBeUndefined();
  });
});
