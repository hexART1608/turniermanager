// Töne für den Timer. Eingebaute Signale werden mit Web Audio erzeugt (keine Dateien nötig),
// eigene Dateien liegen in IndexedDB (localStorage wäre für Audio zu klein – das war in der
// alten App die Ursache für „Speichern fehlgeschlagen“).
// Alle Töne werden auf der AudioContext-Uhr vorausgeplant: Die läuft auch weiter, wenn das
// Fenster im Hintergrund liegt und der Browser setTimeout drosselt.

import type { Jingle } from '../engine/announce';
import { idbDelete, idbGet, idbPut } from './idb';
import { type EffectId, effectDuration, noiseBuffer, playWithEffect } from './voice/effects';

export type SoundKind = 'start' | 'half' | 'end';
export type SoundSource = 'builtin' | 'custom' | 'off';

export const SOUND_LABELS: Record<SoundKind, string> = {
  start: 'Spielbeginn',
  half: 'Halbzeit',
  end: 'Spielende',
};

let ctx: AudioContext | null = null;
let master: GainNode | null = null;

/** Muss aus einem Klick heraus aufgerufen werden (Autoplay-Regeln der Browser). */
export function audio(): AudioContext {
  if (!ctx) {
    ctx = new AudioContext();
    master = ctx.createGain();
    master.connect(ctx.destination);
  }
  if (ctx.state === 'suspended') void ctx.resume();
  return ctx;
}

export function setVolume(v: number) {
  audio();
  master!.gain.value = Math.max(0, Math.min(1, v));
}

/** duration: wie lange der Ton klingt (s) – danach darf die Musik wieder lauter werden */
export interface Scheduled { stop(): void; duration: number }

/**
 * Spielt fertig erzeugte Sprache über denselben Lautstärkeregler wie die Signaltöne ab,
 * auf Wunsch mit Klangeffekt und erst ab `delay` Sekunden.
 */
export function playBuffer(buffer: AudioBuffer, gain = 1, effect: EffectId = 'none', delay = 0): Scheduled {
  const c = audio();
  const src = c.createBufferSource();
  src.buffer = buffer;
  // Verstärkung plus Begrenzer, damit lautere Einstellungen nicht übersteuern
  const g = c.createGain();
  g.gain.value = gain;
  const limiter = c.createDynamicsCompressor();
  limiter.threshold.value = -4;
  limiter.knee.value = 3;
  limiter.ratio.value = 20;
  limiter.attack.value = 0.003;
  limiter.release.value = 0.15;
  g.connect(limiter).connect(master!);
  const stop = playWithEffect(c, src, g, effect, c.currentTime + delay);
  return { duration: delay + effectDuration(buffer.duration, effect), stop };
}

// ---------- Jingles vor und nach der Ansage ----------

const JINGLE_DURATION: Record<Jingle, number> = { gong: 1.9, bahnhof: 2.0, fanfare: 1.7, jubel: 3.2 };

function bell(at: number, freq: number, dur: number, peak: number, voices: Voice[]) {
  // Glocke: Grundton plus unharmonische Obertöne, die schneller verklingen
  tone(at, freq, dur, 'sine', peak, voices);
  tone(at, freq * 2.76, dur * 0.5, 'sine', peak * 0.3, voices);
  tone(at, freq * 5.4, dur * 0.25, 'sine', peak * 0.12, voices);
}

function crowd(at: number, dur: number, stops: (() => void)[]) {
  const c = audio();
  for (const [freq, peak, delay] of [[900, 0.5, 0], [2400, 0.25, 0.1]] as const) {
    const src = c.createBufferSource();
    src.buffer = noiseBuffer(c, dur);
    const bp = c.createBiquadFilter();
    bp.type = 'bandpass'; bp.frequency.value = freq; bp.Q.value = 0.6;
    const g = c.createGain();
    const t0 = at + delay;
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(peak, t0 + 0.45);
    g.gain.setValueAtTime(peak, t0 + dur * 0.45);
    g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
    // Schwanken wie bei vielen Stimmen: Verstärkung 1 ± 0,3, nach der Hüllkurve
    const wobble = c.createGain();
    const lfo = c.createOscillator();
    const lfoGain = c.createGain();
    lfo.frequency.value = 3.3 + delay * 10;
    lfoGain.gain.value = 0.3;
    lfo.connect(lfoGain).connect(wobble.gain);
    src.connect(bp).connect(g).connect(wobble).connect(master!);
    src.start(t0); lfo.start(t0);
    src.stop(at + dur); lfo.stop(at + dur);
    stops.push(() => { try { src.stop(); lfo.stop(); } catch { /* schon beendet */ } });
  }
}

/** Gong, Bahnhofs-Dreiklang, Fanfare oder Jubel bei `delay` Sekunden ab jetzt */
export function jingle(kind: Jingle, delay = 0): Scheduled {
  const c = audio();
  const at = c.currentTime + delay;
  const v: Voice[] = [];
  const stops: (() => void)[] = [];
  if (kind === 'gong') {
    // „Ding-Dong“
    bell(at, 659, 1.2, 0.35, v);
    bell(at + 0.55, 523, 1.35, 0.35, v);
  } else if (kind === 'bahnhof') {
    bell(at, 784, 0.8, 0.3, v);
    bell(at + 0.45, 659, 0.8, 0.3, v);
    bell(at + 0.9, 523, 1.1, 0.3, v);
  } else if (kind === 'fanfare') {
    // Ta-ta-ta-taaa
    for (const [t, f, d] of [[0, 523, 0.16], [0.18, 523, 0.16], [0.36, 523, 0.16], [0.54, 659, 0.3], [0.86, 784, 0.8]] as const) {
      tone(at + t, f, d, 'sawtooth', 0.12, v);
      tone(at + t, f * 2, d, 'triangle', 0.08, v);
    }
  } else {
    crowd(at, JINGLE_DURATION.jubel, stops);
    // ein paar Pfiffe aus der Menge
    tone(at + 0.5, 1700, 0.35, 'sine', 0.06, v, 2600);
    tone(at + 1.2, 1500, 0.4, 'sine', 0.05, v, 2400);
  }
  return {
    duration: delay + JINGLE_DURATION[kind],
    stop: () => { v.forEach(({ osc }) => { try { osc.stop(); } catch { /* schon beendet */ } }); stops.forEach(s => s()); },
  };
}

export const jingleDuration = (kind: Jingle) => JINGLE_DURATION[kind];

/** Darf die Audio-Uhr laufen? (Vor dem ersten Klick nach dem Laden nicht.) */
export function audioRunning(): boolean {
  return ctx?.state === 'running';
}

const BUILTIN_DURATION: Record<SoundKind, number> = { start: 1.1, half: 1.25, end: 2.85 };

type Voice = { osc: OscillatorNode; gain: GainNode };

function tone(at: number, freq: number, dur: number, type: OscillatorType, peak: number, voices: Voice[], glideTo?: number) {
  const c = audio();
  const osc = c.createOscillator();
  const gain = c.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, at);
  if (glideTo) osc.frequency.exponentialRampToValueAtTime(glideTo, at + dur);
  gain.gain.setValueAtTime(0.0001, at);
  gain.gain.exponentialRampToValueAtTime(peak, at + 0.015);
  gain.gain.setValueAtTime(peak, at + Math.max(0.02, dur - 0.06));
  gain.gain.exponentialRampToValueAtTime(0.0001, at + dur);
  osc.connect(gain).connect(master!);
  osc.start(at);
  osc.stop(at + dur + 0.02);
  voices.push({ osc, gain });
}

/** Schiedsrichterpfiff-artig, mit Triller */
function whistle(at: number, dur: number, voices: Voice[]) {
  const c = audio();
  const osc = c.createOscillator();
  const lfo = c.createOscillator();
  const lfoGain = c.createGain();
  const gain = c.createGain();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(2900, at);
  lfo.frequency.value = 28;
  lfoGain.gain.value = 140;
  lfo.connect(lfoGain).connect(osc.frequency);
  gain.gain.setValueAtTime(0.0001, at);
  gain.gain.exponentialRampToValueAtTime(0.35, at + 0.02);
  gain.gain.setValueAtTime(0.35, at + dur - 0.05);
  gain.gain.exponentialRampToValueAtTime(0.0001, at + dur);
  osc.connect(gain).connect(master!);
  osc.start(at); lfo.start(at);
  osc.stop(at + dur + 0.02); lfo.stop(at + dur + 0.02);
  voices.push({ osc, gain }, { osc: lfo, gain: lfoGain });
}

function builtin(kind: SoundKind, at: number): Voice[] {
  const v: Voice[] = [];
  if (kind === 'start') {
    whistle(at, 0.28, v);
    whistle(at + 0.4, 0.7, v);
  } else if (kind === 'half') {
    tone(at, 880, 0.55, 'sine', 0.45, v);
    tone(at, 1760, 0.4, 'sine', 0.12, v);
    tone(at + 0.32, 660, 0.9, 'sine', 0.45, v);
    tone(at + 0.32, 1320, 0.6, 'sine', 0.1, v);
  } else {
    // Hupe: zwei verstimmte Sägezähne, dazu ein Schlusspfiff
    tone(at, 233, 1.6, 'sawtooth', 0.22, v);
    tone(at, 236, 1.6, 'sawtooth', 0.22, v);
    tone(at, 466, 1.6, 'square', 0.06, v);
    whistle(at + 1.75, 1.1, v);
  }
  return v;
}

const buffers = new Map<SoundKind, AudioBuffer>();

export async function loadCustom(kind: SoundKind): Promise<{ name: string } | null> {
  const rec = await idbGetSound(kind);
  if (!rec) { buffers.delete(kind); return null; }
  const buf = await audio().decodeAudioData(await rec.blob.arrayBuffer());
  buffers.set(kind, buf);
  return { name: rec.name };
}

export async function saveCustom(kind: SoundKind, file: File): Promise<void> {
  // erst dekodieren: so fällt eine kaputte Datei sofort auf
  const buf = await audio().decodeAudioData(await file.arrayBuffer());
  await idbPutSound(kind, { name: file.name, blob: file });
  buffers.set(kind, buf);
}

export async function deleteCustom(kind: SoundKind): Promise<void> {
  await idbDeleteSound(kind);
  buffers.delete(kind);
}

export function hasCustom(kind: SoundKind) {
  return buffers.has(kind);
}

/** Plant einen Ton in `delayMs` Millisekunden ein (0 = sofort). */
export function schedule(kind: SoundKind, source: SoundSource, delayMs: number): Scheduled {
  if (source === 'off') return { stop() {}, duration: 0 };
  const c = audio();
  const at = c.currentTime + Math.max(0, delayMs) / 1000;
  const buf = source === 'custom' ? buffers.get(kind) : undefined;
  if (buf) {
    const node = c.createBufferSource();
    node.buffer = buf;
    node.connect(master!);
    node.start(at);
    return { stop: () => { try { node.stop(); } catch { /* schon beendet */ } }, duration: buf.duration };
  }
  const voices = builtin(kind, at);
  return {
    stop: () => voices.forEach(({ osc }) => { try { osc.stop(); } catch { /* schon beendet */ } }),
    duration: BUILTIN_DURATION[kind],
  };
}

// ---------- IndexedDB ----------

interface SoundRecord { name: string; blob: Blob }
const idbGetSound = (k: SoundKind) => idbGet<SoundRecord>('sounds', k);
const idbPutSound = (k: SoundKind, v: SoundRecord) => idbPut('sounds', k, v);
const idbDeleteSound = (k: SoundKind) => idbDelete('sounds', k);
