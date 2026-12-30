import { randomUUID } from 'node:crypto';
import { test as base } from '@playwright/test';
import pg from 'pg';
import { E2E_DB } from '../../playwright.config';

export const test = base.extend<{ job: { db: pg.Client; jobId: string; projectId: string } }>({
  job: async ({}, use) => {
    const url = new URL(E2E_DB);
    if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || !url.pathname.endsWith('_e2e')) {
      throw Error('Project note tests need a local E2E database.');
    }
    const db = new pg.Client({ connectionString: E2E_DB });
    const jobId = randomUUID(), projectId = randomUUID();
    await db.connect();
    try {
      await db.query("insert into core.projects(id, name, status) values ($1, 'Media room', 'active')", [jobId]);
      await db.query("insert into projects.projects(id, name, core_project_id) values ($1, 'Maple Residence', $2)", [projectId, jobId]);
      await use({ db, jobId, projectId });
    } finally {
      try {
        await db.query('delete from projects.project_notes where project_id in (select id from projects.projects where core_project_id=$1)', [jobId]);
        await db.query("delete from core.files where module='project-note-voice' and entity_id=$1", [projectId]);
        const photos = await db.query('delete from core.photos where job_id=$1 returning id', [jobId]);
        if (photos.rowCount) {
          await db.query("delete from core.files where module='photos' and entity='photo' and entity_id=any($1::text[])",
            [photos.rows.map(row => row.id)]);
        }
        await db.query('delete from projects.projects where core_project_id=$1 or id=$2', [jobId, projectId]);
        await db.query('delete from core.projects where id=$1', [jobId]);
      } finally { await db.end(); }
    }
  },
});
