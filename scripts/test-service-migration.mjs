// Use only a disposable loopback test database. Roll back the entire service
// release, including the old rule edit and the legacy uniqueness constraint.
import pg from 'pg';
import assert from 'node:assert/strict';
import {readMigrationFiles} from 'drizzle-orm/migrator';
const url=new URL(process.env.SERVICE_MIGRATION_TEST_URL);
assert(url.hostname==='127.0.0.1'&&url.pathname.endsWith('_test'));
const c=new pg.Client({connectionString:url.href});
await c.connect();
try{
 await c.query('BEGIN');
 assert.equal((await c.query("select to_regnamespace('core') as ns")).rows[0].ns,null,'Use an empty disposable database');
 const migrations=readMigrationFiles({migrationsFolder:'migrations'});
 for(const m of migrations.slice(0,80))for(const stmt of m.sql)await c.query(stmt);
 const tiers=['Essentials+','Priority','Proactive','Signature'].map((name,i)=>({name,monthlyCents:[6900,16900,24900,48900][i],recommendUpToCents:[1500000,5000000,0,0][i],neverDefault:i===3}));
 await c.query("insert into core.business_rules(key,value) values ('proposalPricing',$1)",[JSON.stringify({servicePlans:tiers})]);
 await c.query('SAVEPOINT before_service');
 const apply=async()=>{for(const m of migrations.slice(80,83))for(const stmt of m.sql)await c.query(stmt)};
 await apply();
 const read=async()=> (await c.query("select value->'servicePlans' as tiers from core.business_rules where key='proposalPricing'")).rows[0].tiers;
 assert.deepEqual((await read()).map(t=>t.recommendUpToCents),[999999,4999999,0,0]);
 await c.query('ROLLBACK TO before_service');
 assert.deepEqual(await read(),tiers);
 assert.deepEqual((await c.query("select to_regclass('core.service_contracts') is null as absent,to_regclass('core.service_plans_one_active_idx') is not null as legacy")).rows[0],{absent:true,legacy:true});
 tiers[0].monthlyCents=5700;
 await c.query("update core.business_rules set value=$1 where key='proposalPricing'",[JSON.stringify({servicePlans:tiers})]);
 await apply();
 assert.deepEqual(await read(),tiers);
 console.log('Service migrations applied, rolled back and reapplied. Saved stock and custom prices verified.');
}finally{await c.query('ROLLBACK');await c.end()}
