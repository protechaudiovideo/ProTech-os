import {it,expect} from 'vitest';
import {scopes,sourceSql} from '../../../server/datamove/owner-snapshot';
it('reads only only authorized timeclock columns',()=>{
  expect(Object.keys(scopes)).toEqual(['timeclock']);
  const app='timeclock';
  for(const table of scopes[app]){
    const query=sourceSql(app,table);
    expect(query).not.toMatch(/password|api_key|access_token|outbox|wise_recipient|inventory/i);
  }
  expect(()=>sourceSql('timeclock','wise_recipients')).toThrow();
});
