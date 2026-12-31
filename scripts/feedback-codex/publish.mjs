// The trusted parent opens a temporary, model-free connection to the signed-in
// GitHub app. Never run a turn, accept an elicitation or execute generated text.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Stop } from './codex.mjs';

const repo = 'protechaudiovideo/ProTech-os';
const demo = 'claude/phase-5';
const methods = ['get_profile','create_blob','create_tree','create_commit','update_ref'];
const sha = /^[a-f0-9]{40}$/;
const failure = 'GitHub could not confirm this exact candidate. Check the account, demo and release before trying again.';
function check(ok) { if (!ok) throw new Stop(failure); }

export async function withGitHub(perform, signal) {
  const active = AbortSignal.any([signal,AbortSignal.timeout(240_000)]);
  active.throwIfAborted();
  const connection = spawn(join(homedir(),'.local/bin/codex'), [
    '--no-daemon', 'app-server', '--stdio', '--forced-login-method', 'chatgpt',
    '-c', 'mcp_servers={}', '--disable','hooks', '--disable','plugins',
  ], {cwd:import.meta.dirname, stdio:['pipe','pipe','ignore'], env:{
    HOME:homedir(), USER:process.env.USER, PATH:process.env.PATH, LANG:'en_US.UTF-8',
  }});
  let id = 0, pending, stopped = false;
  function stop() {
    stopped = true;
    pending?.reject(new Stop(failure));
    pending = undefined;
    connection.stdin.end();
    connection.kill();
  }
  connection.once('error',stop);
  connection.once('exit',stop);
  connection.stdin.on('error',() => { if (!stopped) stop(); });
  active.addEventListener('abort',stop,{once:true});
  const lines = createInterface({input:connection.stdout});
  lines.on('line',value => {
    try {
      const msg = JSON.parse(value);
      if (msg.id == null) return;
      if (msg.method || !pending || msg.id !== id || msg.error || !msg.result) return stop();
      pending.resolve(msg.result);
      pending = undefined;
    } catch {stop();}
  });
  function send(msg) { connection.stdin.write(JSON.stringify(msg)+'\n'); }
  function request(method,params) {
    check(!stopped && !pending && !active.aborted);
    return new Promise((resolve,reject) => {
      pending = {resolve,reject};
      send({id:++id,method,params});
    });
  }
  try {
    await request('initialize',{clientInfo:{name:'protech_worker',version:'1.0.0'},capabilities:{experimentalApi:true}});
    send({method:'initialized',params:{}});
    const {thread} = await request('thread/start',{
      cwd:import.meta.dirname, ephemeral:true, sandbox:'read-only',approvalPolicy:'on-request',
    });
    const scope = {threadId:thread.id,server:'codex_apps'};
    const inventory = await request('mcpServerStatus/list',{
      threadId:thread.id,serverName:scope.server,detail:'toolsAndAuthOnly',
    });
    const github = inventory.data.find(s=>s.name===scope.server);
    check(methods.every(method=>github?.tools?.['github.'+method]));
    const call = async (method,args) => {
      check(methods.includes(method));
      const result = await request('mcpServer/tool/call',{...scope,tool:'github.'+method,arguments:args});
      check(!result.isError && result.structuredContent);
      return result.structuredContent;
    };
    check((await call('get_profile',{})).nickname === 'protechaudiovideo');
    return await perform(call);
  } finally {
    active.removeEventListener('abort',stop);
    lines.close();
    if (!stopped) stop();
  }
}

// Only immutable, tested git objects reach the publisher. Compare both object
// IDs and the complete remote commit before the sole branch update.
export async function publishCandidate({parent,baseTree,tree,message,files,onReleasing,signal},call,readCommit=fetch) {
  check([parent,baseTree,tree].every(s=>sha.test(s)) && tree !== baseTree && files.length > 0);
  check(typeof message==='string' && message.length <= 160 && !/[\r\n]/.test(message));
  const create = (method,values) => {
    signal.throwIfAborted();
    return call(method,{repository_full_name:repo,...values});
  };
  const entries = [];
  for (const {path,content,oid} of files) {
    check(typeof content==='string' && sha.test(oid) && !path.startsWith('/') && !path.split('/').includes('..'));
    const blob = await create('create_blob',{content,encoding:'utf-8'});
    check(blob.sha===oid);
    entries.push({path,mode:'100644',type:'blob',sha:oid});
  }
  check((await create('create_tree',{base_tree_sha:baseTree,tree_elements:entries})).sha===tree);
  const commit = (await create('create_commit',{parent_sha:parent,tree_sha:tree,message})).sha;
  check(sha.test(commit));
  const response = await readCommit('https://api.github.com/repos/'+repo+'/git/commits/'+commit,{
    redirect:'error',cache:'no-store',signal:AbortSignal.any([signal,AbortSignal.timeout(15_000)]),
  });
  check(response.ok);
  const saved = await response.json();
  check(saved.sha===commit && saved.tree?.sha===tree && saved.parents?.length===1 &&
    saved.parents[0].sha===parent && saved.message===message);
  // No ref change on a lost lease or a concurrent push. Never retry the update.
  await onReleasing(commit);
  const result = await create('update_ref',{branch_name:demo,sha:commit,expected_sha:parent,force:false});
  check(result.success===true);
  return commit;
}
