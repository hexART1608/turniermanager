// Sprachsynthese mit Supertonic 3 (Supertone, 31 Sprachen, hier Deutsch) im Hintergrund-Thread.
// Ablauf wie im offiziellen Web-Beispiel (github.com/supertone-inc/supertonic, MIT):
// Dauer schätzen → Text kodieren → Rauschen in mehreren Schritten zu Sprache formen → Vocoder.
import * as ort from 'onnxruntime-web';
import { spellNumbers } from './numbers';

type Req =
  | { id: number; type: 'init'; base: string; dir: string; styles: string[]; steps?: number }
  | { id: number; type: 'synth'; text: string; speaker?: number };

interface Cfg { ae: { sample_rate: number; base_chunk_size: number }; ttl: { chunk_compress_factor: number; latent_dim: number } }
interface StyleJson { style_ttl: { dims: number[]; data: unknown[] }; style_dp: { dims: number[]; data: unknown[] } }
interface Style { ttl: ort.Tensor; dp: ort.Tensor }

const SPEED = 1.05; // Voreinstellung von Supertone
const MAX_CHARS = 300; // längere Texte satzweise erzeugen
const GAP = 0.25; // Pause zwischen den Stücken (s)

let root = '';
let cfg: Cfg;
let indexer: number[];
let styleNames: string[] = [];
let steps = 8;
let dp: ort.InferenceSession, enc: ort.InferenceSession, vec: ort.InferenceSession, voc: ort.InferenceSession;
const styles = new Map<number, Style>();

const send = (msg: unknown, transfer: Transferable[] = []) => (self as unknown as { postMessage(m: unknown, t: Transferable[]): void }).postMessage(msg, transfer);
const json = async <T>(url: string) => await (await fetch(url)).json() as T;
async function session(name: string) {
  const buf = await (await fetch(`${root}onnx/${name}.onnx`)).arrayBuffer();
  return ort.InferenceSession.create(new Uint8Array(buf), { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
}

async function init(base: string, dir: string, names: string[], n?: number) {
  root = `${base}voices/${dir}`;
  ort.env.wasm.numThreads = 1; // keine Cross-Origin-Isolation nötig
  ort.env.wasm.wasmPaths = `${base}voices/ort/`;
  styleNames = names;
  if (n) steps = n;
  cfg = await json<Cfg>(`${root}onnx/tts.json`);
  indexer = await json<number[]>(`${root}onnx/unicode_indexer.json`);
  // nacheinander laden: weniger Speicher auf einmal
  dp = await session('duration_predictor');
  enc = await session('text_encoder');
  vec = await session('vector_estimator');
  voc = await session('vocoder');
}

async function style(i: number): Promise<Style> {
  const hit = styles.get(i);
  if (hit) return hit;
  const s = await json<StyleJson>(`${root}voice_styles/${styleNames[i] ?? styleNames[0]}.json`);
  const t = (x: StyleJson['style_ttl']) => new ort.Tensor('float32', Float32Array.from(x.data.flat(Infinity) as number[]), x.dims);
  const st = { ttl: t(s.style_ttl), dp: t(s.style_dp) };
  styles.set(i, st);
  return st;
}

/** Textaufbereitung wie im Beispiel, gekürzt auf das, was in Ansagen vorkommt */
function prepare(text: string): string {
  let t = spellNumbers(text).normalize('NFKD');
  for (const [k, v] of [['–', '-'], ['—', '-'], ['„', '"'], ['“', '"'], ['”', '"'], ['‘', "'"], ['’', "'"], ['…', '...']] as const) t = t.replaceAll(k, v);
  t = t.replace(/\s+/g, ' ').trim();
  if (!/[.!?;:,'")\]}]$/.test(t)) t += '.';
  return `<de>${t}</de>`;
}

/** an Satzgrenzen in Stücke bis MAX_CHARS teilen */
function chunks(text: string): string[] {
  const out: string[] = [];
  let cur = '';
  for (const s of text.split(/(?<=[.!?])\s+/)) {
    if (cur && cur.length + s.length + 1 > MAX_CHARS) { out.push(cur); cur = s; } else cur = cur ? `${cur} ${s}` : s;
  }
  if (cur) out.push(cur);
  return out;
}

function gauss(): number {
  const u1 = Math.max(1e-4, Math.random()), u2 = Math.random();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

async function infer(text: string, st: Style): Promise<Float32Array> {
  const p = prepare(text);
  const ids: bigint[] = [];
  for (let j = 0; j < p.length; j++) { const cp = p.codePointAt(j)!; ids.push(BigInt(cp < indexer.length ? indexer[cp]! : -1)); }
  const L = ids.length;
  const textIds = new ort.Tensor('int64', BigInt64Array.from(ids), [1, L]);
  const textMask = new ort.Tensor('float32', new Float32Array(L).fill(1), [1, 1, L]);

  const dur = ((await dp.run({ text_ids: textIds, style_dp: st.dp, text_mask: textMask })).duration!.data as Float32Array)[0]! / SPEED;
  const textEmb = (await enc.run({ text_ids: textIds, style_ttl: st.ttl, text_mask: textMask })).text_emb!;

  const sr = cfg.ae.sample_rate;
  const wavLen = Math.floor(dur * sr);
  const chunk = cfg.ae.base_chunk_size * cfg.ttl.chunk_compress_factor;
  const T = Math.max(1, Math.ceil(wavLen / chunk));
  const D = cfg.ttl.latent_dim * cfg.ttl.chunk_compress_factor;
  let xt = Float32Array.from({ length: D * T }, gauss);
  const latentMask = new ort.Tensor('float32', new Float32Array(T).fill(1), [1, 1, T]);
  const total = new ort.Tensor('float32', Float32Array.from([steps]), [1]);
  for (let s = 0; s < steps; s++) {
    const out = await vec.run({
      noisy_latent: new ort.Tensor('float32', xt, [1, D, T]),
      text_emb: textEmb, style_ttl: st.ttl, latent_mask: latentMask, text_mask: textMask,
      current_step: new ort.Tensor('float32', Float32Array.from([s]), [1]), total_step: total,
    });
    xt = new Float32Array(out.denoised_latent!.data as Float32Array);
  }
  const wav = (await voc.run({ latent: new ort.Tensor('float32', xt, [1, D, T]) })).wav_tts!.data as Float32Array;
  return wav.slice(0, Math.min(wav.length, wavLen));
}

async function synth(text: string, speaker = 0) {
  const st = await style(speaker);
  const parts: Float32Array[] = [];
  const gap = new Float32Array(Math.round(GAP * cfg.ae.sample_rate));
  for (const c of chunks(text.trim())) { if (parts.length) parts.push(gap); parts.push(await infer(c, st)); }
  const out = new Float32Array(parts.reduce((n, x) => n + x.length, 0));
  let o = 0;
  for (const x of parts) { out.set(x, o); o += x.length; }
  return { samples: out, rate: cfg.ae.sample_rate };
}

self.addEventListener('message', async (e: Event) => {
  const msg = (e as MessageEvent<Req>).data;
  try {
    if (msg.type === 'init') { await init(msg.base, msg.dir, msg.styles, msg.steps); send({ id: msg.id, ok: true }); return; }
    const r = await synth(msg.text, msg.speaker);
    send({ id: msg.id, ok: true, samples: r.samples, rate: r.rate }, [r.samples.buffer]);
  } catch (err) {
    send({ id: msg.id, ok: false, error: err instanceof Error ? err.message : String(err) });
  }
});
