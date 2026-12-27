// Product Manuals: "Restore files from a zip" (D-51 follow-up). Manual rows copied from the old Projects app point at
// PDFs that were never moved; an admin picks the old app's "Download all manuals" zip and the browser sends each PDF
// back to the key its row points to.
import { expect, test } from '@playwright/test';
import pg from 'pg';
import { zipSync, strToU8 } from 'fflate';
import { login } from './login';
import { E2E_DB } from '../../playwright.config';

const pdf = (label: string) => strToU8(`%PDF-1.4\n% ${label}\n${'x'.repeat(2000)}\n%%EOF\n`);

test('an admin restores missing manual PDFs from a zip; a second run finds them all there', async ({ page }, info) => {
  const run = `${info.project.name}-${Date.now()}`;
  const tag = `Zip ${run}`;
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await login(page, 'pm@e2e.test');
  await page.goto('/jobs/manuals');
  await expect(page.getByTestId('text-page-title')).toBeVisible();

  // One manual already stored (through the app's upload) and three as the data move copies them: rows only.
  const stored = await page.evaluate(async (tag) => {
    const form = new FormData();
    form.append('file', new File(['%PDF-1.4\n% stored\n'], 'stored.pdf', { type: 'application/pdf' }));
    form.append('name', `${tag} WattBox 800`);
    const r = await fetch('/api/projects/manuals/upload', { method: 'POST', body: form });
    return r.json() as Promise<{ id: string }>;
  }, tag);
  const files = {
    amp: `1700000000000-aaa111-amp-${run}.pdf`,
    cam: `1700000000001-bbb222-cam-${'MultiRoomSpeaker'.repeat(6)}-${run}.pdf`,
    sw: `1700000000002-ccc333-sw-${run}.pdf`,
    gone: `1700000000003-ddd444-gone-${run}.pdf`,
  };
  const c = new pg.Client({ connectionString: E2E_DB });
  await c.connect();
  const ids: Record<string, string> = {};
  try {
    const add = async (key: keyof typeof files, name: string) => {
      ids[key] = (await c.query(
        `insert into projects.product_manuals (name, file_name, file_url, file_size) values ($1, $2, $3, null) returning id`,
        [name, `${key}.pdf`, `/os-manuals/manuals/${files[key]}`],
      )).rows[0].id;
    };
    await add('amp', `${tag} Sonos: Amp`); // download-all name "… Sonos_ Amp.pdf"
    await add('cam', `${tag} Luma 510 camera`); // the zip has its raw stored file
    await add('sw', `${tag} Araknis Switch`); // renamed by hand in the zip
    await add('gone', `${tag} Not in the zip`);
  } finally { await c.end(); }

  // The zip, as the old app's "Download all manuals" makes it, plus what a re-zipped folder may carry.
  const zip = Buffer.from(zipSync({
    [`${tag} Sonos_ Amp.pdf`]: pdf('amp'),
    [`Product_Manuals/${files.cam}`]: [pdf('cam'), { level: 0 }], // stored, not deflated
    [`${tag.toLowerCase()} araknis-switch.pdf`]: pdf('switch'),
    [`${tag} WattBox 800.pdf`]: pdf('wattbox'),
    [`${tag} Unknown remote.pdf`]: pdf('unknown'),
    'notes.txt': strToU8('not a manual'),
    [`__MACOSX/._${tag} Sonos_ Amp.pdf`]: strToU8('mac resource fork'),
  }, { level: 6 }));

  await page.reload();
  await page.getByTestId('input-search-manuals').fill(tag);
  for (const id of Object.values(ids)) await expect(page.getByTestId(`card-manual-${id}`)).toHaveAttribute('data-file-status', 'missing');
  await expect(page.getByTestId('text-manuals-missing')).toBeVisible();
  await page.getByTestId('button-restore-manuals').click();
  const dialog = page.getByTestId('dialog-restore-manuals');
  await expect(dialog).toBeVisible();
  await page.getByTestId('input-restore-zip').setInputFiles({ name: 'Product_Manuals.zip', mimeType: 'application/zip', buffer: zip });
  await expect(page.getByTestId('text-restore-plan')).toContainText('3 PDFs to restore');
  // Hold the first requests so even tiny test files exercise the concurrent progress state.
  let resume!: () => void;
  const held = new Promise<void>((resolve) => { resume = resolve; });
  const restoreUrl = '**/api/projects/manuals/*/restore';
  await page.route(restoreUrl, async (route) => { await held; await route.continue(); });
  try {
    await page.getByTestId('button-restore-start').click();
    const filenames = page.getByTestId('restore-filenames');
    await expect(filenames).toContainText(files.cam);
    // PageTools stays mounted behind the modal. Editing must remain inaccessible during restore.
    await expect(page.getByRole('button', { name: 'Edit manuals' })).toBeHidden();
    expect(await page.getByTestId('button-toggle-edit-mode').evaluate(edit => {
      const { x, y, width, height } = edit.getBoundingClientRect();
      return edit.contains(document.elementFromPoint(x + width / 2, y + height / 2));
    })).toBe(false);
    for (const expanded of [false, true]) {
      if (expanded) await filenames.locator('summary').click();
      if (expanded) await expect(filenames.getByText(files.cam, { exact: true }).last()).toBeVisible();
      const bounds = (await dialog.boundingBox())!;
      for (const el of [page.getByTestId('restore-progress'), dialog.getByRole('progressbar'), page.getByTestId('button-restore-stop')]) {
        const box = (await el.boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(bounds.x);
        expect(box.x + box.width).toBeLessThanOrEqual(bounds.x + bounds.width);
        expect(await el.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
      }
    }
  } finally {
    resume();
  }
  const summary = page.getByTestId('restore-summary');
  await expect(summary).toBeVisible({ timeout: 30_000 });
  await page.unroute(restoreUrl);
  await expect(page.getByTestId('text-restore-restored')).toHaveText(/3 files restored/);
  await expect(page.getByTestId('text-restore-present')).toHaveText('1 file already there');
  await expect(page.getByTestId('text-restore-unmatched')).toHaveText('1 PDF in the zip with no matching manual');
  await expect(page.getByTestId('text-restore-failed')).toHaveCount(0);
  await page.getByTestId('list-restore-unmatched').locator('summary').click();
  await expect(page.getByTestId('list-restore-unmatched')).toContainText(`${tag} Unknown remote.pdf`);
  // Still missing: the one manual the zip did not have (other tests' not-moved manuals may be listed too).
  const stillMissing = page.getByTestId('list-restore-still-missing');
  await stillMissing.locator('summary').click();
  await expect(stillMissing).toContainText(`${tag} Not in the zip`);
  for (const name of ['Sonos: Amp', 'Luma 510 camera', 'Araknis Switch']) await expect(stillMissing).not.toContainText(`${tag} ${name}`);
  // The PDF that matched nothing is added as a new manual through the page's normal upload.
  await page.getByTestId('button-restore-add-unmatched').click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('button', { name: 'Edit manuals' })).toBeVisible();
  await expect(page.getByTestId('list-manuals')).toContainText(`${tag} Unknown remote`);

  // The rows now open their own PDFs.
  for (const [key, label] of [['amp', 'amp'], ['cam', 'cam'], ['sw', 'switch']] as const) {
    const card = page.getByTestId(`card-manual-${ids[key]}`);
    await expect(card).toHaveAttribute('data-file-status', 'stored');
    const href = await page.getByTestId(`text-manual-name-${ids[key]}`).getAttribute('href');
    expect(href).toBe(`/api/projects/_root/os-manuals/manuals/${files[key]}`);
    const res = await page.request.get(href!);
    expect(res.status()).toBe(200);
    expect(res.headers()['content-type']).toContain('application/pdf');
    expect((await res.body()).toString()).toContain(`% ${label}\n`);
  }
  await expect(page.getByTestId(`card-manual-${stored.id}`)).toHaveAttribute('data-file-status', 'stored');

  await expect(page.getByTestId(`card-manual-${ids.gone}`)).toHaveAttribute('data-file-status', 'missing');

  // Running it again (resumable): nothing left to send, all four found.
  // (Another visit, as when someone comes back later; a reload also lets the dialog's closing transition finish.)
  await page.reload();
  await page.getByTestId('button-restore-manuals').click();
  await expect(page.getByTestId('dialog-restore-manuals')).toBeVisible();
  await page.getByTestId('input-restore-zip').setInputFiles({ name: 'Product_Manuals.zip', mimeType: 'application/zip', buffer: zip });
  await expect(page.getByTestId('text-restore-plan')).toHaveText('Nothing to restore from this zip.');
  // All five PDFs are now there: four that were before, and the one just added (found by its name).
  await expect(page.getByTestId('restore-plan')).toContainText('5 manuals already have their file');
  await expect(page.getByTestId('restore-plan')).toContainText('0 PDFs with no matching manual');
  expect(errors).toEqual([]);
});
