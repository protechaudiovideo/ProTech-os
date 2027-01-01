import { eq } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { products } from '@shared/schema';
import { planSignals } from '../../server/rackbuilder/lib/signals';
import { roomPortEvidence, rackPortEvidence } from '../../server/rackbuilder/lib/signal-evidence';
import { db, resetDb } from './helpers';

it('projects only named technical counts for a matching product awaiting port verification',async()=>{
  await resetDb();
  const model='TV-A1-US';
  const manufacturerSpecs={status:'ready' as const,url:'https://example.com/product',checkedAt:null,
    fields:{'HDMI inputs':'3 (rear)','Unrelated quote':'Private', 'Operating power':'200 W'}};
  const product={name:'Example television',brand:'Example',model,manufacturerSpecs};
  const [{id}]=await db.insert(products).values(product).returning({id:products.id});
  // Product creation queues intake. Simulate the worker completing the lookup.
  await db.update(products).set({manufacturerSpecs}).where(eq(products.id,id));
  const exact={brand:'Example',model};
  const lookup=await roomPortEvidence([exact]);
  expect(lookup({...exact,model:'TV-A1'})).toEqual({});
  expect(lookup({...exact,brand:'Different'})).toEqual({});
  const endpoint={sku:model,sourceKey:'physical:0',location:'Sunroom',manufacturer:'Example',category:'TV',name:'TV',model,
    poeDrawW:null,...lookup(exact)};
  const plan=planSignals([],new Map(),[endpoint]);
  expect(plan.units[0].ports).toEqual([]);
  expect(plan.units[0].portEvidence?.groups).toEqual([{kind:'hdmi',label:'HDMI',count:3,face:'rear',direction:'in',source:'page'}]);
  expect(JSON.stringify(plan)).not.toContain('Private');
  expect(rackPortEvidence({...manufacturerSpecs,url:'javascript:void(0)'})).toEqual({});
  expect(rackPortEvidence({...manufacturerSpecs,status:'pending'})).toEqual({});
  await db.insert(products).values({...product,name:'Conflicting TV'});
  expect((await roomPortEvidence([exact]))(exact)).toEqual({});
});
