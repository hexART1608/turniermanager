import { expect, test } from '@playwright/test';

test('Gleichstand: Stechen ansetzen, Sieger eintragen, Siegerehrung zeigt die Reihenfolge', async ({ page, context }, info) => {
  await page.goto('./');
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.getByPlaceholder('Name (Geübte) + Enter').fill('Marc, Alexandra von Hohenstein-Musterfrau, Jonas, Lea');
  await page.getByPlaceholder('Name (Geübte) + Enter').press('Enter');
  await page.getByPlaceholder('Name (Gäste) + Enter').fill('Ben, Clara, David, Emma');
  await page.getByPlaceholder('Name (Gäste) + Enter').press('Enter');
  await page.getByRole('button', { name: 'Turnier starten' }).click();
  await page.getByRole('button', { name: 'Los geht’s' }).click();

  // nächste Runde: alle Felder untereinander, kein Name abgeschnitten
  const rows = page.locator('.rows li');
  const [a, b] = [(await rows.nth(0).boundingBox())!, (await rows.nth(1).boundingBox())!];
  expect(b.x).toBe(a.x);
  expect(b.y).toBeGreaterThanOrEqual(a.y + a.height);
  expect(await page.locator('.rows .tm').evaluateAll(els => els.every(e => e.scrollWidth <= e.clientWidth))).toBe(true);
  await page.screenshot({ path: info.outputPath('rows.png') });

  await page.getByRole('button', { name: 'Runde 1 starten' }).click();
  await page.getByRole('button', { name: /^Sieg für/ }).first().click();
  await page.getByRole('button', { name: 'Turnier beenden' }).click();
  await page.getByRole('button', { name: 'Zur Siegerehrung' }).click();

  await expect(page.getByRole('heading', { name: 'Entscheidungsspiele' })).toBeVisible();
  await page.getByRole('button', { name: 'Stechen', exact: true }).click();
  const beamer = await context.newPage();
  await beamer.setViewportSize({ width: 1920, height: 1080 });
  await beamer.goto('./#/beamer');
  await expect(beamer.getByText('Entscheidungsspiele')).toBeVisible();

  await page.getByRole('button', { name: 'als Doppel' }).click();
  await expect(page.locator('li select')).toHaveCount(4);
  await page.screenshot({ path: info.outputPath('stechen.png') });
  await page.getByRole('button', { name: 'als Einzel' }).click();
  const winner = await page.locator('li select').nth(1).evaluate((e: HTMLSelectElement) => e.selectedOptions[0]!.text);
  await page.getByRole('button', { name: `Sieg für ${winner}` }).click();
  await beamer.screenshot({ path: info.outputPath('beamer.png') });
  await expect(page.getByText(/die Plätze 1–3 sind klar/)).toBeVisible();
  await page.reload(); // Stand übersteht das Neuladen
  await page.getByRole('button', { name: 'Zur Siegerehrung' }).click();
  await expect(page.locator('.podium .place-1 .nm')).toHaveText([winner]);
  await expect(beamer.locator('.podium .place-1 .nm')).toHaveText([winner]);
});

test('Endsignal kann mehr als 10 Sekunden vor Ablauf beginnen', async ({ page }) => {
  await page.goto('./');
  await page.getByRole('button', { name: 'Weitere Aktionen' }).click();
  await page.getByRole('menuitem', { name: /Töne/ }).click();
  const input = page.getByLabel(/Sekunden vor Ablauf abspielen/);
  await input.fill('14');
  await input.blur();
  await page.reload();
  await page.getByRole('button', { name: 'Weitere Aktionen' }).click();
  await page.getByRole('menuitem', { name: /Töne/ }).click();
  await expect(page.getByLabel(/Sekunden vor Ablauf abspielen/)).toHaveValue('14');
});
