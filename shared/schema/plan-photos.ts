import { index, primaryKey, uuid } from 'drizzle-orm/pg-core';
import { files } from './core';
import { layout, layoutPlans } from './layout';
import { photos } from './photos';

export const planPhotos = layout.table('plan_photos', {
  planId: uuid('plan_id').notNull().references(() => layoutPlans.id, { onDelete: 'cascade' }),
  photoId: uuid('photo_id').notNull().references(() => photos.id, { onDelete: 'cascade' }),
  originalFileId: uuid('original_file_id').notNull().references(() => files.id, { onDelete: 'restrict' }),
  annotatedFileId: uuid('annotated_file_id').references(() => files.id, { onDelete: 'restrict' }),
}, t => [
  primaryKey({ columns: [t.planId, t.photoId] }),
  index('plan_photos_annotated_idx').on(t.annotatedFileId),
  index('plan_photos_original_idx').on(t.originalFileId),
]);
