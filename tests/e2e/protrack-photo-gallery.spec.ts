import { expect, test } from '@playwright/test';
import { login } from './login';

test('a package photo opens across the whole thumbnail and requires confirmation before unlinking', async ({ page, isMobile }) => {
  await login(page, 'tech@e2e.test');
  const first = '/objects/uploads/box-one';
  const second = '/objects/uploads/box-two';
  const pkg = {
    id: 'gallery', name: 'Ceiling speaker', trackingNumber: '55551000345', carrier: 'ups', status: 'in_transit',
    photos: [first, second, first], labels: [], isArchived: false,
  };
  const removals: unknown[] = [];
  // No package records are created. Every Package Track request, including DELETE, stays in this fixture.
  await page.route('**/api/protrack/**', route => {
    const request = route.request();
    const path = new URL(request.url()).pathname.slice('/api/protrack'.length);
    if (path === '/packages/gallery/photos' && request.method() === 'DELETE') {
      const payload = request.postDataJSON();
      removals.push(payload);
      pkg.photos = pkg.photos.filter(url => url !== payload.photoUrl);
      return route.fulfill({ json: pkg });
    }
    if (path === first || path === second) {
      return route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="tan"/></svg>' });
    }
    if (path === '/auth/user') return route.fulfill({ json: { id: 'tech', role: 'technician', name: 'Tech' } });
    if (path === '/packages/active' || path === '/packages') return route.fulfill({ json: [pkg] });
    if (path === '/packages/gallery') return route.fulfill({ json: pkg });
    if (path === '/packages/returns') return route.fulfill({ json: { packages: [], canEdit: true } });
    if (path === '/packages/counts') return route.fulfill({ json: { deployed: 1, processed: 0, canceled: 0 } });
    return route.fulfill({ json: [] });
  });
  await page.evaluate(() => localStorage.setItem('protrack-view-choice', 'grid'));
  await page.goto('/protrack');
  const cameraName = 'Take a photo for Ceiling speaker';
  const galleryName = 'Choose a photo for Ceiling speaker';
  const camera = page.getByTestId('button-camera-capture-gallery');
  if (isMobile) await expect(camera).toHaveAccessibleName(cameraName);
  else await expect(camera).toHaveCount(0);
  await expect(page.getByTestId('button-gallery-upload-gallery')).toHaveAccessibleName(galleryName);
  if (!isMobile) await expect(page.getByTestId('button-delete-package-gallery')).toHaveAccessibleName('Package actions for Ceiling speaker');
  // Cancel both pickers without attaching anything. Neither action should open the package behind it.
  for (const source of isMobile ? ['camera', 'gallery'] : ['gallery']) {
    if (source === 'gallery') {
      await page.getByTestId('button-gallery-upload-gallery').click();
      const dialog = page.getByRole('dialog', { name: 'Add photo' });
      const choices = dialog.locator('[data-testid^="button-choose-"]');
      await expect(choices).toHaveCount(2);
      const bounds = await choices.evaluateAll(buttons => buttons.map(button => {
        const panel = button.closest('[role="dialog"]')!.getBoundingClientRect();
        const box = button.getBoundingClientRect();
        return {
          offset: (box.left + box.right - panel.left - panel.right) / 2,
          centered: getComputedStyle(button).justifyContent === 'center',
          width: box.width, height: box.height,
          overflow: button.scrollWidth - button.clientWidth,
        };
      }));
      for (const box of bounds) {
        expect(Math.abs(box.offset)).toBeLessThanOrEqual(1);
        expect(box.centered).toBe(true);
        expect(box.width).toBeCloseTo(bounds[0].width, 0);
        expect(box.height).toBeCloseTo(bounds[0].height, 0);
        expect(box.overflow).toBeLessThanOrEqual(1);
      }
    }
    const [picker] = await Promise.all([
      page.waitForEvent('filechooser'),
      page.getByTestId(source === 'camera' ? 'button-camera-capture-gallery' : 'button-choose-camera-roll').click(),
    ]);
    expect(await picker.element().getAttribute('capture')).toBe(source === 'camera' ? 'environment' : null);
    await picker.setFiles([]);
    await expect(page.getByTestId('text-detail-name')).toHaveCount(0);
  }
  await page.getByTestId('text-package-name-gallery').click();
  if (isMobile) await expect(page.getByTestId('button-camera-capture')).toHaveAccessibleName(cameraName);
  else await expect(page.locator('input[capture]')).toHaveCount(0);
  await expect(page.getByTestId('button-gallery-upload')).toHaveAccessibleName(galleryName);
  await expect(page.getByTestId('detail-footer').getByTestId(isMobile ? 'button-detail-delete' : 'button-desktop-delete'))
    .toHaveAccessibleName('Package actions for Ceiling speaker');
  const thumb = page.getByRole('button', { name: 'View package photo 1 of 3' });
  await expect(thumb).toHaveCSS('width', '64px');
  await expect(thumb).toHaveCSS('height', '64px');
  // The old delete button occupied this spot even at opacity zero on touch screens.
  const corner = { position: { x: 58, y: 6 } };
  if (isMobile) await thumb.tap(corner);
  else await thumb.click(corner);
  const preview = page.getByRole('dialog', { name: /Package photo/ });
  await expect(preview).toHaveAccessibleName('Package photo 1 of 3');
  const remove = preview.getByRole('button', { name: 'Remove photo' });
  await remove.click();
  const alert = page.getByRole('alertdialog');
  const cancel = alert.getByRole('button', { name: 'Cancel' });
  await expect(cancel).toBeFocused();
  await cancel.click();
  await expect(remove).toBeFocused();
  // Escape immediately after reopening must dismiss only the confirmation.
  await remove.click();
  await page.keyboard.press('Escape');
  await expect(alert).toHaveCount(0);
  await expect(remove).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(thumb).toBeFocused();
  expect(removals).toEqual([]);

  const next = page.getByRole('button', { name: 'View package photo 2 of 3' });
  await next.focus();
  await page.keyboard.press('Enter');
  await remove.click();
  await alert.getByRole('button', { name: 'Remove photo' }).click();
  await expect(preview).toHaveCount(0);
  await expect(page.getByRole('button', { name: /View package photo .* of 2/ })).toHaveCount(2);
  expect(removals).toEqual([{ photoUrl: second }]);
});
