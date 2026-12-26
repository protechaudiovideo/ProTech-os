import { describe, expect, it } from 'vitest';
import { siteResponsibilities } from '../../server/proposals/consultations/installation-site-scope';
import type { Work } from '../../server/proposals/consultations/installation-scope';

function item(role: Work['role'], name: string = role, room = 'A'): Work {
  return {
    role,
    room,
    owned: false,
    units: 1,
    evidence: '',
    line: {
      key: role,
      name,
      room,
      quantity: 1,
      source: 'pricelist',
      productId: role,
      manufacturer: '',
      sku: '',
      model: '',
      category: '',
      system: '',
      note: '',
      taxable: true,
      priceCents: 100,
      costCents: 50,
      msrpCents: null,
      laborHoursPerUnit: 1,
      imageUrl: '',
    },
  };
}

function notes(text: string, rows: Work[], services: string[] = []) {
  const result: string[] = [];
  siteResponsibilities(
    rows,
    (_, note) => result.push(note),
    (key) => services.includes(key),
    text,
  );
  return result.join(' ');
}

describe('installation timing and access', () => {
  const notice =
    'Installer: Taking the internet offline can interrupt work. I’d like to coordinate that with you. ' +
    'We need a window. Owner: Absolutely. Give us three days’ notice.';
  const priority =
    'Builder: We need the section above the workshop before the rest. Installer: Okay. ' +
    'We’re running our low-voltage wiring. Coordinate with the foreman before they close in above the workshop.';
  const arm = item('mount', 'Full motion TV mount');
  const clearance =
    'Installer: You need to pull it out before you turn the screen. The shelf is in the way. ' +
    'Owner: We’ll move the cabinet.';

  it('keeps advance coordination without promising a notice period or downtime', () => {
    expect(notes(notice, [item('ap')], ['radio-tuning'])).toBe(
      'We’ll coordinate any planned internet interruption with you in advance. We’ve noted your request for three days’ notice.',
    );
    expect(notes(notice, [item('router')], ['network'])).toContain('in advance');
    expect(notes(notice, [item('ap')])).toBe('');
    expect(notes(notice.replace('three days', 'a couple days'), [item('ap')], ['radio-tuning'])).toContain(
      'request for a couple of days’ notice',
    );
    expect(notes(notice + ' Give us four days’ notice.', [item('ap')], ['radio-tuning'])).not.toContain('days’ notice');
    expect(notes(notice, [item('wire')], ['network'])).toBe('');
    for (const text of [
      notice.replace('internet offline', 'television offline'),
      notice.replace('Installer:', 'Electrician:'),
      notice.replace('I’d like to', 'I might'),
      notice.replace('Give us', 'Maybe give us'),
      notice + ' Skip the notice.',
      notice + ' No advance notice needed.',
      notice + ' Our provider will notify us.',
      notice.replace('Absolutely', 'Yes, if possible'),
      notice + ' Cancel that.',
      'Private: ' + notice,
      'Owner: Give me notice before taking the internet down.',
    ])
      expect(notes(text, [item('ap')], ['radio-tuning']), text).toBe('');
  });

  it('keeps a confirmed wiring priority when the same section closes early', () => {
    const cable = [item('wire')];
    expect(notes(priority, cable, ['cable'])).toBe(
      'We’ll prioritize the wiring above the workshop before that section closes.',
    );
    expect(notes(priority, cable)).toBe('');
    expect(notes(priority.replaceAll('workshop', 'rare room'), cable, ['cable'])).toBe(
      'We’ll prioritize wiring in the section that closes first.',
    );
    expect(notes(priority, [item('termination')], ['cable'])).toBe('');
    for (const text of [
      priority.replace('Okay', 'Maybe'),
      priority.replace('Okay', 'Okay, if available'),
      priority
        .replace('the workshop before', 'the west workshop before')
        .replace('the workshop.', 'the east workshop.'),
      priority.replace('We’re running', 'Maybe we’re running'),
      priority.replace('We’re running', 'They’re running'),
      priority.replace('above the workshop.', 'above the addition.'),
      priority.replace('We need', 'If approved, we need'),
      priority + ' Skip the early wiring.',
      priority + ' The builder canceled the priority.',
      priority + ' The electrician will wire first.',
      priority + ' Actually, hold off.',
    ])
      expect(notes(text, cable, ['cable']), text).toBe('');
  });

  it('adds furniture clearance only for one matched moving mount and an explicit travel restriction', () => {
    const tv = item('tv');
    expect(notes(clearance, [tv, arm])).toContain('turn clear of the furniture');
    expect(notes(clearance, [tv, arm])).toMatch(/final position.*fold back, extend and turn/);
    for (const rows of [
      [tv, item('mount', 'Tilt mount')],
      [tv, item('mount', 'Articulating mount', 'B')],
      [tv, arm, arm],
      [tv, tv, arm],
    ])
      expect(notes(clearance, rows)).not.toContain('turn clear');
    for (const text of [
      clearance.replace('Owner:', 'Installer:'),
      clearance.replace('shelf', 'box'),
      clearance + ' Skip the clearance check.',
      clearance + ' Leave the cabinet where it is.',
      clearance.replace('Installer:', 'Owner:'),
      'Owner: We’ll move the cabinet.',
    ])
      expect(notes(text, [tv, arm]), text).not.toContain('turn clear');
  });
});
