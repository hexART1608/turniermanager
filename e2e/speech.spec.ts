// Sprachansage mit dem Sprachpaket: Laden, Offline-Betrieb, Stimmungen/Effekte/Stile, Ansage. Braucht public/voices (npm run voice:fetch).
import { expect, test } from '@playwright/test';
import { existsSync } from 'node:fs';

test.skip(!existsSync('public/voices/manifest.json'), 'Sprachpaket fehlt (npm run voice:fetch)');
test.setTimeout(300_000);

test('Sprachpaket laden, offline ansagen, Runde ansagen', async ({ page, context }) => {
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto('./');
  await page.evaluate(() => { localStorage.clear(); });
  await page.reload();
  const g = page.getByPlaceholder('Name (Geübte) + Enter');
  await g.fill('Marc, Anne, Jonas, Lea'); await g.press('Enter');
  const h = page.getByPlaceholder('Name (Gäste) + Enter');
  await h.fill('Ben, Clara, David, Emma'); await h.press('Enter');
  await page.getByRole('button', { name: 'Turnier starten' }).click();
  await page.getByRole('button', { name: 'Los geht’s' }).click();

  await page.getByRole('button', { name: 'Weitere Aktionen' }).click();
  await page.getByRole('menuitem', { name: /Töne/ }).click();
  const dlg = page.getByRole('dialog', { name: 'Töne & Signale' });
  const box = dlg.getByLabel('Sprachansage');
  await expect(box.getByRole('button', { name: 'Sprachpaket laden' })).toBeVisible();
  await box.getByRole('button', { name: 'Sprachpaket laden' }).click();
  await expect(box.getByText('Bereit: Thorsten')).toBeVisible({ timeout: 120_000 });

  // nach dem Neuladen und ohne Netz: das Paket kommt aus dem Browser-Speicher
  await dlg.getByRole('button', { name: 'Fertig' }).click();
  await page.reload();
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null, null, { timeout: 20_000 }).catch(() => undefined);
  await context.setOffline(true);
  await page.getByRole('button', { name: 'Weitere Aktionen' }).click();
  await page.getByRole('menuitem', { name: /Töne/ }).click();
  await expect(box.getByText('Bereit: Thorsten')).toBeVisible();
  await box.getByRole('button', { name: 'Testen' }).click();
  await expect(box.getByText('spricht …')).toBeVisible({ timeout: 90_000 });
  await expect(box.getByText('Bereit: Thorsten')).toBeVisible({ timeout: 60_000 });
  await expect(box.getByRole('alert')).toHaveCount(0);

  // Stimmung, Effekt und Stil: jede Kombination spricht ohne Fehler (auch offline)
  await expect(box.getByLabel('Stimmung').locator('option')).toHaveCount(9);
  for (const [mood, effect, style] of [['Betrunken', 'Stadion-Halle', 'Boxkampf'], ['Flüsternd', 'Funkgerät', 'Flughafen'], ['Zufall', 'Roboter', 'Bahnhof'], ['Wütend', 'Zufall', 'Zufall']]) {
    await box.getByLabel('Stimmung').selectOption({ label: mood! });
    await box.getByLabel('Effekt').selectOption({ label: effect! });
    await box.getByLabel('Ansage-Stil').selectOption({ label: style! });
    await box.getByRole('button', { name: 'Testen' }).click();
    await expect(box.getByText('spricht …')).toBeVisible({ timeout: 90_000 });
    await expect(box.getByText('Bereit: Thorsten')).toBeVisible({ timeout: 60_000 });
    await expect(box.getByRole('alert')).toHaveCount(0);
  }
  expect(errors).toEqual([]);
  // die Auswahl bleibt gespeichert
  const prefs = await page.evaluate(() => JSON.parse(localStorage.getItem('turniermanager.v1.speech') ?? '{}'));
  expect(prefs).toMatchObject({ mood: 'angry', effect: 'zufall', style: 'zufall' });

  // Ansage einschalten: beim Rundenstart gibt es den Knopf „nochmal ansagen“
  await box.getByLabel('Runden ansagen').check();
  await dlg.getByRole('button', { name: 'Fertig' }).click();
  await page.getByRole('button', { name: /Runde 1 starten/ }).click();
  await expect(page.getByRole('button', { name: 'Ansage wiederholen' })).toBeVisible();
  await context.setOffline(false);

  // Entfernen
  await page.getByRole('button', { name: 'Weitere Aktionen' }).click();
  await page.getByRole('menuitem', { name: /Töne/ }).click();
  await box.getByRole('button', { name: 'Entfernen' }).click();
  await expect(box.getByRole('button', { name: 'Sprachpaket laden' })).toBeVisible();
});

test('ältere Stimme im Browser: neue Stimme mit Stimmungen nachladen', async ({ page }) => {
  await page.goto('./');
  await page.evaluate(() => localStorage.clear());
  // so sah ein früher geladenes Paket aus: andere Stimme, keine Stimmungen
  await page.evaluate(async () => {
    await caches.delete('voice-pack-v1');
    const c = await caches.open('voice-pack-v1');
    const url = new URL('voices/', new URL('./', location.href)).href;
    await c.put(url + 'de_DE-thorsten-medium.onnx', new Response('alt'));
    await c.put(url + 'manifest.json', new Response(JSON.stringify({
      voice: 'de_DE-thorsten-medium', name: 'Thorsten', license: '', total: 3,
      files: [{ name: 'de_DE-thorsten-medium.onnx', size: 3 }],
    })));
  });
  await page.reload();
  await page.getByRole('button', { name: 'Weitere Aktionen' }).click();
  await page.getByRole('menuitem', { name: /Töne/ }).click();
  const box = page.getByRole('dialog', { name: 'Töne & Signale' }).getByLabel('Sprachansage');
  await expect(box.getByText('Bereit: Thorsten')).toBeVisible();
  await expect(box.getByLabel('Stimmung')).toHaveCount(0);
  await box.getByRole('button', { name: 'Neue Stimme laden' }).click();
  await expect(box.getByLabel('Stimmung')).toBeVisible({ timeout: 120_000 });
  await expect(box.getByRole('button', { name: 'Neue Stimme laden' })).toHaveCount(0);
  // die alte Stimme ist aus dem Speicher verschwunden
  const keys = await page.evaluate(async () => (await (await caches.open('voice-pack-v1')).keys()).map(r => r.url.split('/').pop()));
  expect(keys).not.toContain('de_DE-thorsten-medium.onnx');
  expect(keys).toContain('de_DE-thorsten_emotional-medium.onnx');
  await box.getByRole('button', { name: 'Entfernen' }).click();
});
