import {it,expect} from 'vitest';
import {scopes,sourceSql} from '../../../server/datamove/owner-snapshot';
it('reads only the two original sources with restricted columns and parcel window',()=>{
  for(const app of ['timeclock','protrack'] as const)for(const table of scopes[app]){
    const query=sourceSql(app,table);
    expect(query).not.toMatch(/password|api_key|access_token|outbox|wise_recipient|inventory/i);
    if(app==='protrack')expect(query).toContain('2026-12-28 18:34:51');
  }
  expect(()=>sourceSql('timeclock','wise_recipients')).toThrow();
});
