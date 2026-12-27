import {expect,it} from 'vitest';
import {recorderChecklist} from '../../server/proposals/consultations/estimate-ai';
import {excerpts} from '../../server/proposals/consultations/openai-draft';

const first='Wire the detached studio before the insulation goes up.';
const second='Please do not supply any cameras this time.';
const intro='Install one floodlight by the entry.';
const prefix='[00:05:01] | Speaker 3 | ';
const line=prefix+first+' '+second;
const transcript=[intro,first,second];

it('points only the matching timestamped turn back to the complete speech',()=>{
  const notes='Installer recap\n'+line+'\n'+first+'\nNew decision follows.';
  const request=recorderChecklist(notes,transcript);
  expect(request).toEqual(['Installer recap',prefix+'See transcript 2–3',first,'New decision follows.']);
  expect(transcript).toEqual([intro,first,second]);
  expect(recorderChecklist(line.replace('Speaker 3','Hablante N° 7'),transcript))
    .toEqual(['[00:05:01] | Hablante N° 7 | See transcript 2–3']);
});
it.each([
  line.replace('not supply','supply'),
  line.replace('studio','garage'),
  line.replace('Speaker 3','Installation'),
  line+' Install two cameras.',
  first+' '+second,
  'Please order the cameras. '+line,
  'Private comments about the crew. '+line,
])('preserves changed notes or non-transcript entries after filtering',note=>{
  expect(recorderChecklist(note,transcript)).toEqual(excerpts(note));
});
it('preserves short and ambiguous matches and does not copy sensitive speech back',()=>{
  const notes=line+'\n'+prefix+'Yes.\nThe passcode is 1234.';
  expect(recorderChecklist(notes,[first,first,second,'Yes.'])).toEqual(excerpts(notes));
  expect(recorderChecklist(line,[first,second.replace('not supply','supply')])).toEqual(excerpts(line));
  expect(recorderChecklist(notes,transcript).join(' ')).not.toContain('1234');
});
