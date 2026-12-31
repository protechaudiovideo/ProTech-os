import { expect, it } from 'vitest';
import { summarizeFieldWork } from '../../../server/projects/field-report-summary';
import { splitRecording } from '../../../client/src/pages/projects-app/field-reports/record';

it('preserves unclassified work, open questions and the original wording during manual review', () => {
  const notes = [
    'Okay, we installed two theater speakers.', 'The client requested a new patio zone.',
    'We need two brackets.', 'The network drops out.', 'We might have fixed the subwoofer.',
    'The wire is stored above the door.', 'The cable pull went well.', 'The left speaker buzzes.',
    'The sub is in the van.', 'Can John bring the bracket tomorrow?', 'We installed the Denon 3800 in the theater.',
  ];
  const result = summarizeFieldWork([...notes, 'The garage code is 4567.', 'The client paid $50.'].join(' '));
  expect(result).toEqual({ sections:{ notes }, kept:notes.length, filtered:true });
  const many = Array.from({length:240}, (_,i) => 'Checked cable ' + i + '.').join(' ');
  expect(summarizeFieldWork(many).sections.notes?.join(' ')).toEqual(many);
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
