import { describe, expect, it } from 'vitest';
import type { DraftPlan, PrewireRoute } from '@shared/schema/consultations';
import { installationLabor } from '../../server/proposals/consultations/installation-labor';

function alarmPlan(): DraftPlan {
  return {
    title: '',
    summary: '',
    scope: '',
    assumptions: [],
    openQuestions: [],
    rooms: ['Landing'],
    labor: [],
    finished: true,
    lines: [
      {
        name: 'Security panel',
        key: 'panel',
        productId: 'panel',
        source: 'catalog',
        manufacturer: '',
        model: '',
        sku: '',
        category: 'Security',
        system: 'Alarm',
        room: 'Landing',
        quantity: 1,
        laborHoursPerUnit: 2.5,
        priceCents: 1000,
        costCents: 500,
        msrpCents: null,
        taxable: true,
        imageUrl: '',
        note: '',
      },
    ],
  };
}

describe('Alarm practice in the agreed scope', () => {
  const lesson = 'Walk the homeowners through arming and disarming, then have each person practice.';
  const demo = 'With the owners present, set the entry delay and demonstrate the arming modes.';
  const spoken = "I'll have both of you do it a few times.";
  const modes = "We'll set it up with you so in Stay the doors are protected and you can arm Away when you leave.";

  it('accepts guided practice and an attended demonstration in either order and counts them once', () => {
    for (const scope of [
      lesson,
      demo,
      'Demonstrate arming and disarming with the owners.',
      'Walk both owners through arming, disarming and the chime.',
      'Walk the route to the panel with both owners, then demonstrate the keypad and arming modes.',
      lesson + ' ' + demo,
    ]) {
      expect(installationLabor(alarmPlan(), modes + ' ' + spoken, scope), scope).toMatchObject([
        { key: 'alarm-training', target: 0.5 },
      ]);
    }
  });

  it('allows a staff code lesson across turns only within the alarm discussion', () => {
    const work = 'Show staff how to arm the panel and manage individual codes.';
    const start = 'We will check the alarm sensors. ';
    const conversation =
      'What happens to the number when an employee leaves? Give everybody their own. ' +
      'We will show you how to add a user and remove them.';
    const tasks = (s: string) => installationLabor(alarmPlan(), s, work).map(t => t.key);
    expect(tasks(start + conversation)).toEqual(['alarm-training']);
    expect(tasks(conversation)).toEqual([]);
    expect(tasks(start + 'For the cameras. ' + conversation)).toEqual([]);
    expect(tasks(start + conversation + ' Cancel the training.')).toEqual([]);
  });

  it('requires user instruction in the scope and independent evidence of the alarm lesson', () => {
    for (const scope of [
      'Walk to the panel with the owners to set the entry delay.',
      'Walk both owners to the panel before arming.',
      'Test arming and disarming with the owners.',
      'Walk-test the motion sensor with the owners in Stay and Away.',
      'Walk the homeowners through the chime. Test arming and disarming.',
      'Show both owners the Wi-Fi codes.',
      'Demonstrate arming modes on the bench.',
      'If requested, ' + lesson,
    ]) {
      expect(installationLabor(alarmPlan(), spoken, scope), scope).toEqual([]);
    }
    for (const text of [
      'Test the alarm and verify monitoring.',
      'Teach both owners to charge the shades.',
      'Try the new remote. ' + spoken,
      'Maybe we can practice arming.',
      'Could you practice arming?',
    ]) {
      expect(installationLabor(alarmPlan(), text, lesson), text).toEqual([]);
    }
    const plan = alarmPlan();
    plan.lines[0].name = 'Network switch';
    expect(installationLabor(plan, modes, demo)).toEqual([]);
  });

  it('honors cancellations in either source, independently of monitoring', () => {
    for (const stop of [' Cancel that.', ' Skip the arming demonstration.', ' Defer the alarm training.']) {
      expect(installationLabor(alarmPlan(), modes + stop, demo)).toEqual([]);
      expect(installationLabor(alarmPlan(), modes, demo + stop)).toEqual([]);
    }
    expect(installationLabor(alarmPlan(), modes + ' Skip monitoring.', demo)).toHaveLength(1);
  });
});

describe('A short panel lead following a physical power and routing check', () => {
  const evidence = "We'll make sure we can pull the short power wire up the wall.";
  const panel = 'Install the security panel. ';
  const wiring = 'Verify continuous power and check the wire path before routing the panel lead.';
  const route: PrewireRoute = {
    room: 'Landing',
    endpoint: 'other',
    status: 'unknown',
    access: 'finished',
    locations: null,
    cablesPerLocation: null,
    path: '',
    cuts: false,
    transition: false,
    evidence,
  };
  function services(scope: string, text = evidence, routes: PrewireRoute[] = [route]) {
    return installationLabor({ ...alarmPlan(), prewire: routes }, text, scope);
  }

  it('accepts either order and a panel model reference, while keeping a single provisional allowance', () => {
    for (const scope of [
      panel + wiring,
      'Mount a PROA7PLUS touchscreen. ' + wiring,
      panel + 'Check the wall route and verify the power source before installing.',
      panel + 'Confirm the wire path and available power before pulling the panel lead.',
    ]) {
      expect(services(scope), scope).toMatchObject([{ key: 'panel-lead', target: 0.5 }]);
    }
  });

  it('does not infer a short lead from a check alone, a different device, or an approval condition', () => {
    for (const scope of [
      panel + 'Check continuous power and confirm the wire path.',
      panel + 'Check power before routing the panel lead.',
      panel + 'Check the wire path before routing the panel lead.',
      panel + 'Verify power and the wire path before routing the patch panel lead.',
      panel + 'Install the network switch. ' + wiring,
      panel + 'If approved, ' + wiring,
      panel + wiring + ' The panel lead requires owner approval.',
      panel + wiring + ' The electrician will run the panel lead.',
      panel + wiring + ' Cancel that.',
      panel + wiring + ' No panel lead.',
    ]) {
      expect(services(scope), scope).toEqual([]);
    }
    expect(services(panel + wiring, evidence + ' Skip the panel lead.')).toEqual([]);
    expect(services(panel + wiring, evidence + ' Use a 120V panel lead.')).toEqual([]);
  });

  it('requires a single, same-room, unblocked route with the quoted work in the recording', () => {
    for (const routes of [
      [],
      [route, route],
      [{ ...route, room: 'Hall' }],
      [{ ...route, locations: 2 }],
      [{ ...route, cablesPerLocation: 2 }],
      [{ ...route, access: 'blocked' as const }],
      [{ ...route, evidence: 'Run the panel power cable.' }],
      [{ ...route, status: 'others' as const }],
      [{ ...route, status: 'new' as const }],
    ]) {
      expect(services(panel + wiring, evidence, routes)).toEqual([]);
    }
    for (const text of [
      'There is an outlet nearby.',
      'We will pull the television power wire.',
      'The electrician will run the power cable.',
      'We might pull the power wire.',
    ]) {
      expect(services(panel + wiring, text, [{ ...route, evidence: text }])).toEqual([]);
    }
  });
});
