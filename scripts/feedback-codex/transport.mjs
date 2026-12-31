// The signed-in owner's ProTech OS connector already has a Keychain helper.
// Resolve the header in this parent only. Never pass it to git, npm or Codex.
import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const endpoint = 'https://os.protechaudiovideo.com/api/agent/tools/';
const helper = join(homedir(), '.codex', 'protech-os','ProTechLogin.app','Contents','MacOS','ProTechLogin');

async function authorization() {
  try {
    const {stdout} = await exec(helper, ['--headers'], {
      timeout: 8000, maxBuffer: 4096, env: { HOME:homedir(), PATH:'/usr/bin:/bin' },
    });
    const {Authorization: value} = JSON.parse(stdout);
    if (/^Bearer ptos_[A-Za-z0-9_-]{43}$/.test(value)) return value;
  } catch { /* The helper may only be available after Mac login. */ }
  throw new Error('The ProTech OS Keychain helper is unavailable.');
}

// Uses the authenticated REST mirror of the registered MCP tools. Tool names
// are fixed by this module. Never follow redirects with a credential or claim.
export function createTransport({request=fetch, getAuthorization=authorization} = {}) {
  async function call(method, body) {
    const header = await getAuthorization();
    let response;
    try {
      response = await request(endpoint+'development_'+method,{
        method:'POST', redirect:'error', cache:'no-store', signal:AbortSignal.timeout(20_000),
        headers: {Authorization:header,'Content-Type':'application/json',Accept:'application/json'},
        body:JSON.stringify(body),
      });
      if (response.ok && response.headers.get('content-type')?.includes('application/json')) {
        const {result} = await response.json();
        if (result && typeof result==='object') return result;
      }
    } catch { /* Never include the HTTP body or outbound headers in errors. */ }
    throw new Error('ProTech OS did not confirm '+method+' ('+(response?.status ?? 'offline')+').');
  }
  const pending=async () => {
    const state=await call('pending',{});
    if (typeof state.pending !== 'boolean') throw new Error('Invalid development status.');
    return state.pending;
  };
  return {
    pending,
    claim:async workerId => await pending() ? call('claim',{workerId}) : {job:null},
    report:input => call('report',input),
    status:feedbackId => call('status',{feedbackId}),
  };
}
