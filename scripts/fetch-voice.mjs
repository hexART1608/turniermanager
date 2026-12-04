// Sprachpakete für die Sprachansage bereitstellen: npm run voice:fetch
// Legt public/voices/ an (nicht im Git):
// - Piper (ca. 106 MB): Engine (WebAssembly), ONNX-Laufzeit und die Stimme „Thorsten“ mit
//   Stimmungen (de_DE-thorsten_emotional-medium, Datensatz CC0: normal, amüsiert, wütend,
//   angewidert, betrunken, müde, überrascht, flüsternd)
// - Supertonic 3 (ca. 400 MB) in voices/supertonic/: ONNX-Modelle und zehn Sprecher
//   (Supertone, Modell OpenRAIL-M, Beispielcode MIT). Überspringen mit: npm run voice:fetch -- --ohne-supertonic
// Die App lädt die Dateien erst, wenn jemand in den Einstellungen „Sprachpaket laden“ wählt.
import { createHash } from 'node:crypto';
import { copyFileSync, createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'public', 'voices');
const VOICE = 'de_DE-thorsten_emotional-medium';
const HF = 'https://huggingface.co/diffusionstudio/piper-voices/resolve/main/de/de_DE/thorsten_emotional/medium';
mkdirSync(join(out, 'ort'), { recursive: true });
// andere (frühere) Stimmen entfernen, damit sie nicht mit veröffentlicht werden
for (const f of readdirSync(out)) if (/\.onnx(\.json)?$/.test(f) && !f.startsWith(`${VOICE}.`)) rmSync(join(out, f));

/** lädt eine Datei, falls sie noch fehlt; erst unter anderem Namen, damit ein Abbruch nicht als fertig gilt */
async function download(url, target) {
  if (existsSync(target)) return;
  console.log(`Lade ${url.split('/').slice(-2).join('/')} …`);
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`${url}: HTTP ${res.status}`);
  mkdirSync(dirname(target), { recursive: true });
  await pipeline(Readable.fromWeb(res.body), createWriteStream(`${target}.part`));
  renameSync(`${target}.part`, target);
}

const sha = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const files = [];
const add = name => files.push({ name, size: statSync(join(out, name)).size, sha256: sha(join(out, name)) });

// ONNX-Laufzeit (ohne Threads, braucht keine Cross-Origin-Isolation)
copyFileSync(join(root, 'node_modules/onnxruntime-web/dist/ort-wasm-simd.wasm'), join(out, 'ort/ort-wasm-simd.wasm'));
add('ort/ort-wasm-simd.wasm');

// Phonemizer (espeak-ng als WebAssembly); die JS-Datei wird zum ES-Modul gemacht
const piper = join(root, 'node_modules/@diffusionstudio/piper-wasm/build');
copyFileSync(join(piper, 'piper_phonemize.wasm'), join(out, 'piper_phonemize.wasm'));
copyFileSync(join(piper, 'piper_phonemize.data'), join(out, 'piper_phonemize.data'));
writeFileSync(join(out, 'piper_phonemize.js'), readFileSync(join(piper, 'piper_phonemize.js'), 'utf8') + '\nexport default createPiperPhonemize;\n');
for (const f of ['piper_phonemize.wasm', 'piper_phonemize.data', 'piper_phonemize.js']) add(f);

// Stimme
for (const f of [`${VOICE}.onnx.json`, `${VOICE}.onnx`]) {
  await download(`${HF}/${f}`, join(out, f));
  add(f);
}

// Stimmungen in der Reihenfolge ihrer Sprecher-Nummer
const cfg = JSON.parse(readFileSync(join(out, `${VOICE}.onnx.json`), 'utf8'));
const speakers = Object.entries(cfg.speaker_id_map ?? {}).sort((a, b) => a[1] - b[1]).map(([name]) => name);

writeFileSync(join(out, 'manifest.json'), JSON.stringify({
  voice: VOICE,
  name: 'Thorsten',
  license: 'Stimme: Thorsten-Voice-Datensatz (CC0); Engine: Piper/espeak-ng (MIT/GPL-3.0, WebAssembly)',
  speakers,
  files,
  total: files.reduce((n, f) => n + f.size, 0),
}, null, 2));
console.log(`Piper fertig: ${files.length} Dateien, ${(files.reduce((n, f) => n + f.size, 0) / 1e6).toFixed(0)} MB in public/voices/`);

// ---------- Supertonic 3 ----------
// feste Version, damit sich das Paket nicht unbemerkt ändert
const ST_REV = '3cadd1ee6394adea1bd021217a0e650ede09a323';
const ST = `https://huggingface.co/Supertone/supertonic-3/resolve/${ST_REV}`;
const ST_SPEAKERS = ['M1', 'M2', 'M3', 'M4', 'M5', 'F1', 'F2', 'F3', 'F4', 'F5'];
const stDir = join(out, 'supertonic');
if (process.argv.includes('--ohne-supertonic')) {
  rmSync(stDir, { recursive: true, force: true });
  console.log('Supertonic übersprungen.');
} else {
  const stFiles = [{ name: 'ort/ort-wasm-simd.wasm', size: statSync(join(out, 'ort/ort-wasm-simd.wasm')).size }];
  for (const f of [
    'onnx/tts.json', 'onnx/unicode_indexer.json', 'onnx/duration_predictor.onnx', 'onnx/text_encoder.onnx',
    'onnx/vector_estimator.onnx', 'onnx/vocoder.onnx', ...ST_SPEAKERS.map(s => `voice_styles/${s}.json`),
  ]) {
    await download(`${ST}/${f}`, join(stDir, f));
    stFiles.push({ name: `supertonic/${f}`, size: statSync(join(stDir, f)).size });
  }
  writeFileSync(join(stDir, 'manifest.json'), JSON.stringify({
    voice: `supertonic-3@${ST_REV.slice(0, 8)}`,
    name: 'Supertonic 3',
    license: 'Modell: Supertonic 3 von Supertone (OpenRAIL-M); Beispielcode MIT; ONNX Runtime (MIT)',
    speakers: ST_SPEAKERS,
    files: stFiles,
    total: stFiles.reduce((n, f) => n + f.size, 0),
  }, null, 2));
  console.log(`Supertonic fertig: ${stFiles.length} Dateien, ${(stFiles.reduce((n, f) => n + f.size, 0) / 1e6).toFixed(0)} MB in public/voices/supertonic/`);
}
