import {strict as assert} from 'node:assert';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {createTransport} from './transport.mjs';

test('polls with no write on idle, claims only once, emits no credential in payload',async () => {
  const lease=randomUUID(), id=randomUUID(), workerId=randomUUID();
  const credential='fixture '+randomUUID();
  const values=[{pending:false},{pending:true},{job:{id,lease}},{ok:true},{job:{id,status:'testing'}}];
  const calls=[];
  const transport=createTransport({getAuthorization:async()=>credential,request:async(url,options)=>{
    assert.equal(options.headers.Authorization,credential);
    assert.equal(options.redirect,'error');
    assert.equal(options.method,'POST');
    assert.ok(!options.body.includes(credential));
    assert.equal(new URL(url).origin,'https://os.protechaudiovideo.com');
    calls.push([url.split('/').pop(),JSON.parse(options.body)]);
    return Response.json({result:values.shift()});
  }});
  assert.deepEqual(await transport.claim(workerId),{job:null});
  assert.deepEqual(await transport.claim(workerId),{job:{id,lease}});
  assert.deepEqual(await transport.report({id,lease,status:'testing'}),{ok:true});
  assert.deepEqual(await transport.status(id),{job:{id,status:'testing'}});
  assert.deepEqual(calls,[['development_pending',{}],['development_pending',{}],
    ['development_claim',{workerId}],['development_report',{id,lease,status:'testing'}],['development_status',{feedbackId:id}]]);
});

test('rejects unauthorized, redirected, malformed and indeterminate responses without outputting input',async () => {
  for (const request of [async()=>{throw Error('private')},async()=>new Response('private',{status:401}),
    async()=>Response.redirect('https://example.org'),async()=>Response.json({result:{pending:'private'}})]) {
    const transport=createTransport({getAuthorization:async()=>'private',request});
    await assert.rejects(transport.claim(randomUUID()),e=>!String(e).includes('private'));
  }
});

test('retries only identical live receipts for transient delivery or deployment delays', async () => {
  const receipt={id:randomUUID(),lease:randomUUID(),status:'live',threadId:randomUUID(),
    demoSha:'a'.repeat(40),productionSha:'b'.repeat(40),summary:'Added the requested choices.'};
  for (const [status,code,limit] of [['live',409,3],['live',503,3],['live',0,3],['live',403,1],['releasing',503,1]]) {
    const calls=[];
    const api=createTransport({getAuthorization:async()=>'fixture',pause:async()=>{},request:async (url,options)=>{
      calls.push(JSON.parse(options.body));
      if (!code) throw new Error('interrupted');
      if (code===409 && calls.length===3) return Response.json({result:{ok:true}});
      return new Response(null,{status:code});
    }});
    const sent={...receipt,status};
    if (code===409) assert.deepEqual(await api.report(sent),{ok:true});
    else await assert.rejects(api.report(sent));
    assert.deepEqual(calls,Array(limit).fill(sent));
  }
});

test('assessment work has a separate channel that cannot request a release', async () => {
  const paths = [];
  const responses = [{pending:false,assessment:true}, {job:{kind:'assessment'}}, {ok:true},
    {pending:false,assessment:true}, {job:{kind:'build'}}];
  const transport = createTransport({getAuthorization:async ()=>'fixture', request:async (url, options) => {
    paths.push(new URL(url).pathname);
    assert.equal(options.redirect, 'error');
    return Response.json({result:responses.shift()});
  }});
  assert.equal((await transport.claim(randomUUID())).job.kind, 'assessment');
  await transport.reportAssessment({status:'assessed'});
  await assert.rejects(transport.claim(randomUUID()), /Invalid assessment/);
  assert.deepEqual(paths.slice(0,3), ['/api/agent/tools/development_pending','/api/feedback/bugs/claim','/api/feedback/bugs/report']);
});
