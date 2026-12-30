import { expect, it } from 'vitest';
import { summarizeFieldWork } from '../../../server/projects/field-report-summary';
import { splitRecording } from '../../../client/src/pages/projects-app/field-reports/record';

it('keeps visit facts, open work, parts and proposed changes distinct', () => {
  const result = summarizeFieldWork([
    'Okay, we installed two theater speakers.', 'We installed two theater speakers.',
    'The client requested a new patio zone.', 'We still need to test the projector.',
    'We need two brackets.', 'The network drops out.', 'We might have fixed the subwoofer.',
    'My lunch was good.', 'The garage code is 4567.', 'The client paid $50.',
    'The wire is stored above the door.', 'The cable pull went well.',
  ].join(' '));
  expect(result.sections).toEqual({
    done:['we installed two theater speakers.'],
    changes:['The client requested a new patio zone.'],
    left:['We still need to test the projector.'],
    parts:['We need two brackets.'],
    didntGoWell:['The network drops out.'],
    notes:['We might have fixed the subwoofer.','The wire is stored above the door.'],
    wentWell:['The cable pull went well.'],
  });
  expect(result.kept).toBe(8);
});
it('keeps all samples in a 10 minute recording including the end and fits each upload',async()=>{
  const frame=new Int16Array(640).fill(500);
  const frames=Array.from({length:15000},(_,i)=>i>2220&&i<2230?new Int16Array(640):frame);
  const clips=splitRecording(frames);
  expect(clips.length).toBeGreaterThan(6);
  expect(clips[0].size).toBeLessThan(2400*1280);
  expect(clips.reduce((n,c)=>n+c.size-44,0)).toBe(16000*600*2);
  for (const clip of clips) {
    expect(clip.size).toBeLessThan(3400000);
    const header=new DataView(await clip.slice(0,44).arrayBuffer());
    expect(header.getUint32(24,true)).toBe(16000);
    expect(header.getUint32(40,true)).toBe(clip.size-44);
  }
});
