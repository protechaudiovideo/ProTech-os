import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { deploymentHeaders, verifyDevelopmentRelease } from '../../server/core/feedback-proof';
import { revision } from '../../server/platform/mcp-refresh';
import { agent } from './helpers';

const demo = '1'.repeat(40);
const main = '2'.repeat(40);
const health = 'https://os.protechaudiovideo.com/api/health';
const mock = vi.fn();
beforeEach(() => {
  vi.stubEnv('VERCEL_ENV','production');
  vi.stubEnv('APP_URL', 'https://os.protechaudiovideo.com/');
  vi.stubEnv('VERCEL_GIT_COMMIT_MESSAGE', 'Release verified demo ' + demo);
  vi.stubEnv('VERCEL_GIT_COMMIT_SHA', main);
  vi.stubGlobal('fetch', mock);
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); mock.mockReset(); });

it('exposes only validated revision identifiers on the health check and keeps the health response stable', async () => {
  const r = await agent().get('/api/health').expect(200);
  expect(r.headers['x-protech-commit']).toBe(main);
  expect(r.headers['x-protech-demo']).toBe(demo);
  expect(r.headers['x-protech-revision']).toBe(revision);
  expect(r.body).toEqual({ok:true});
  vi.stubEnv('VERCEL_GIT_COMMIT_MESSAGE', 'Release verified demo ' + demo + '\nnot a release');
  expect(deploymentHeaders()).toEqual({'X-ProTech-Commit':main});
  vi.stubEnv('VERCEL_GIT_COMMIT_SHA', 'invalid');
  expect(deploymentHeaders()).toEqual({});
});

it('rejects a stale release or preview before networking', async () => {
  await expect(verifyDevelopmentRelease(main, main)).rejects.toThrow();
  await expect(verifyDevelopmentRelease(demo, demo)).rejects.toThrow();
  vi.stubEnv('VERCEL_ENV','preview');
  await expect(verifyDevelopmentRelease(demo, main)).rejects.toThrow();
  expect(mock).not.toHaveBeenCalled();
});

it('requires the promoted revision AND a live canonical health response', async () => {
  const headers = {...deploymentHeaders(), 'X-ProTech-Revision':revision};
  mock.mockResolvedValueOnce(Response.json({ok:false}, {headers}))
    .mockResolvedValueOnce(Response.json({ok:true}, {headers:{...headers,'X-ProTech-Revision':'stale'}}))
    .mockResolvedValueOnce(Response.json({ok:true}, {headers:{...headers,'X-ProTech-Demo':main}}))
    .mockRejectedValueOnce(new Error('timeout'))
    .mockResolvedValueOnce(Response.json({ok:true}, {headers}));
  for(let i=0; i<4; i++) await expect(verifyDevelopmentRelease(demo, main)).rejects.toThrow();
  await expect(verifyDevelopmentRelease(demo, main)).resolves.toBeUndefined();
  expect(mock).toHaveBeenCalledWith(health,expect.objectContaining({redirect:'error',cache:'no-store'}));
});
