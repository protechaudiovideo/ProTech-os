import { beforeEach, expect, it } from 'vitest';
import request from 'supertest';
import JSZip from 'jszip';
import sharp from 'sharp';
import { eq } from 'drizzle-orm';
import { photos } from '@shared/schema';
import { savePhoto } from '../../server/photos/api';
import { saveFile } from '../../server/platform/files';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

beforeEach(resetDb);
const bytes = (res: request.Response, cb: (err: Error | null, body: Buffer) => void) => {
  const parts: Buffer[] = [];
  res.on('data', (chunk: Buffer) => parts.push(chunk));
  res.on('end', () => cb(null, Buffer.concat(parts)));
};

it('opens a higher resolution original without replacing the existing upload or exposing another photo', async () => {
  const owner = await createUser({ role:'admin', email:'images@example.test' });
  const agent = await loggedIn(owner.email);
  const image = (width: number) => sharp({ create: { width, height: width, channels: 3, background: '#236484' } }).jpeg().toBuffer();
  const native = await image(160);
  const master = await image(240);
  const capture = (key:string) => savePhoto(db,{ customerId:null, jobId:null, source:'app',sourceRef:'app:upload:'+key,
    takenAt:new Date(), original:{data:native, contentType:'image/jpeg'} });
  const { photoId:id } = await capture('first');
  const { photoId:other } = await capture('second');
  const path = '/api/photos/'+id;
  const original = (await agent.get(path).expect(200)).body.urls.original;
  await agent.get(path+'/image/companycam').expect(404);
  const file = await saveFile(db,{ module:'photos', filename:id+'-source.jpg', contentType:'image/jpeg',
    data:master, entity:'photo',entityId:id });
  for (const target of [id,other]) {
    await db.update(photos).set({extra:{companycam:{alternateOriginalFileId:file.id}}}).where(eq(photos.id,target));
  }
  const detail = (await agent.get(path).expect(200)).body;
  expect(detail.urls.appOriginal).toBe(original);
  expect(detail.urls.original).toContain('/image/companycam?v=');
  expect((await agent.get(detail.urls.original).buffer(true).parse(bytes).expect(200)).body).toEqual(master);
  expect((await agent.get(original).buffer(true).parse(bytes).expect(200)).body).toEqual(native);
  await request(app).get(detail.urls.original).expect(401);
  await agent.get('/api/photos/'+other+'/image/companycam').expect(404);
  for (const target of [id,other]) {
    const resp = await agent.get('/api/photos/zip?ids='+target).buffer(true).parse(bytes).expect(200);
    const zip = await JSZip.loadAsync(resp.body);
    const members = Object.values(zip.files).filter(x=>!x.dir && x.name !== 'photos.csv');
    expect(members).toHaveLength(1);
    expect(await members[0]!.async('nodebuffer')).toEqual(target === id ? master : native);
  }
});
