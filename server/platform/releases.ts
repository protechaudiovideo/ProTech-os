// Ship the ownership note with the code. New releases change the key and the reviewed
// text together. Deployment alone never transfers ownership or drains a delivery queue.
import { Router } from 'express';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { currentPrincipal, requireAdmin } from '../access/middleware';
import { audit } from '../core/audit';
import type { Db } from '../db';
import { env, outboundEnabled } from '../env';
import { conflict, forbidden, parseBody } from '../lib/http';
import { assertWebhookConfigured, postToWebhook } from '../missioncontrol/webhook';
import { slackConfigured } from '../purchasing/native-slack';
import { ratesConfigured } from '../purchasing/return-rates';
import { mayDeliver } from './delivery-controls';
import { verifiedGrokTarget, sendBridgeRelease } from './grok-probe';
import { registerTool } from './mcp';

const origin = 'https://os.protechaudiovideo.com';
const release = {
  key: 'orders-returns-01',
  title: 'Orders and return drafts',
  changes: [
    'Purchasing has a searchable orders ledger and a preview for historical data.',
    'Package Track and Purchasing share return drafts. A draft does not authorize postage, a refund or a vendor request.',
  ],
  handoff: 'For OS-native drafts, leave draft creation and status tracking to ProTech OS. Do not duplicate a draft in the legacy return queue. Keep existing order reconciliation, supplier exceptions and Slack responsibilities until each replacement is verified. No schedule is retired by this notice.',
  routines: ['R036', 'R060'],
  retired: [] as string[],
};

type Step = 'verified'|'publishing'|'documented'|'dispatching'|'delivered'|'acknowledged';
type RecordStep = { step: Step; recorded_at: Date; build_sha: string; evidence: string|null };
function deployment() {
  const sha = process.env.VERCEL_GIT_COMMIT_SHA ?? '';
  const live = env().VERCEL_ENV === 'production' && env().APP_URL?.replace(/\/$/,'') === origin && /^[0-9a-f]{40}$/.test(sha);
  return { sha: /^[0-9a-f]{40}$/.test(sha) ? sha : null, live };
}
async function history(db:Db) {
  return (await db.execute<RecordStep>(sql`select step,recorded_at,build_sha,evidence from core.release_handoffs
    where release_key=${release.key} order by recorded_at`)).rows;
}
function note(sha:string, url?:string|null) {
  return [release.title+' · '+release.key, 'Verified production build '+sha, ...release.changes, release.handoff,
    ...(url ? ['Operating notes '+url] : []), 'Confirm receipt and report any overlapping work before changing a schedule.'].join('\n');
}
async function webhookReady(db: Db) {
  // Prefer the isolated, verified channel. Never fall through to a different bot on failure.
  if(process.env.GROK_PROBE_URL || process.env.GROK_PROBE_KEY) return !!(await verifiedGrokTarget(db));
  if (!deployment().live || !outboundEnabled() || process.env.GROK_RELEASE_NOTICES_ENABLED!=='true') return false;
  try { assertWebhookConfigured(); } catch { return false; }
  return mayDeliver(db,'bot',env().GROK_WEBHOOK_URL!);
}
function notionTarget(){
  const id=process.env.NOTION_RELEASE_PAGE_ID?.replaceAll('-','');
  return deployment().live && process.env.NOTION_RELEASE_TOKEN && id && /^[0-9a-f]{32}$/i.test(id) ? id : null;
}
// Write just the reviewed note to the configured release log, never arbitrary text or a supplied destination.
async function appendRelease(id:string, build:string){
  const content = note(build);
  try {
    const res=await fetch('https://api.notion.com/v1/blocks/'+id+'/children',{
      method:'PATCH',redirect:'error',signal:AbortSignal.timeout(10000),
      headers:{Authorization:'Bearer '+process.env.NOTION_RELEASE_TOKEN,'Notion-Version':'2026-12-01','Content-Type':'application/json'},
      body:JSON.stringify({children:[{object:'block', type:'paragraph',paragraph:{rich_text:[{type:'text',text:{content}}]}}]}),
    });
    if (!res.ok) return false;
    const data=await res.json();
    return data.results?.[0]?.paragraph?.rich_text?.[0]?.plain_text===content;
  } catch { return false; }
}
export async function releaseOverview(db:Db) {
  const {sha,live}=deployment();
  const records=live ? await history(db) : [];
  const url = records.find(r=>r.step==='documented')?.evidence;
  const verified = records.find(r=>r.step==='verified');
  return { ...release, sha, live, records, canPublish:!!notionTarget(), ready:await webhookReady(db),
    message: verified ? note(verified.build_sha,url) : null,
    setup: {
      rates: ratesConfigured(),
      slack: slackConfigured(),
      ledgerFeed: Boolean((await db.execute(sql`select 1 from purchasing.ledger_feed where enabled limit 1`)).rowCount),
    },
  };
}
registerTool({
  name:'core_release_notes',module:'core',access:'read',input:{},
  description:'Read the current verified production handoff. Only retired IDs may be considered for retirement. No write or schedule change.',
  async handler(_, {db}) {
    if (!deployment().live) return {published:false};
    const h=await history(db);
    const docs=h.find(r=>r.step==='documented'), verified=h.find(r=>r.step==='verified');
    if (!docs || !verified) return {published:false};
    return { published:true, ...release, build:verified.build_sha, documentation:docs.evidence };
  },
});
const evidence = z.string().trim().min(1).max(500);
const notionPage = evidence.refine(raw=>{
  try {
    const url=new URL(raw);
    return url.protocol==='https:' && ['app.notion.com','www.notion.so','notion.so'].includes(url.hostname) &&
      !url.username && !url.password && !url.port && !url.search && !url.hash && /[a-f0-9]{32}\/?$/i.test(url.pathname.replaceAll('-',''));
  } catch { return false; }
}, 'Use a direct Notion page link without query parameters.');
const command=z.discriminatedUnion('step',[
  z.object({step:z.literal('verified'),evidence:evidence.min(8)}),
  z.object({step:z.literal('publishing')}),
  z.object({step:z.literal('documented'),evidence:notionPage}),
  z.object({step:z.literal('dispatching')}),
  z.object({step:z.literal('delivered'),evidence:evidence.min(8)}),
  z.object({step:z.literal('acknowledged'),evidence:evidence.min(8)}),
]);
export function releaseRoutes(db: Db) {
  const router=Router();
  router.use(requireAdmin, (_req,res,next)=>{res.setHeader('Cache-Control','private, no-store');next();});
  router.get('/',async (_req,res)=>{res.json(await releaseOverview(db));});
  router.post('/',async(req,res)=>{
    const {sha,live}=deployment();
    if (!live || !sha || req.hostname !== new URL(origin).hostname) throw forbidden('Only the live site can publish a handoff.');
    const body=parseBody(z.object({key:z.literal(release.key),sha:z.string(),action:command}),req);
    if(body.sha!==sha) throw conflict('Build changed. Reload the page.');
    const {step}=body.action;
    const actor=currentPrincipal(req).userId;
    const evidenceValue='evidence' in body.action ? body.action.evidence : null;
    if(step==='dispatching' && !(await webhookReady(db))) throw conflict('The release webhook is off.');
    const target=notionTarget();
    if(step==='publishing'&&!target) throw conflict('Use the verified Notion link instead.');
    const save=async (tx:Parameters<Parameters<Db['transaction']>[0]>[0],s:Step,value:string|null)=>{
      const result=await tx.execute(sql`insert into core.release_handoffs(release_key,step,build_sha,actor,evidence)
        values(${release.key},${s},${sha},${actor},${value}) on conflict do nothing returning step`);
      if(!result.rowCount) throw conflict('Already recorded.');
      await audit(tx,req,{module:'core',action:'release.'+s,entity:'release',entityId:release.key,after:{build:sha}});
    };
    const h=await db.transaction(async tx=>{
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${release.key}, 73))`);
      const rows=(await tx.execute<RecordStep>(sql`select step,recorded_at,build_sha,evidence from core.release_handoffs
        where release_key=${release.key}`)).rows;
      const done=(s:Step)=>rows.some(r=>r.step===s);
      if (done(step) || (['publishing','documented'].includes(step)&&(!done('verified')||done('documented'))) ||
          (['dispatching','delivered'].includes(step)&&(!done('documented')||done('delivered'))) ||
          (step==='acknowledged'&&!done('delivered'))) throw conflict('Check the previous step and refresh.');
      await save(tx,step,evidenceValue);
      return rows;
    });
    // Claim before sending. A timeout can follow acceptance, so reconcile manually instead of retrying.
    if(step==='publishing' && target && await appendRelease(target,h.find(r=>r.step==='verified')!.build_sha)){
      await db.transaction(tx=>save(tx,'documented','https://app.notion.com/p/'+target));
    }
    if(step==='dispatching'){
      const url=h.find(r=>r.step==='documented')!.evidence;
      const ok=process.env.GROK_PROBE_URL || process.env.GROK_PROBE_KEY ? await sendBridgeRelease(db,release.key) : await postToWebhook({type:'os_release',id:release.key,text:note(h.find(r=>r.step==='verified')!.build_sha,url)}, {},{attempts:1});
      if(ok) await db.transaction(tx=>save(tx,'delivered','Webhook accepted. Awaiting a separate acknowledgement.'));
    }
    res.json(await releaseOverview(db));
  });
  return router;
}
