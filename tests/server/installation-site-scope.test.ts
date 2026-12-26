import { describe, expect, it } from 'vitest';
import { siteResponsibilities } from '../../server/proposals/consultations/installation-site-scope';
import type { Work } from '../../server/proposals/consultations/installation-scope';

function item(role: Work['role'], room = 'A'): Work {
  return {
    role,
    room,
    owned: false,
    units: 1,
    evidence: '',
    line: {
      key: role,
      name: role,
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

const tv = [item('tv'), item('mount')];
const panel = [item('patch'), item('wallRack')];
function scope(text: string, jobs = tv, services: string[] = []) {
  const notes: string[] = [];
  siteResponsibilities(
    jobs,
    (heading, note) => {
      expect(heading).toBe('Before Installation');
      notes.push(note);
    },
    (key) => services.includes(key),
    text,
  );
  return notes.join(' ');
}

describe('site responsibilities for the installed work', () => {
  const trades = 'The builder will provide the wall backing. The electrician will supply power. ';
  const plans = 'We’ll mark the outlets and backing before the walls close.';
  const board = 'The builder will install the mounting board. Our electrician is providing power.';
  it('separates the agreed plan marks from the work the builder and electrician provide', () => {
    const result = scope(trades + plans, [item('projector'), item('projectorMount')], ['cable']);
    expect(result).toContain('Before the walls close');
    expect(result).toContain('builder provides the backing');
    expect(result).toContain('electrician supplies power');
    expect(scope(trades, tv, ['cable'])).not.toContain('we’ll mark');
    expect(scope(plans, tv, ['cable'])).toBe('');
    expect(scope(trades + plans)).toBe('');
    expect(scope(trades + plans, [item('mount'), item('tv', 'B')], ['cable'])).toBe('');
  });

  it('omits a disputed, conditional or withdrawn assignment', () => {
    for (const text of [
      'Maybe ' + trades,
      'If approved, ' + trades,
      'Private note: ' + trades,
      trades + 'Cancel the backing.',
      trades + 'The electrician won’t supply power.',
      trades + 'ProTech will install the backing.',
      trades + 'Cancel the power work.',
      'We will supply power. ' + trades,
      trades + 'We will supply power.',
      trades + 'Actually the electrician will provide the backing.',
    ])
      expect(scope(text, tv, ['cable']), text).toBe('');
  });

  it('requires installed passive hardware and a wiring task before referring to the board and trim', () => {
    const text = board + ' We will coordinate with the carpenter about trim.';
    expect(scope(text, panel, ['cable'])).toMatch(/mounting board.*trim.*supply power/);
    expect(scope(text, panel)).toBe('');
    expect(scope(text, [item('patch')], ['cable'])).toBe('');
    expect(scope(text + ' Skip the trim coordination. Leave the board out.', panel, ['cable'])).toMatch(
      /^Your electrician/,
    );
  });

  it('lists only the belongings the owner agreed to clear', () => {
    const prep = 'Owner: I’ll move the cabinet, mirror, clock and fragile items before you arrive.';
    expect(scope(prep)).toMatch(/furniture.*mirror.*clock.*fragile items/);
    expect(scope(prep + ' Leave the mirror up.')).not.toContain('mirror');
    expect(scope(prep + ' Cancel that.')).toBe('');
    expect(scope(prep, [])).toBe('');
    expect(scope(prep, panel, ['cable'])).toBe('');
    expect(scope('Installer: I’ll move the mirror.')).toBe('');
    expect(scope('Owner: We will move the furniture if needed.')).toBe('');
    expect(scope('Owner: I’ll move the clock. Installer: We will move the clock instead.')).toBe('');
  });

  it('distinguishes the mounting area from objects the owner will move', () => {
    expect(scope('Owner: I’ll move the cabinet under the clock.')).not.toContain('clock');
    for (const text of [
      'Owner: We will move the TV from the cabinet.',
      'Owner: I will move the game console.',
      'Owner: I will move the clock. Don’t move it.',
      'Owner: I’ll move the bench. Installer: I will move the bench.',
      'Owner: I will move the clock. I changed my mind.',
      'Installer: We will move the mirror out of the way for you. Owner: Yes.',
      'Installer: Can you move the mirror out of the way? Installer: Yes.',
      'Owner: Can you move the mirror out of the way? Installer: Sure.',
    ])
      expect(scope(text, tv, ['relocation']), text).toBe('');
  });

  it('requires a clear reply for a relocation request and honors a later correction', () => {
    const request = 'Installer: Can you move the mirror out of the way before we arrive?\nOwner: ';
    const read = (answer: string) => scope(request + answer, tv, ['relocation']);
    expect(read('Yes.')).toContain('mirror');
    expect(read('Yes, but only if there is space.')).toBe('');
    expect(read('Maybe.')).toBe('');
    expect(read('Yes. Actually leave the mirror in place.')).toBe('');
    expect(read('Yes. Cancel the mirror move.')).toBe('');
    expect(scope(request + 'Yes.')).toBe('');
  });

  it('does not assign owner coordination or a conditional offer to the installer', () => {
    expect(scope('Owner: I’ll coordinate with the carpenter about the trim.', panel, ['cable'])).toBe('');
    expect(scope('Installer: We’ll check with the builder after trim.', panel, ['cable'])).toBe('');
    expect(scope(trades + 'Owner: We will mark the outlets and backing before drywall.', tv, ['cable'])).not.toContain(
      'we’ll mark',
    );
    const request = 'Installer: If the bid is approved, can you move the mirror out of the way? Owner: Yes.';
    expect(scope(request, tv, ['relocation'])).toBe('');
  });

  it('retains the request for advance notice only when the installer accepts it', () => {
    const exchange =
      'Installer: We can check with your electrician. Owner: If the outlet needs to move I want my electrician to do it. ' +
      'Let me know before installation. ';
    expect(scope(exchange + 'Installer: Yes.')).toContain('review outlet locations');
    expect(scope(exchange + 'Owner: Yes.')).toBe('');
    expect(scope(exchange + 'Installer: Maybe.')).toBe('');
    expect(scope(exchange + 'Installer: Yes. Actually forget the outlet change.')).toBe('');
  });

  it('keeps electrical changes separate from drywall and painting assignments', () => {
    const outlet = 'My electrician will move the outlet.';
    const finish = 'Our trades will handle the patching and painting.';
    expect(scope(outlet + ' ' + finish)).toMatch(/electrician.*outlet.*trades.*painting/);
    expect(scope('Could ' + outlet + '?')).toBe('');
    expect(scope(outlet + ' The outlet will stay where it is.')).toBe('');
    expect(scope(finish + ' Actually ProTech will handle the painting.')).toBe('');
    expect(scope('Private: ' + finish)).toBe('');
    expect(scope('The electrician is doing the lights.')).toBe('');
    expect(scope('The electrician will move the outlet cover.')).toBe('');
    expect(scope('The electrician will move the low voltage outlets.')).toBe('');
    expect(scope('Owner: We do not handle patching or painting. Installer: Yes.')).toBe('');
    const excluded = 'Installer: We do not handle patching or painting.\nOwner: ';
    expect(scope(excluded + 'Understood.')).toContain('separate from our installation');
    expect(scope(excluded + 'No.')).toBe('');
    expect(scope(excluded + 'Okay. We will handle the patching.')).toBe('');
  });
});
