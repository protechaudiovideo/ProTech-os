import { describe, expect, it } from 'vitest';
import { cameraAlertScope } from '../../server/proposals/consultations/installation-camera-alerts';

const vehicles = [
  '[01] Owner: Vehicles only on our driveway.',
  '[02] Could you stop the zone at the street?',
  '[03] Traffic passes all night.',
  '[04] Installer: Yes, we can draw a boundary.',
  '[05] That limits the vehicle notifications.',
].join('\n');
const quiet = [
  'Owner: Can the patio camera just record?',
  'The phone gets too many alerts.',
  'Installer: Absolutely.',
].join('\n');
const glare = [
  'Does that fixture stay on overnight?',
  'Owner: It has a motion sensor.',
  'Installer: We’ll check the light for glare.',
  'Owner: What about a picture with the light off?',
  'Installer: The trim might reflect.',
  'Let’s test both ways.',
].join('\n');
const scope = (t: string, rooms = ['West Driveway', 'Covered Patio']) => cameraAlertScope(t, rooms);

describe('location-specific camera requests', () => {
  it('limits the alert zone and ties the other two settings to the agreed view', () => {
    const result = scope([vehicles, quiet, glare].join('\n'));
    expect(result).toHaveLength(3);
    expect(result[0]).toMatch(/driveway.*vehicle alert zone.*road.*passing traffic/);
    expect(result[1]).toMatch(/patio.*record video.*push alerts off/);
    expect(result[2]).toMatch(/patio.*glare.*light on and off/);
    expect(result.join(' ')).not.toMatch(/Owner|Installer|\[|guarantee|never/);
  });

  it('supports direct instructions for other agreed views and preserves independent details', () => {
    const request = 'Please set the camera at the gate to record without notifications.';
    const check = 'We will test the gate camera for glare with the lights on and off.';
    expect(scope([request, check].join(' '), ['North Gate'])).toHaveLength(2);
    expect(scope(check, ['North Gate'])).toHaveLength(1);
    expect(scope([quiet, glare, 'Skip the glare test.'].join('\n'))).toEqual(scope(quiet));
    expect(scope(quiet.replace('patio', 'shelf'), ['Side Door Delivery Shelf'])[0]).toMatch(/shelf.*alerts off/);
  });

  it('distinguishes an equipment correction from a recording restriction', () => {
    expect(scope(quiet + ' No, we need a separate recorder.')).toEqual(scope(quiet));
    expect(scope(quiet + ' No recording after all.')).toEqual([]);
    expect(scope(quiet + ' Stop recording at the patio.')).toEqual([]);
  });

  it.each([
    vehicles.replace('Yes,', 'Perhaps,'),
    vehicles.replace('street', 'garden'),
    vehicles.replace('vehicle notifications', 'headlights'),
    vehicles.replace('Vehicles', 'People'),
    vehicles.replace('the zone', 'the gate zone'),
    vehicles.replace('That limits the vehicle notifications.', 'The gate sends vehicle notifications.'),
    vehicles.replace('our driveway', 'the east driveway'),
    vehicles + ' Include traffic on the road too.',
    vehicles + ' Cancel all vehicle alerts.',
    quiet.replace('Installer:', 'Owner:'),
    quiet.replace('Absolutely.', 'Yes, but only if we have time.'),
    quiet.replace('Absolutely.', ''),
    quiet.replace('Can the', 'Maybe the'),
    quiet.replace('alerts', 'calls'),
    quiet.replace('just record?', 'just record people?'),
    quiet.replace('just record?', 'just record and send notifications?'),
    quiet.replace('just record?', 'just record sound?'),
    quiet + ' Please turn notifications back on.',
    quiet + ' The patio is private.',
    quiet + ' We need consent before recording.',
    quiet + ' Please use the gate instead.',
    quiet + ' Permission to record was denied.',
    'No recording anywhere. ' + quiet,
    quiet.replace('Absolutely.', 'Yes, pending owner approval.'),
    quiet.replace('Absolutely.', 'Yes, at the gate.'),
    quiet.replace('Absolutely.', 'Yes, no recording until we have consent.'),
    'Please record the patio camera without alerts if the owner agrees.',
    'Can the patio camera record without alerts? No. Yes.',
    'Can the patio camera record without alerts? We should get consent first. Yes.',
    'Can the patio camera just record? Phone alerts are disabled on the thermostat. Yes.',
    quiet.replace('The phone gets too many alerts.', 'Is that an alert tone?'),
    quiet + ' Actually, send push alerts for the patio.',
    quiet + ' Please move the patio camera to the kitchen.',
    quiet + ' Keep the patio out of view for privacy.',
    quiet + ' Do not record there.',
    'Please set the patio camera to record only. The kitchen thermostat sends alerts.',
    'Maybe we will test the patio camera for glare with the light on and off.',
  ])('omits an unsupported or changed instruction in %s', (text) => {
    expect(scope(text)).toEqual([]);
  });

  it('refuses missing or ambiguous locations and unrelated lighting checks', () => {
    expect(scope(vehicles, ['Garage'])).toEqual([]);
    expect(scope(quiet, ['West Patio', 'East Patio'])).toEqual([]);
    expect(scope(quiet, [])).toEqual([]);
    expect(scope([quiet, 'Now for the gate camera.', glare].join('\n'))).toEqual(scope(quiet));
    expect(scope([quiet, 'Check the TV.', glare].join('\n'))).toEqual(scope(quiet));
    expect(scope([quiet, glare.replace('both ways', 'later')].join('\n'))).toEqual(scope(quiet));
  });
});
