import { sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { customers, projects, userPermissionOverrides } from '@shared/schema';
import type { DToolsProject } from '@shared/proposals/dtools-projects';
import { proposalsTenant, setProposalsContext } from '../../server/proposals';
import { agent, createUser, db, loggedIn, resetDb } from './helpers';

const path = '/api/proposals/os/dtools-projects';
const email = 'directory@example.invalid';

beforeEach(async () => {
  await resetDb();
  setProposalsContext(undefined);
});

describe('D-Tools projects in Proposals', () => {
  it('combines stable source IDs, retains unrelated same-name jobs and does not create operational records', async () => {
    await createUser({ role: 'project_manager', email });
    const viewer = await loggedIn(email);
    const tenant = await proposalsTenant();
    const [client] = await db.insert(customers).values({ displayName: 'Demo client' }).returning();
    const [job] = await db.insert(projects).values([
      { name: 'Theater', dtoolsId: 'a', number: 'P-1', customerId: client!.id, status: 'completed', priceCents: 112233 },
      { name: 'Theater', dtoolsId: 'b', number: 'P-2', customerId: client!.id, status: 'archived' },
      { name: 'Unrelated local job' },
    ]).returning();
    await db.execute(sql`insert into projects.projects (id,name,core_project_id,dtools_project_id,wifi_current_password) values
      ('list-a','Equipment',${job!.id},null,'sensitive'), ('list-a2','More equipment',null,'a',null), ('list-c','Older materials',null,'c',null)`);
    await db.execute(sql`insert into proposals.dt_history(kind,source_id,title,parent_id,published,payload) values
      ('project','a','Theater',null,true,'sealed'), ('project','d','Unlinked project','client',true,'sealed'),
      ('client','client','Client from source',null,true,'sealed'), ('project','pending','Unpublished',null,false,null)`);
    await db.execute(sql`insert into proposals.clients(id,tenant_id,name,customer_id,rev,created_at,updated_at)
      values ('client-a',${tenant},'Demo',${client!.id},1,'','')`);
    await db.execute(sql`insert into proposals.opportunities(id,tenant_id,client_id,name,stage,rev,created_at,updated_at,core_project_id)
      values ('opp-a',${tenant},'client-a','Theater','won',1,'','',${job!.id})`);

    const first = await viewer.get(path).expect(200);
    expect(first.body).toHaveLength(4);
    expect(first.body).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'a', published: true, number: 'P-1', status: 'complete', priceCents: 112233, customerId: client!.id,
        materials: [{ id: 'list-a', name: 'Equipment' }, { id: 'list-a2', name: 'More equipment' }], opportunityIds: ['opp-a'] }),
      expect.objectContaining({ id: 'b', published: false, status: 'archived', opportunityIds: [] }),
      expect.objectContaining({ id: 'c', jobId: null, name: 'Older materials' }),
      expect.objectContaining({ id: 'd', published: true, customer: 'Client from source', status: 'history' }),
    ]));
    expect(first.text).not.toMatch(/sensitive|sealed|pending|Unrelated/);
    expect((await viewer.get(path)).body).toEqual(first.body);
    expect((await db.execute(sql`select 1 from proposals.projects`)).rowCount).toBe(0);
    expect((await db.execute(sql`select 1 from proposals.job_handoffs`)).rowCount).toBe(0);

    // A native project already present through the opportunity replaces the directory entry.
    await db.execute(sql`insert into proposals.quotes(id,tenant_id,opportunity_id,number,version,status,expires_on,content,rev,created_at,updated_at)
      values ('quote-a',${tenant},'opp-a','Q-1',1,'accepted','','{}',1,'','')`);
    await db.execute(sql`insert into proposals.projects(id,tenant_id,number,name,client_id,opportunity_id,quote_id,status,
      accepted,bom,contract_cents,base_contract_cents,payment_schedule,contract_quote,rev,created_at,updated_at)
      values ('project-a',${tenant},'P-1','Theater','client-a','opp-a','quote-a','planning','{}','[]',100,100,'[]','{}',1,'','')`);
    const next = await viewer.get(path).expect(200);
    expect((next.body as DToolsProject[]).map(r => r.id).sort()).toEqual(['b','c','d']);
  });

  it('enforces Proposals, Clients and Projects access separately', async () => {
    await agent().get(path).expect(401);
    await createUser({ role: 'technician', email });
    await (await loggedIn(email)).get(path).expect(403);
    const va = await createUser({ role: 'virtual_assistant', email: 'va@example.invalid' });
    const viewer = await loggedIn(va.email);
    await db.insert(projects).values({ name: 'CRM only', dtoolsId: 'job' });
    await db.execute(sql`insert into projects.projects (id,name,dtools_project_id) values ('mat','Material details','job')`);
    await db.insert(userPermissionOverrides).values({ userId: va.id, module: 'projects', level: 'none' });
    expect((await viewer.get(path).expect(200)).body).toMatchObject([{ name: 'CRM only', materials: [] }]);
    await db.execute(sql`insert into proposals.dt_history(kind,source_id,title,published,payload) values ('project','private','CRM restricted',true,'sealed')`);
    await db.insert(userPermissionOverrides).values({ userId: va.id, module: 'crm', level: 'none' });
    expect((await viewer.get(path).expect(200)).body).toEqual([]);
  });
});
