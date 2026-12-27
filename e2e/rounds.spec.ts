import { expect, test } from '@playwright/test';

test('Rundenzahl: automatisch, feste Zahl und endlos, auch während des Turniers', async ({ page, context }, info) => {
  await page.goto('./');
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.getByPlaceholder('Name (Geübte) + Enter').fill('Marc, Anne, Jonas, Lea');
  await page.getByPlaceholder('Name (Geübte) + Enter').press('Enter');
  await page.getByPlaceholder('Name (Gäste) + Enter').fill('Ben, Clara, David, Emma');
  await page.getByPlaceholder('Name (Gäste) + Enter').press('Enter');

  const mode = page.getByLabel('Art der Rundenzahl');
  const stepper = page.getByRole('group', { name: 'Runden' });
  await expect(mode).toHaveValue('auto');
  await expect(page.getByLabel('Runden', { exact: true })).toHaveText('4');

  // feste Zahl startet beim automatischen Wert
  await mode.selectOption('fixed');
  await expect(stepper.locator('output')).toHaveText('4');
  await stepper.getByRole('button', { name: 'Runden erhöhen' }).click();
  await expect(stepper.locator('output')).toHaveText('5');
  await page.screenshot({ path: info.outputPath('setup.png') });

  await page.getByRole('button', { name: 'Turnier starten' }).click();
  await page.getByRole('button', { name: 'Los geht’s' }).click();
  const planLength = () => page.evaluate(() => {
    const t = Object.values(localStorage).map(v => { try { return JSON.parse(v); } catch { return null; } }).find(v => v?.version === 1 && v.rounds);
    return t.rounds.length + (t.draft ? 1 : 0) + t.plan.length;
  });
  expect(await planLength()).toBe(5);

  await page.getByRole('button', { name: 'Runde 1 starten' }).click();
  await expect(page.getByText('Runde 1 ist auf den Feldern.')).toBeVisible();
  await mode.selectOption('endless');
  await page.screenshot({ path: info.outputPath('running.png') });
  const beamer = await context.newPage();
  await beamer.goto('./#/beamer');
  await expect(beamer.getByText('/ ∞')).toBeVisible();
  await beamer.close();

  // endlos: auch nach dem ersten Durchgang (4 Runden) geht es weiter
  for (let no = 2; no <= 7; no++) {
    await page.getByRole('button', { name: `Runde ${no} starten` }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Starten' }).click();
    await expect(page.getByRole('heading', { name: `Runde ${no}`, exact: true })).toBeVisible();
  }
  await expect(page.getByRole('button', { name: 'Runde 8 starten' })).toBeEnabled();
});
