import { afterAll, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { Request, Response } from 'express';
import { drizzle } from 'drizzle-orm/node-postgres';
import * as schema from '@shared/schema';
import { ACTIVITY_APPS } from '@shared/activity';
import { ActivityPool, activityContext, purgeExpiredActivity } from '../../server/activity/capture';

// One connection forces requests with different principals to queue and reuse
// the same client. Keep fixtures transaction-local except for the queue test.
const pool = new ActivityPool({ connectionString: process.env.DATABASE_URL, max: 1 });
afterAll(() => pool.end());

function runAs<T>(principal: Partial<Request['principal']>, work: () => Promise<T>): Promise<T> {
  const req = {} as Request;
  return new Promise((resolve, reject) => {
    activityContext(req, {} as Response, () => {
      req.principal = principal as Request['principal'];
      work().then(resolve, reject);
    });
  });
}

it('captures a deleted item, ignores no-op edits and never copies note or credential values', async () => {
  const client = await pool.connect();
  const id = randomUUID();
  const itemId = randomUUID();
  try {
    await client.query('begin');
    await client.query('insert into projects.projects(id, name) values($1,$2)', [id,'Demo project']);
    await client.query('update projects.projects set wifi_new_password=$2, notes=$2 where id=$1', [id,'keep-this-private']);
    await client.query('insert into projects.items(id,project_id,item_name) values($1,$2,$3)', [itemId,id,'Access point']);
    await client.query('update projects.items set qty_required=4 where id=$1', [itemId]);
    await client.query('update projects.items set qty_required=4, updated_at=now() where id=$1', [itemId]);
    await client.query('delete from projects.items where id=$1', [itemId]);
    const { rows } = await client.query('select * from core.app_activity where entity_id=any($1) order by at', [[id,itemId]]);
    expect(rows.map(row => row.action)).toEqual(['create','update','create','update','delete']);
    expect(rows[3].changes).toEqual([{ field: 'qty_required', before: '0', after: '4' }]);
    expect(rows[4]).toMatchObject({ module: 'projects', label: 'Access point', actor_kind: 'system' });
    expect(JSON.stringify(rows)).not.toContain('keep-this-private');
  } finally {
    await client.query('rollback');
    client.release();
  }
  expect((await pool.query('select id from core.app_activity where entity_id=$1',[itemId])).rows).toEqual([]);
});

it('keeps actors isolated across pooled statements, transactions, bots and background updates', async () => {
  const role = randomUUID(), userId = randomUUID(), tokenId = randomUUID(), trackId = randomUUID();
  const ids = [randomUUID(),randomUUID(),randomUUID()];
  try {
    await pool.query("insert into core.roles(id,key,name) values ($1,$2,'Activity tester')", [role,role]);
    await pool.query("insert into core.users(id,email,name,role_id) values ($1,$2,'Tester',$3)", [userId,userId+'@example.test',role]);
    await pool.query("insert into core.api_tokens(id,name,user_id,token_hash,token_prefix) values ($1,'Test bot',$2,$3,'test')", [tokenId,userId,tokenId]);
    await pool.query('insert into protrack.users (id,core_user_id) values ($1,$2)', [trackId,userId]);
    const add = (id: string) => pool.query({
      text: "insert into protrack.packages (id,user_id,name,tracking_number,carrier) values ($1,$2,'Speakers',$3,'ups')",
      values: [id,trackId,id],
    });
    await Promise.all([
      runAs({ via:'session',userId }, () => add(ids[0]!)),
      runAs({ via:'token',userId,tokenId }, () => add(ids[1]!)),
      add(ids[2]!),
    ]);
    const { rows } = await pool.query('select * from core.app_activity where entity_id=any($1)',[ids]);
    expect(rows).toHaveLength(3);
    for (const [i, kind] of ['user','bot','system'].entries()) {
      expect(rows.find(row => row.entity_id === ids[i])).toMatchObject({
        actor_kind: kind, actor_user_id: i === 2 ? null : userId, owner_user_id: userId,
        actor_label: ['Tester','Test bot','System'][i],
      });
    }
    await runAs({ via:'session',userId }, async () => {
      const client = await pool.connect();
      try {
        await client.query('begin');
        await client.query("update protrack.packages set status='delivered' where id=$1", [ids[0]]);
        await client.query("insert into core.notifications(user_id,module,kind,title) values ($1,'protrack','test','Example')", [userId]);
        const { rows } = await client.query('select * from core.app_activity where actor_user_id=$1 and action=$2', [userId,'update']);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ actor_kind:'user', module:'protrack', changes:[{field:'status',before:'pending',after:'delivered'}] });
        expect((await client.query('select id from core.app_activity where actor_user_id=$1 and action=$2', [userId,'create'])).rows).toHaveLength(2);
      } finally {
        await client.query('rollback');
        client.release();
      }
    });
  } finally {
    await pool.query('delete from protrack.packages where id=any($1)',[ids]);
    await pool.query('delete from protrack.users where id=$1',[trackId]);
    await pool.query('delete from core.users where id=$1',[userId]);
    await pool.query('delete from core.roles where id=$1',[role]);
    await pool.query('delete from core.app_activity where entity_id=any($1)',[[...ids,role,userId]]);
  }
});

it('prunes only the activity projection after 21 days and preserves source and long-term audit records', async () => {
  const client = await pool.connect();
  const location = randomUUID(), folder = randomUUID(), item = randomUUID();
  try {
    await client.query('begin');
    await client.query("insert into inventory.locations(id,name) values ($1,'Storage')", [location]);
    await client.query("insert into inventory.folders(id,location_id,name) values ($1,$2,'Wi-Fi')", [folder,location]);
    await client.query("insert into inventory.items(id,folder_id,name,category) values ($1,$2,'Router','device')", [item,folder]);
    await client.query("update core.app_activity set at=now()-interval '22 days' where entity_id=$1",[item]);
    await client.query("insert into core.audit_log(at,actor_kind,module,action,entity_id) values (now()-interval '25 days','system','inventory','test',$1)", [item]);
    await client.query("update inventory.items set quantity=7 where id=$1",[item]);
    await purgeExpiredActivity(drizzle(client, { schema }));
    const { rows } = await client.query('select * from core.app_activity where entity_id=$1',[item]);
    expect(rows).toHaveLength(1);
    expect(rows[0].changes).toEqual([{field:'quantity',before:'0',after:'7'}]);
    expect((await client.query('select id from core.audit_log where entity_id=$1',[item])).rows).toHaveLength(1);
    expect((await client.query('select quantity from inventory.items where id=$1',[item])).rows).toEqual([{quantity:7}]);
  } finally {
    await client.query('rollback');
    client.release();
  }
});

it('installs coverage for every activity app and compiles every update comparison on a synthetic row', async () => {
  const client = await pool.connect();
  try {
    await client.query('begin');
    const { rows } = await client.query(`
      select p.prosrc from pg_trigger t join pg_proc p on p.oid=t.tgfoid
      where t.tgname='app_activity'`);
    for (const { key } of ACTIVITY_APPS) {
      expect(rows.some(row => row.prosrc.includes("core.record_app_change('" + key + "',")), key).toBe(true);
    }
    // PL/pgSQL defers some checks until the first update. Use empty copies of
    // the source shapes so a missing column or incompatible comparison fails
    // this test, without touching real business records or other triggers.
    await client.query(`
      do $$
      declare src record;
      begin
        for src in select tgrelid::regclass as tbl,tgfoid::regproc as fn from pg_trigger where tgname='app_activity' loop
          execute format('create temp table pt_activity_shape as select * from %s with no data',src.tbl);
          insert into pt_activity_shape default values;
          execute format('create trigger capture after update on pt_activity_shape for each row execute function %s()',src.fn);
          execute format('update pt_activity_shape set %1$I = %1$I',
            (select attname from pg_attribute where attrelid=src.tbl and attnum>0 and not attisdropped order by attnum limit 1));
          drop table pt_activity_shape;
        end loop;
      end $$`);
  } finally {
    await client.query('rollback');
    client.release();
  }
});

it('searches by person, record, and literal text, pages without gaps, and hides expired changes before cleanup', async () => {
  const client = await pool.connect();
  try {
    await client.query('begin');
    const { findActivity } = await import('../../server/activity/search');
    const db = drizzle(client,{schema});
    const record = randomUUID();
    const userId = randomUUID();
    const other = randomUUID();
    const p = { via: 'session' as const, isAdmin: false, access: { inventory:'edit' as const }, userId,
      name:'Alice',roleName:'Test',roleId:randomUUID(),email:'test@example.test' };
    await client.query(`insert into core.app_activity (module, entity, entity_id, actor_kind, actor_label, actor_user_id, label, action, at)
      select 'inventory','part',$1,'user','Alice',case when i=54 then $3::uuid else $2::uuid end,
      case when i=53 then 'Not a match' else '100%_fixture' end, 'update', now() - case when i=52 then interval '22 days' else interval '1 hour' end
      from generate_series(1,54) as i`, [record,userId,other]);
    const filter = { module:'inventory',actor:'alice',record,q:'%_' };
    const first = await findActivity(db,p,filter);
    expect(first.items).toHaveLength(50);
    const second = await findActivity(db,p,{...filter,cursor:first.next!});
    expect(second.next).toBeNull();
    expect(new Set([...first.items,...second.items].map(i => i.id)).size).toBe(51);
    expect((await findActivity(db,p,{...filter, actor:'different'})).items).toHaveLength(0);
  } finally {
    await client.query('rollback');
    client.release();
  }
});

it('records company switches, skips scheduled checkpoints, and never logs actual notification deliveries', async () => {
  const client = await pool.connect();
  try {
    await client.query('begin');
    const id = randomUUID();
    const key = 'company:notify-' + id;
    await client.query('insert into timeclock.app_settings (key,value) values ($1,$2), ($3,$2)',[key,'true','timeclock-job:'+id]);
    const result = await client.query("select entity_id from core.app_activity where entity_id like $1",['%'+id]);
    expect(result.rows).toEqual([{ entity_id:key }]);
    expect((await client.query("select 1 from pg_trigger where tgrelid='core.notifications'::regclass and tgname='app_activity'")).rowCount).toBe(0);
  } finally {
    await client.query('rollback');
    client.release();
  }
});
