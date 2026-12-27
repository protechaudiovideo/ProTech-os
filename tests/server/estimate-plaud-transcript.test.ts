import { expect, it } from 'vitest';
import { cleanTranscript, speakerChanges } from '../../server/proposals/consultations/design';
import { estimateTranscript, missingPlaudEvidence } from '../../server/proposals/consultations/plaud-evidence';
import { adjacentTurns, selfApproval } from '../../server/proposals/consultations/order-veto';

it('preserves the spoken sequence and distinguishes agreement from the proposer continuing', () => {
  const raw = [
    'Speaker 03 00:03', 'We could add a display.', 'Speaker 03 (0:00:07)', 'Use the bright one.',
    'Speaker 1 [00:00:18.342]', '', 'Please include it.', 'Speaker 3 01:31:55,661', 'Understood.',
  ].join('\r\n');
  const text = estimateTranscript(raw);
  const lines = cleanTranscript(text);
  expect(lines).toEqual(['We could add a display.', 'Use the bright one.', 'Please include it.', 'Understood.']);
  expect(speakerChanges(text,lines)).toBe('1=S3 3=S1 4=S3');
  expect(selfApproval(text,lines[0],lines[1],true)).toBe(true);
  expect(selfApproval(text,lines[1],lines[2],true)).toBe(false);
  expect(adjacentTurns(text,lines[1],lines[2])).toBe(true);
  expect(estimateTranscript(text)).toBe(text);
});

it('keeps withheld speech out of the model but prevents an approval across it', () => {
  const raw = 'Speaker 1 00:00:02\nWe can install a monitor.\nSpeaker 2 00:00:17\nOur budget is private.\nSpeaker 2 00:00:19\nYes, please.';
  const text = estimateTranscript(raw);
  const lines = cleanTranscript(text);
  expect(lines).toEqual(['We can install a monitor.', 'Yes, please.']);
  expect(adjacentTurns(text,lines[0],lines[1])).toBe(false);
  expect(missingPlaudEvidence({
    source:'plaud', transcript:'Speaker 1 00:00:04\nMy budget is private.\nSpeaker 2 00:00:13\nDealer cost is $80.',
    summary:'Assess monitor installation.', segments:[],
  })).toContain('complete transcript');
});

it('keeps a list introduced within a turn with the same speaker', () => {
  const text = estimateTranscript('Speaker 2 00:21\nYes. These locations: deck and patio.\nSpeaker 3 00:37\nGot that.');
  expect(speakerChanges(text,cleanTranscript(text))).toBe('1=S2 3=S3');
});

it.each([
  'Speaker 1 (timing omitted)\nDo it.\nSpeaker 2 (timing omitted)\nConfirmed.',
  'Speaker 1 (01:34\nGo ahead.\nSpeaker 2 00:00:19\nLeave this alone.',
  'Speaker 1 01:62\nGo ahead.\nSpeaker 2 00:00:19\nLeave this alone.',
  'Speaker 1 01:34\nOwner: Supply a mount.\nSpeaker 2 00:00:19\nAgreed.',
  'Speaker 1 01:34\nSpeaker 2 00:00:19\nAgreed.',
  'Speaker 1 19:27\nOur old audio rack.\nSpeaker 1 22:30\nA replacement.',
  'Speaker 1: Install a stereo.\nSpeaker 2: Agree.',
  'Speaker 1 15:00 near the door\nSpeaker 2 17:00 near the desk',
])('avoids inventing a speaker in an ambiguous export (%#)', raw => {
  expect(estimateTranscript(raw)).toBe(raw);
});
