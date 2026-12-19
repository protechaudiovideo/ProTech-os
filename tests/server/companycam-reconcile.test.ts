import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { reconcile } from '../../server/datamove/companycam/reconcile';

const roster=[{id:'1',archived:false,count:1},{id:'2',archived:true,count:1}];
const data=Buffer.from('original');
function fixture(){
  return {
    projects:(async function*(){yield roster[0]!;})(),
    photos:async function* (project:string){yield {id:project+'0',project_id:project};},
    stored:roster.map(p=>({id:p.id+'0',project:p.id,key:p.id,size:data.length,digest:createHash('sha256').update(data).digest('hex'),deleted:false})),
    local:async (_key:string)=>data,
    source:async ()=>data,
  };
}
describe('CompanyCam original reconciliation',()=>{
  it('reads archived projects directly when absent from the active listing',async()=>{
    expect(await reconcile(roster,fixture())).toMatchObject({complete:true,archived:1,verified:2});
  });
  it('rejects same-size corruption and inaccessible originals',async()=>{
    const read=fixture();
    read.local=async key=>{if(key==='2') throw Error('private');return Buffer.from('changed!');};
    expect(await reconcile(roster,read)).toMatchObject({complete:false,verified:0});
  });
  it('rejects a different source original and unexpected local IDs',async()=>{
    const read=fixture();
    read.source=async()=>Buffer.from('changed!');
    read.stored[1]!.id='99';
    const result=await reconcile(roster,read);
    expect(result.issues.map(x=>x.reason)).toEqual(expect.arrayContaining(['source-unverified','missing-local-original','local-only']));
  });
  it('does not pass a wrong project or an incomplete source count',async()=>{
    const read=fixture();
    read.stored[0]!.project='2';
    const result=await reconcile(roster.map(p=>({...p,count:2})),read);
    expect(result.issues.map(x=>x.reason)).toEqual(expect.arrayContaining(['wrong-project','project-count']));
  });
  it('aborts on duplicate source identities',async()=>{
    await expect(reconcile(roster,{...fixture(),photos:async function*(){yield {id:'10'};}})).rejects.toThrow(/duplicate source/);
  });
});
