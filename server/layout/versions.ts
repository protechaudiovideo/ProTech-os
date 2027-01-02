import { z } from 'zod';

const expectedVersion = z.number().int().positive();
const folder = z.string().trim().max(80).regex(/^[^\u0000-\u001f]*$/, 'Choose a folder name without control characters.');
export const fileFields = { expectedVersion, folder, expectedFolder: folder.optional() };
export const saveAsFields = {
  expectedVersion, folder, name: z.string().trim().min(1).max(120), requestId: z.string().uuid(),
  recoverVersion: expectedVersion.optional(),
};
export const issueFields = { expectedVersion, preview: z.boolean(), token: z.string().length(64).optional() };
