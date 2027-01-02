// The signed-in owner's ProTech OS connector already has a Keychain helper.
// Resolve the header in this parent only. Never pass it to git, npm or Codex.
import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';

const exec = promisify(execFile);
const endpoint = 'https://os.protechaudiovideo.com/api/agent/tools/';
const assessmentEndpoint = 'https://os.protechaudiovideo.com/api/feedback/bugs/';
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
export function createTransport({request=fetch, getAuthorization=authorization, pause=delay} = {}) {
  async function call(method, body, assessment = false) {
    const header = await getAuthorization();
    let response;
    try {
      response = await request(assessment ? assessmentEndpoint + method : endpoint+'development_'+method,{
        method:'POST', redirect:'error', cache:'no-store', signal:AbortSignal.timeout(20_000),
        headers: {Authorization:header,'Content-Type':'application/json',Accept:'application/json'},
        body:JSON.stringify(body),
      });
      if (response.ok && response.headers.get('content-type')?.includes('application/json')) {
        const {result} = await response.json();
        if (result && typeof result==='object') return result;
      }
    } catch { /* Never include the HTTP body or outbound headers in errors. */ }
    throw Object.assign(new Error('ProTech OS did not confirm '+method+' ('+(response?.status ?? 'offline')+').'), {
      retryable: !response || response.status === 409 || response.status >= 500,
    });
  }
  const check=async () => {
    const state=await call('pending',{});
    if (typeof state.pending !== 'boolean') throw new Error('Invalid development status.');
    return state;
  };
  return {
    pending:async () => (await check()).pending,
    async claim(workerId) {
      const state = await check();
      if (state.pending) return call('claim', {workerId});
      if (state.assessment !== true) return {job:null};
      // Never let a read-only endpoint supply a development job.
      const response = await call('claim', {workerId}, true);
      if (response.job !== null && response.job?.kind !== 'assessment') throw new Error('Invalid assessment.');
      return response;
    },
    reportAssessment:input => call('report', input, true),
    async report(input) {
      // Only the final receipt is safe to replay here. The server checks the
      // same lease, hashes, thread and summary and never alerts twice.
      if (input.status !== 'live') return call('report', input);
      const receipt = Object.freeze({...input});
      for (let attempt = 0; ; attempt++) {
        try { return await call('report', receipt); }
        catch (error) {
          if (!error.retryable || attempt >= 2) throw error;
          await pause(4000 * (attempt + 1));
        }
      }
    },
    status:feedbackId => call('status',{feedbackId}),
  };
}
