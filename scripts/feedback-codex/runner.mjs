// Run with Node 22 on the development Mac. Only the signed-in owner can
// authorize a fresh job. The worker can consume one single-use claim at a time.
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { isAbsolute, join, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { Stop, runCodex, safeSummary, uuid } from './codex.mjs';

const sha = /^[0-9a-f]{40}$/;
const validId = v => typeof v === 'string' && uuid.test(v);
const bounded = (v,max) => typeof v === 'string' && v.length <= max;
const within = (child, parent) => child === parent || child.startsWith(parent + sep);

export async function directories(repo, root) {
  if (!repo || !root || !isAbsolute(repo) || !isAbsolute(root)) {
    throw new Stop('Provide absolute --repo and --root paths.');
  }
  repo = await realpath(repo);
  await lstat(join(repo, '.git'));
  await mkdir(root, {recursive: true, mode: 0o700});
  const info = await lstat(root);
  root = await realpath(root);
  if (!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o077)
      || within(repo, root) || within(root, repo)) {
    throw new Stop('Use a private worker directory separate from the repository.');
  }
  const state = join(root, 'receipts');
  await mkdir(state, {recursive: true, mode: 0o700});
  const local = await lstat(state);
  if (!local.isDirectory() || local.uid !== process.getuid() || (local.mode & 0o077)) {
    throw new Stop('Invalid worker state directory.');
  }
  return {repo, root, state};
}

function request(job) {
  if (!['build','plan'].includes(job.kind) || !bounded(job.app,80) || !job.app.trim()
    || !bounded(job.message,2000) || !job.message.trim() || !bounded(job.instructions,4000)
    || !Array.isArray(job.replies) || !job.replies.every(r => bounded(r, 2000))
    || !(job.plan === null || bounded(job.plan,12000)) || JSON.stringify(job.replies).length > 100_000) {
    throw new Stop('Check the size and content of the approved request.');
  }
  const {id, kind, app, message, instructions, replies, plan} = job;
  return {id,kind,app,message,instructions,replies,plan};
}

// Serialize lease updates and status changes. A failed acknowledgement may
// already have committed, so it stops this task and is never blindly replayed.
function progress({transport, id, lease, interval}) {
  const lost = new AbortController();
  let threadId, pending = Promise.resolve(), finishing = false, beating = false;
  function send(status, fields = {}) {
    if (finishing) throw new Stop('No work may follow the final report.');
    if (['live', 'planned', 'assessed', 'blocked'].includes(status)) finishing = true;
    const payload = {id, lease, status, ...(threadId ? {threadId} : {}), ...fields};
    pending = pending.then(async () => {
      try {
        if ((await transport.report(payload))?.ok !== true) throw new Error();
      } catch {
        lost.abort(new Stop('The server did not confirm the update. Review the request before restarting.'));
        throw lost.signal.reason;
      }
    });
    return pending;
  }
  const timer = setInterval(async () => {
    if (finishing || beating || lost.signal.aborted) return;
    beating = true;
    try { await send('heartbeat'); } catch { /* lost.signal stops the active process */ }
    finally { beating = false; }
  }, interval);
  return {
    signal: lost.signal, send, stop: () => clearInterval(timer),
    started(id) {
      if (!validId(id) || threadId) throw new Stop('Codex could not confirm a unique conversation.');
      threadId = id;
      return send('heartbeat');
    },
  };
}

// Read-only triage gets a fresh empty directory, no checkout, no release
// capability and a separate reporting channel. A retry uses a new lease.
async function assess({claimed, root, state, execute, transport, interval, signal}) {
  const {id, lease, app, message, page, revision, width, height, image} = claimed;
  const status = progress({transport:{report:transport.reportAssessment}, id, lease, interval});
  const active = AbortSignal.any([status.signal, signal, AbortSignal.timeout(5 * 60_000)]);
  let cwd;
  try {
    if (!bounded(app, 80) || !bounded(message, 2000) || !bounded(page, 300) ||
      !(revision === null || bounded(revision, 80)) || !Number.isInteger(width) || !Number.isInteger(height) ||
      !(image === null || (bounded(image, 3_200_000) && image.startsWith('/9j/')))) throw new Stop('Invalid bug report.');
    cwd = await mkdtemp(join(root, 'assessment-'));
    const job = {kind:'assessment', app, message, page, revision, width, height};
    const result = await execute({job,cwd,state,image,onThread:status.started,signal:active});
    active.throwIfAborted();
    if (!safeSummary(result.summary) || result.files?.length || result.tests?.length) throw new Stop('Invalid assessment.');
    const outcome = result.status === 'ready' ? 'assessed' : 'blocked';
    await status.send(outcome, {summary:result.summary});
    return outcome;
  } catch {
    status.signal.throwIfAborted();
    await status.send('blocked', {summary:'Automatic assessment could not finish. Check the Mac and retry.'});
    return 'blocked';
  } finally {
    status.stop();
    if (cwd) await rm(cwd, {recursive:true,force:true});
  }
}

export async function runNext({
  repo, root, state, transport, workspaces, workerId, execute = runCodex,
  signal = new AbortController().signal, interval = 60_000, timeout = 2 * 60 * 60_000,
}) {
  signal.throwIfAborted();
  const {job: claimed} = await transport.claim(workerId);
  if (claimed === null) return 'idle';
  if (!validId(claimed?.id) || !validId(claimed?.lease)) throw new Stop('Invalid claim response.');
  if (claimed.kind === 'assessment') return assess({claimed, root, state, execute, transport, interval, signal});
  const {id, lease} = claimed;
  const status = progress({transport, id, lease, interval});
  const active = AbortSignal.any([status.signal, signal, AbortSignal.timeout(timeout)]);
  let workspace;
  try {
    const job = request(claimed);
    // No feedback or lease material in the receipts. A new owner-authorized
    // attempt always gets a different UUID, including after a Mac restart.
    try {
      await writeFile(join(state, id.toLowerCase()), new Date().toISOString(), {flag:'wx', mode:0o600});
    } catch {
      throw new Stop('Cannot confirm a fresh request. Check the local work and storage before another run.');
    }
    active.throwIfAborted();
    workspace = await workspaces.prepareWorkspace({repo,root,job,signal:active});
    const cwd = await realpath(workspace.cwd);
    if (cwd === root || !within(cwd,root) || within(cwd,state)) throw new Stop('The workspace is outside its dedicated folder.');
    active.throwIfAborted();
    const result = await execute({job,cwd,state,onThread:status.started,signal:active});
    active.throwIfAborted();
    const {summary,files,tests} = result;
    if (result.status === 'blocked') throw new Stop(summary);
    if (job.kind === 'plan') {
      await status.send('planned', {summary});
      return 'planned';
    }
    await status.send('testing');
    let candidate;
    const onReleasing = async demoSha => {
      active.throwIfAborted();
      if (candidate || !sha.test(demoSha)) throw new Stop('Check the demo revision before continuing.');
      candidate = demoSha;
      await status.send('releasing', {demoSha});
      active.throwIfAborted();
    };
    const release = await workspaces.verifyAndRelease(workspace, {
      job, files, tests, onReleasing, signal:active,
    });
    active.throwIfAborted();
    if (!candidate || release?.demoSha !== candidate || !sha.test(release.productionSha)) {
      throw new Stop('Production could not be verified. Check the deployment before another release.');
    }
    await status.send('live', {summary,demoSha:candidate,productionSha:release.productionSha});
    return 'live';
  } catch (error) {
    status.signal.throwIfAborted();
    const summary = active.aborted ? 'Work stopped or timed out. Check the conversation and deployment before trying again.'
      : safeSummary(error?.reason) ? error.reason : 'The Mac could not finish this request. Check the Codex conversation and release status.';
    await status.send('blocked', {summary});
    return 'blocked';
  } finally {
    status.stop();
    if (workspace) await workspaces.cleanupWorkspace(workspace);
  }
}

export async function poll({once,signal,pause=30_000,log=console.log,...settings}) {
  const workerId = randomUUID();
  let retry = pause;
  while (!signal.aborted) {
    try {
      const result = await runNext({...settings,workerId,signal});
      if (result !== 'idle' || once) log('Feedback worker: ' + result);
      if (once) return result === 'blocked' ? 1 : 0;
      retry = pause;
    } catch {
      // Avoid leaking credentials, raw subprocess output or private feedback.
      log('Feedback worker: interrupted. Check the connection and queue.');
      if (once) return 1;
      retry = Math.min(retry * 2, 300_000);
    }
    try { await delay(retry, undefined, {signal}); }
    catch (error) { if (!signal.aborted) throw error; }
  }
  return 0;
}

async function main() {
  const {values} = parseArgs({options: {repo:{type:'string'}, root:{type:'string'}, once:{type:'boolean'}}});
  process.umask(0o077);
  const paths = await directories(values.repo,values.root);
  const {createTransport} = await import('./transport.mjs');
  const workspaces = await import('./workspace.mjs');
  const controller = new AbortController();
  for (const sig of ['SIGINT','SIGTERM']) process.once(sig, () => controller.abort());
  try {
    process.exitCode = await poll({...paths,workspaces,transport:await createTransport(),
      once:values.once,signal:controller.signal});
  } catch (error) {
    if (!controller.signal.aborted) throw error;
  }
}

if (import.meta.main ?? (process.argv[1] === import.meta.filename)) {
  main().catch(error => {
    console.error(error instanceof Stop ? error.reason : 'Feedback worker could not start. Check local setup.');
    process.exitCode = 1;
  });
}
