import { describe, expect, it } from 'vitest';
import { designStandards, selectStandards } from '../../server/proposals/consultations/standards-library';

describe('reviewed estimating standards', () => {
  it('requires the rack illustration separately from the catalog image and retains model and source checks', () => {
    const standard = designStandards.principles.N7;
    expect(standard).toContain('official image on white');
    expect(standard).toContain('exact product page and manuals');
    expect(standard).toContain('reviewed flat Rack Builder illustration');
    expect(standard).toContain('incomplete while rack artwork is pending');
    expect(selectStandards('Create a new catalog entry for a shelf device.').text).toContain(standard);
    const rack = selectStandards('Install a Sonos Amp in the rack.');
    expect(rack.text).toContain(standard);
    expect(rack.text).toContain('Strong 2U shelf (SR-SHELF-2U)');
  });
  it('links every reviewed rule and training lesson without shipping source records', () => {
    const { applications, principles, lessons } = designStandards;
    expect(applications).toHaveLength(15);
    expect(Object.keys(principles)).toHaveLength(50);
    expect(Object.keys(lessons)).toHaveLength(41);
    for (const field of ['principles', 'lessons'] as const) {
      expect(new Set(applications.flatMap((app) => app[field] as string[]))).toEqual(
        new Set(Object.keys(designStandards[field])),
      );
    }
    for (const app of applications) {
      expect(Object.keys(app).sort()).toEqual(['lessons', 'principles', 'rule', 'skus', 'topic']);
    }
    expect(JSON.stringify(designStandards)).not.toMatch(/https?:|@|\b[QP]-\d+|\bB\d{2}\b|\.mp4|\.mov|Lynk Audio/i);
  });

  it('does not treat transcription speaker labels as audio equipment', () => {
    const output = selectStandards('Speaker 1: Install lighting controls.\nSpeaker 2: Agreed.');
    expect(output.topics).not.toContain('Speakers and amplification');
    expect(output.skus).toEqual([]);
  });

  it('distinguishes a whole-visit hold from a limited exclusion or an instruction not to send', () => {
    expect(selectStandards("Install ceiling speakers. Don't quote me on that, but it was around nine hundred.").skus).toContain('D85');
    expect(selectStandards('No proposal.').hold).toBe(true);
    expect(selectStandards('Notes only. Actually create a proposal.').hold).toBe(false);
    expect(selectStandards('Quote Wi-Fi. No quote for cameras.').hold).toBe(false);
    expect(selectStandards('Prepare a proposal. Do not send the proposal.').hold).toBe(false);
  });

  it('narrows by application, explicit model and outdoor rating', () => {
    expect(selectStandards('Install indoor Araknis access points').skus).toEqual(['AN-520-AP-I']);
    expect(selectStandards('Use indoor Araknis Wi-Fi 7').skus).toEqual(['AN-530-AP-I']);
    expect(selectStandards('Outdoor Araknis access points').skus).toEqual(['AN-520-AP-O']);
    expect(selectStandards('One isolated gap needs an Araknis access point.').skus).toEqual(['AN-320-AP-I']);
    expect(selectStandards('Outdoor Araknis Wi-Fi 7').skus).toEqual([]);
    expect(selectStandards('UniFi Wi-Fi. No cameras.').skus).toEqual([]);
    expect(selectStandards('Mount an indoor television').skus).toEqual(['SAN-VDLT17-B1']);
  });

  it('respects speaker exclusions, reuse, optional work, later reversals and design-only visits', () => {
    const start = 'Install ceiling speakers. ';
    expect(selectStandards(start).skus).toEqual(['D85']);
    for (const change of [
      'No speakers.',
      'Speakers excluded.',
      'Reuse ceiling speakers.',
      'Client-supplied speakers.',
      'Future ceiling speakers only.',
      'Speakers by others.',
      'No proposal.',
      'Design fee only.',
    ]) {
      expect(selectStandards(start + change).skus, change).toEqual([]);
    }
    expect(selectStandards('No speakers. Actually add D87 ceiling speakers.').skus).toEqual(['D87']);
    expect(selectStandards('Prewire for future ceiling speakers').skus).toEqual([]);
    expect(selectStandards('Commercial restaurant ceiling speakers').skus).toEqual([]);
  });

  it('distinguishes audio transport, compatible mounts and recorders from unnecessary equipment', () => {
    const audio = selectStandards('Control4 wireless audio with a remote amplifier. Sonos Arc.');
    expect(audio.skus).toEqual([]);
    expect(audio.text).toContain('source selection, transport, sync');
    const security = selectStandards('Install white UniFi G6 Pro Turret cameras');
    expect(security.skus).toEqual(['UVC-G6-Pro-Turret', 'UACC-Camera-JB-W']);
    expect(security.text).toContain('retention');
    expect(selectStandards('Smart door lock').skus).toEqual([]);
    expect(selectStandards('New rack.').skus).not.toContain('WB-800-FP');
  });

  it('uses current crew policy and requires approval without exposing conversation text', () => {
    const output = selectStandards('Prewire CAT6 drops. Private_identifier. Add SUPERSECRET-123.');
    expect(JSON.stringify(output)).not.toMatch(/Private_identifier|SUPERSECRET/i);
    expect(output.text).toContain('current approved crew rate');
    expect(output.text).not.toMatch(/\$|295|250/);
    expect(output.text).toContain('15 crew minutes per extra cable');
    expect(output.text).toContain('Exclude patch and paint');
    expect(output.text).toContain('Require approval');
    expect(output.skus).toEqual(['NST-CAT6-1000-BLU']);
  });

  it('keeps multi-system prompts bounded, deterministic and deduplicated with no query reflection', () => {
    const input =
      'Indoor Araknis Wi-Fi 6 access points, network switch and router. UniFi G6 Pro turret cameras. ' +
      'Install a new rack. Wall mount a TV. Ceiling speakers and Control4 audio. Alarm with contacts and glass break. ' +
      'CAT6 prewire. Lighting controls. Change order.';
    const first = selectStandards(input);
    expect(first.topics).toHaveLength(15);
    expect(first.text.length).toBeLessThanOrEqual(3500);
    expect(new Set(first.skus).size).toBe(first.skus.length);
    expect(selectStandards(input.repeat(50))).toEqual(first);
  });
});
