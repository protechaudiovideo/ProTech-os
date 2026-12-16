import { describe, expect, it } from 'vitest';
import { excludedAppointment, type InviteDetails } from '../../server/autosms/exclusions';

const appointment = { rawTitle: 'Consultation – Lee', rawDescription: 'Meeting 215-555-0100', rawLocation: '12 Pine St' };

describe('Auto SMS appointment exclusions', () => {
  it.each([
    { rawTitle: 'HBA board breakfast' },
    { rawTitle: 'h.b.a. committee' },
    { rawDescription: 'Meeting for Home Builders Association of the Valley' },
    { rawLocation: 'HBA offices' },
    { rawLocation: 'Online' },
    { rawTitle: 'Virtual consult' },
    { rawDescription: 'Join Zoom Meeting\n+1 (215) 555-0101' },
    { rawDescription: 'Click <a href="https://us02web.zoom.us/j/123456789">here</a>' },
    { rawDescription: 'https://teams.microsoft.com/l/meetup-join/example' },
    { rawDescription: 'https://meet.google.com/abc-defg-hij' },
    { rawLocation: 'Microsoft Teams' },
    { rawLocation: 'https://example.webex.com/meet/host' },
    { rawDescription: 'Online&nbsp;meeting' },
    { status: 'skipped' },
  ])('blocks %j before looking at the appointment type or phone', fields => {
    expect(excludedAppointment({ ...appointment, ...fields })).toBe(true);
  });

  it('recognizes signals present only in the invitation or calendar', () => {
    const invites: InviteDetails[] = [
      { organizer: { displayName: 'HBA Events' } },
      { creator: { email: 'staff@hba.example' } },
      { hangoutLink: 'https://meet.google.com/abc-defg-hij' },
      { conferenceData: { entryPoints: [{ entryPointType: 'video', uri: 'https://example.invalid/123' }] } },
      { conferenceData: { conferenceSolution: { name: 'Google Meet' } } },
    ];
    for (const invite of invites) expect(excludedAppointment(appointment, invite)).toBe(true);
    expect(excludedAppointment(appointment, {}, 'HBA Chapter')).toBe(true);
  });

  it.each(['Meeting at residence', 'Service call for remote control', 'Install Teams room speakers',
    'Project for Ashbank: add optical zoom', 'Two installation teams', 'Replace virtual surround receiver'])(
    'keeps normal appointments: %s', rawDescription => {
      expect(excludedAppointment({ ...appointment, rawDescription }, { conferenceData: {} })).toBe(false);
    });
});
