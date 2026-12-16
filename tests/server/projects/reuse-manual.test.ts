import { expect, it, vi, beforeEach } from 'vitest';
import { createHash } from 'node:crypto';
import { reuseManual } from '../../../server/projects/reuse-manual';
import { manualCoverage } from '@shared/projects/catalog-manuals';

const mocks = vi.hoisted(() => ({ candidates: vi.fn(), write: vi.fn(), saved: vi.fn() }));
vi.mock('../../../server/db', () => ({ getDb: () => ({
  select: () => ({ from: () => ({ where: () => ({ limit: mocks.candidates }) }) }),
  update: () => ({ set: mocks.write }),
}) }));
vi.mock('../../../server/projects/mcp-files', () => ({ manualLocation: () => ({ objectName: 'manuals/guide.pdf' }) }));
const data = Buffer.from('%PDF-1.7 test');
const file = { fileName: 'Brand - M123, M125 - Installation.pdf', digest: createHash('sha256').update(data).digest('hex'), size: data.length };
const legacy = { id: 'old', fileName: 'Legacy Guide.pdf', fileUrl: '/os-manuals/manuals/guide.pdf' };
beforeEach(() => {
  vi.clearAllMocks();
  mocks.candidates.mockResolvedValue([legacy]);
  mocks.write.mockReturnValue({ where: () => ({ returning: mocks.saved }) });
  mocks.saved.mockResolvedValue([{id: 'old'}]);
});
it('retains the original filename and updates only its prefix after a byte match', async () => {
  expect(await reuseManual(file, async () => data)).toMatchObject({reused:true});
  const next = 'Brand - M123, M125 - Legacy Guide.pdf';
  expect(mocks.write).toHaveBeenCalledWith({fileName:next});
  expect(manualCoverage(next)).toEqual(manualCoverage(file.fileName));
  mocks.candidates.mockResolvedValue([{...legacy,fileName:next}]);
  expect(await reuseManual(file, async () => data)).toMatchObject({reused:true});
  expect(mocks.write).toHaveBeenCalledTimes(1);
});
it('does not tag a same-size different PDF or an unrelated filename', async () => {
  expect(await reuseManual(file, async () => Buffer.alloc(data.length))).toMatchObject({reused:false});
  expect(await reuseManual({...file,fileName:'guide.pdf'}, async () => data)).toMatchObject({status:400});
  expect(mocks.write).not.toHaveBeenCalled();
});
it('protects existing model assignments and refuses concurrent changes', async () => {
  mocks.candidates.mockResolvedValueOnce([{...legacy,fileName:'Other - M123 - Guide.pdf'}]);
  expect(await reuseManual(file, async () => data)).toMatchObject({status:409});
  expect(mocks.write).not.toHaveBeenCalled();
  mocks.saved.mockResolvedValue([]);
  expect(await reuseManual(file, async () => data)).toMatchObject({status:409});
});
