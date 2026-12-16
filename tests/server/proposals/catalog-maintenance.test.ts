import { describe, expect, it, vi } from 'vitest';
import sharp from 'sharp';
import { equipmentRates } from '@shared/proposals/catalogPricing';
import { applyMaintenance, downloadPhoto, maintenanceBatch, photoOrigin } from '../../../server/proposals/services/catalogMaintenance';
import type { AppContext, Principal } from '../../../server/proposals/context';

const url = 'https://files.d-tools.com/Visualizations/photo.png';
const row = { id: 'one', updatedAt: 'v1', name: 'Indoor Camera', description: 'Monitors a room.' };
const principal = { tenantId: 'mine' } as Principal;
describe('Catalog maintenance', () => {
  it('distinguishes margin from markup and shows losses', () => {
    expect(equipmentRates(30660,21900)?.markup).toBe(40);
    expect(equipmentRates(30660,21900)?.margin).toBeCloseTo(28.571);
    expect(equipmentRates(150,200)?.margin).toBeLessThan(0);
    expect(equipmentRates(100,100)).toEqual({margin:0, markup:0});
    expect(equipmentRates(null,25)).toBeNull();
    expect(equipmentRates(123,0)).toBeNull();
    expect(equipmentRates(0,0)).toBeNull();
  });
  it('only accepts owned image references on known paths', () => {
    expect(photoOrigin(url).href).toBe(url);
    for (const bad of ['http://files.d-tools.com/Visualizations/a',url+'?token=x','https://files.d-tools.com.invalid/Visualizations/a','https://files.d-tools.com/other/a','https://invalid@files.d-tools.com/Visualizations/a']) {
      expect(() => photoOrigin(bad)).toThrow();
    }
  });
  it('validates the actual image and limits size before decoding', async () => {
    const data = await sharp({ create:{width:30,height:70,channels:3,background:'white'} }).png().toBuffer();
    const fetch = vi.fn(async () => new Response(new Uint8Array(data)));
    const ctx = { fetch } as unknown as AppContext;
    expect((await downloadPhoto(ctx,url)).bytes.equals(data)).toBe(true);
    expect(fetch).toHaveBeenCalledWith(new URL(url),expect.objectContaining({redirect:'error',credentials:'omit'}));
    fetch.mockResolvedValueOnce(new Response('bad'));
    await expect(downloadPhoto(ctx,url)).rejects.toThrow();
    fetch.mockResolvedValueOnce(new Response('body',{headers:{'content-length':'10000000'}}));
    await expect(downloadPhoto(ctx,url)).rejects.toThrow();
  });
  it('rejects financial edits and skips stale products before storage access', async () => {
    expect(maintenanceBatch.safeParse({action:'copy',rows:[{...row,costCents:1}]}).success).toBe(false);
    const run = vi.fn();
    const get = vi.fn(async () => ({updated_at:'v2'}));
    const ctx = {db:{prepare:()=>({get,run})}} as unknown as AppContext;
    const res = await applyMaintenance(ctx,principal,{action:'copy',rows:[row]});
    expect(res.results[0].status).toBe('conflict');
    expect(get).toHaveBeenCalledWith('mine','one');
    expect(run).not.toHaveBeenCalled();
  });
});
