import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

function wav(seconds: number, freq: number): Buffer {
  const rate = 8000, n = Math.round(rate * seconds);
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVE', 8);
  b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin((2 * Math.PI * freq * i) / rate) * 8000), 44 + i * 2);
  return b;
}

/** Lädt die Datei wie ein Nutzer über das Menü und öffnet sie ohne Netz als file:// */
async function openFile(page: Page, info: TestInfo) {
  await page.goto('./');
  await page.getByRole('button', { name: 'Weitere Aktionen' }).click();
  const download = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: 'Offline-Datei laden' }).click();
  const file = info.outputPath('Turnier Halle', 'turniermanager-offline.html');
  await (await download).saveAs(file);
  await page.context().setOffline(true);

  const problems: string[] = [];
  page.context().on('request', r => { if (!/^(file|data|blob):/.test(r.url())) problems.push(`Netzzugriff: ${r.url()}`); });
  page.context().on('console', m => { if (m.type() === 'error') problems.push(m.text()); });
  page.context().on('weberror', e => problems.push(e.error().message));
  await page.goto(pathToFileURL(file).href);
  return problems;
}

test('Offline-Datei: Turnier mit Beamer, Neuladen und Export', async ({ page }, info) => {
  const problems = await openFile(page, info);
  await expect(page.locator('.ver')).toContainText('Offline-Datei');
  expect(await page.evaluate(async () => (await Promise.all(['700 20px "Barlow Condensed"', '400 16px "Inter Variable"'].map(f => document.fonts.load(f)))).every(f => f.length > 0))).toBe(true);
  await page.getByRole('button', { name: 'Infos zur Offline-Nutzung' }).click();
  await expect(page.getByText('Alles steckt in dieser einen Datei')).toBeVisible();
  await page.keyboard.press('Escape');

  await page.getByPlaceholder('Name (Geübte) + Enter').fill('Marc, Anne, Jonas, Lea');
  await page.getByPlaceholder('Name (Geübte) + Enter').press('Enter');
  await page.getByPlaceholder('Name (Gäste) + Enter').fill('Ben, Clara, David, Emma');
  await page.getByPlaceholder('Name (Gäste) + Enter').press('Enter');
  await page.getByRole('button', { name: 'Turnier starten' }).click();
  await page.getByRole('button', { name: 'Los geht’s' }).click();

  const popup = page.waitForEvent('popup');
  await page.getByRole('button', { name: 'Beamer', exact: true }).click();
  const beamer = await popup;
  await expect(beamer.locator('.bhead')).toBeVisible();
  await page.getByRole('button', { name: 'Runde 1 starten' }).click();
  await expect(beamer.getByText(/Runde 1/).first()).toBeVisible();
  await page.keyboard.press('Space');
  await page.getByRole('button', { name: /^Sieg für/ }).first().click();
  await page.screenshot({ path: info.outputPath('offline.png') });
  await beamer.screenshot({ path: info.outputPath('beamer.png') });

  await page.reload();
  await expect(page.getByRole('button', { name: 'Turnier beenden' })).toBeVisible();
  await page.getByRole('button', { name: 'Weitere Aktionen' }).click();
  await expect(page.getByRole('menuitem', { name: 'Offline-Datei laden' })).toHaveCount(0);
  const exported = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: 'Turnier exportieren' }).click();
  expect((await exported).suggestedFilename()).toMatch(/\.json$/);

  await page.getByRole('button', { name: 'Turnier beenden' }).click();
  await page.getByRole('button', { name: 'Zur Siegerehrung' }).click();
  await expect(page.getByRole('heading', { name: 'Entscheidungsspiele' })).toBeVisible();
  await expect(beamer.getByText('Entscheidungsspiele')).toBeVisible();
  expect(problems).toEqual([]);
});

test('Offline-Datei: eigener Ton und Musik bleiben gespeichert, ohne Sprachansage und Spotify', async ({ page }, info) => {
  const problems = await openFile(page, info);
  const tone = info.outputPath('gong.wav'), song = info.outputPath('01_Alpha.wav');
  writeFileSync(tone, wav(1, 500));
  writeFileSync(song, wav(30, 300));

  await page.getByRole('button', { name: 'Weitere Aktionen' }).click();
  await page.getByRole('menuitem', { name: /Töne/ }).click();
  await expect(page.getByText('Sprachansage')).toHaveCount(0);
  await page.locator('input[type=file][accept="audio/*"]').first().setInputFiles(tone);
  await expect(page.locator('.fname')).toHaveText('gong.wav');
  await page.getByRole('button', { name: 'Testen' }).first().click();
  await page.getByRole('button', { name: 'Fertig' }).click();

  const panel = page.getByRole('region', { name: 'Musik' });
  await page.getByRole('button', { name: 'Musik', exact: true }).click();
  await expect(panel.getByText('Spotify')).toHaveCount(0);
  const chooser = page.waitForEvent('filechooser');
  await panel.getByRole('button', { name: /Titel hinzufügen/ }).click();
  await (await chooser).setFiles([song]);
  await expect(panel.locator('.list li')).toHaveCount(1);
  // echte Ordnerauswahl gibt es auch bei file:// (den Systemdialog selbst kann der Test nicht bedienen)
  expect(await page.evaluate(() => isSecureContext && 'showDirectoryPicker' in window)).toBe(true);

  await page.reload();
  await page.getByRole('button', { name: 'Musik', exact: true }).click();
  await panel.getByRole('button', { name: 'Abspielen' }).click();
  await expect(panel.locator('.title')).toHaveText('01 Alpha');
  await expect(page.locator('.music-btn .eq')).toBeVisible();
  await page.getByRole('button', { name: 'Weitere Aktionen' }).click();
  await page.getByRole('menuitem', { name: /Töne/ }).click();
  await expect(page.locator('.fname')).toHaveText('gong.wav');
  expect(problems).toEqual([]);
});
