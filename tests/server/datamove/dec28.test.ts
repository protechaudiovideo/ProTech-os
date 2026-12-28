import {it,expect} from 'vitest';
import {sql} from 'drizzle-orm';
import {getDb} from '../../../server/db';
import {decode,reconcile} from '../../../server/datamove/dec28';
it('rejects any unreviewed file',()=>{
  expect(()=>decode('protrack','bogus')).toThrow();
  expect(()=>decode('timeclock','bogus')).toThrow();
});
it('preserves source IDs, prevents replays, detects overlapping work and tracking collisions',async()=>{
  const db=getDb();
  const stop=new Error('done');
  await expect(db.transaction(async tx=>{
    await tx.execute(sql`insert into timeclock.users(id,username,first_name,last_name) values ('test28','test28','XX','XX')`);
    await tx.execute(sql`insert into protrack.users(id) values ('test28')`);
    const entry={id:'t28',user_id:'test28',clock_in_time:'2026-12-01 09:00',clock_out_time:'2026-12-01 16:00',location_type:'remote'};
    const time={users:[],projects:[],time_entries:[entry],clock_in_requests:[],clock_out_requests:[],paychecks:[]};
    expect(await reconcile(tx,'timeclock',time)).toMatchObject({failures:[],report:{time_entries:{inserted:1}}});
    expect(await reconcile(tx,'timeclock',time)).toMatchObject({failures:[],report:{time_entries:{inserted:0,different:0}}});
    expect((await reconcile(tx,'timeclock',{...time,time_entries:[{...entry,id:'new'}]})).failures.length).toBe(1);
    const pkg={id:'p28',user_id:'test28',carrier:'ups',tracking_number:'AB-28',status:'delivered'};
    const parcels={labels:[],packages:[pkg],tracking_events:[],package_labels:[]};
    expect(await reconcile(tx,'protrack',parcels)).toMatchObject({failures:[],report:{packages:{inserted:1}}});
    expect(await reconcile(tx,'protrack',parcels)).toMatchObject({failures:[],report:{packages:{inserted:0,different:0}}});
    expect((await reconcile(tx,'protrack',{...parcels,packages:[{...pkg,id:'p29',tracking_number:'ab28'}]})).failures.length).toBe(1);
    throw stop;
  })).rejects.toBe(stop);
});
