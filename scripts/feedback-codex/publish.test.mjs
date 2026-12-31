import test from 'node:test';
import assert from 'node:assert/strict';
import { publishCandidate } from './publish.mjs';

const parent='1'.repeat(40), tree='2'.repeat(40), baseTree='3'.repeat(40), oid='4'.repeat(40), sha='5'.repeat(40);
const message='Implement approved feedback';
const candidate = {
  parent,tree,baseTree,message,files:[{oid,path:'shared/layout/devices.ts',content:'fixture\n'}],
  signal:new AbortController().signal,
};
const saved = {sha,tree:{sha:tree},message,parents:[{sha:parent}]};

function fixture({remote=saved,create={},hold=false}={}) {
  const calls=[];
  const call=async (method,body)=>{
    calls.push(method);
    assert.equal(body.repository_full_name,'protechaudiovideo/ProTech-os');
    if(method==='update_ref') {
      assert.deepEqual(body,{repository_full_name:'protechaudiovideo/ProTech-os',
        branch_name:'claude/phase-5',sha,expected_sha:parent,force:false});
    }
    return create[method] ?? {create_blob:{sha:oid},create_tree:{sha:tree},create_commit:{sha},update_ref:{success:true}}[method];
  };
  const read=async (url,options)=>{
    assert.equal(url,'https://api.github.com/repos/protechaudiovideo/ProTech-os/git/commits/'+sha);
    assert.equal(options.redirect,'error');
    return Response.json(remote);
  };
  const onReleasing=async id=>{
    calls.push('lease');
    assert.equal(id,sha);
    if (hold) throw Error('Stale');
  };
  return {calls,run:()=>publishCandidate({...candidate,onReleasing},call,read)};
}
test('publishes a single tested tree by fast-forwarding only the pinned demo after reporting its real commit',async()=>{
  const {calls,run}=fixture();
  assert.equal(await run(),sha);
  assert.deepEqual(calls,['create_blob','create_tree','create_commit','lease','update_ref']);
});
test('wrong blob, tree, remote parent, message or lost approval never changes a ref',async()=>{
  for (const opts of [{create:{create_blob:{sha:tree}}},{create:{create_tree:{sha:oid}}},
    {remote:{...saved,tree:{sha:baseTree}}},{remote:{...saved,message:'other'}},
    {remote:{...saved,parents:[{sha:baseTree}]}},{hold:true}]) {
    const {calls,run}=fixture(opts);
    await assert.rejects(run());
    assert.ok(!calls.includes('update_ref'));
  }
});
test('does not retry a rejected branch change',async()=>{
  const {calls,run}=fixture({create:{update_ref:{success:false}}});
  await assert.rejects(run());
  assert.equal(calls.filter(x=>x==='update_ref').length,1);
});
