// Klangeffekte für die Sprachansage, nur mit Web Audio (keine Dateien, läuft in jedem Browser).
// Die reinen Rechenfunktionen (Nachhall, Verzerrung) sind getrennt, damit sie sich testen lassen.

export type EffectId = 'none' | 'stadion' | 'echo' | 'megafon' | 'funk' | 'helium' | 'riese' | 'roboter';
export type EffectChoice = EffectId | 'zufall';

export const EFFECTS: readonly { id: EffectId; label: string }[] = [
  { id: 'none', label: 'Ohne' },
  { id: 'stadion', label: 'Stadion-Halle' },
  { id: 'echo', label: 'Echo im Tal' },
  { id: 'megafon', label: 'Megafon' },
  { id: 'funk', label: 'Funkgerät' },
  { id: 'helium', label: 'Heliumballon' },
  { id: 'riese', label: 'Tiefer Riese' },
  { id: 'roboter', label: 'Roboter' },
];

export function isEffectChoice(v: unknown): v is EffectChoice {
  return v === 'zufall' || EFFECTS.some(e => e.id === v);
}

/** Abspielgeschwindigkeit (verändert Tonhöhe und Tempo) */
export const RATE: Record<EffectId, number> = { none: 1, stadion: 1, echo: 1, megafon: 1, funk: 1, helium: 1.4, riese: 0.78, roboter: 1 };
/** Vorlauf vor der Sprache (s), z. B. das Rauschen beim Funkgerät */
export const LEAD: Record<EffectId, number> = { none: 0, stadion: 0, echo: 0, megafon: 0, funk: 0.3, helium: 0, riese: 0, roboter: 0 };
/** Nachklang nach der Sprache (s) */
export const TAIL: Record<EffectId, number> = { none: 0, stadion: 2.2, echo: 1.8, megafon: 0, funk: 0.35, helium: 0, riese: 0, roboter: 0.1 };

/** Gesamtdauer einer Ansage mit Effekt (s) */
export const effectDuration = (speech: number, e: EffectId) => LEAD[e] + speech / RATE[e] + TAIL[e];

/** einfacher, reproduzierbarer Zufall (für Rauschen) */
function prng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return ((s >>> 0) / 0xffffffff) * 2 - 1; };
}

/** Nachhall einer großen Halle: abklingendes Rauschen (Stereo, leicht verschieden) */
export function impulse(rate: number, seconds: number, decay: number): [Float32Array, Float32Array] {
  const n = Math.max(1, Math.round(rate * seconds));
  const out: [Float32Array, Float32Array] = [new Float32Array(n), new Float32Array(n)];
  out.forEach((ch, k) => {
    const r = prng(1234 + k * 999);
    for (let i = 0; i < n; i++) ch[i] = r() * Math.pow(1 - i / n, decay);
  });
  return out;
}

/** Kennlinie für weiche Verzerrung (Megafon, Funk) */
export function distortion(amount: number, n = 1024): Float32Array {
  const curve = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / (n - 1) - 1;
    curve[i] = ((1 + amount) * x) / (1 + amount * Math.abs(x));
  }
  return curve;
}

/** weißes Rauschen als Puffer */
export function noiseBuffer(c: BaseAudioContext, seconds: number): AudioBuffer {
  const buf = c.createBuffer(1, Math.max(1, Math.round(c.sampleRate * seconds)), c.sampleRate);
  const ch = buf.getChannelData(0);
  const r = prng(4321);
  for (let i = 0; i < ch.length; i++) ch[i] = r();
  return buf;
}

function filter(c: BaseAudioContext, type: BiquadFilterType, freq: number, q = 0.7, gain = 0) {
  const f = c.createBiquadFilter();
  f.type = type; f.frequency.value = freq; f.Q.value = q; f.gain.value = gain;
  return f;
}

function gainNode(c: BaseAudioContext, v: number) {
  const g = c.createGain();
  g.gain.value = v;
  return g;
}

function shaper(c: BaseAudioContext, amount: number) {
  const s = c.createWaveShaper();
  s.curve = distortion(amount) as Float32Array<ArrayBuffer>;
  s.oversample = '2x';
  return s;
}

/** Funk-Rauschen („Kschhh“) zum Zeitpunkt `at` */
function squelch(c: BaseAudioContext, out: AudioNode, at: number, dur: number, stops: (() => void)[]) {
  const src = c.createBufferSource();
  src.buffer = noiseBuffer(c, dur);
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, at);
  g.gain.exponentialRampToValueAtTime(0.25, at + 0.02);
  g.gain.setValueAtTime(0.25, at + dur - 0.04);
  g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
  src.connect(filter(c, 'bandpass', 2200, 0.8)).connect(g).connect(out);
  src.start(at);
  stops.push(() => { try { src.stop(); } catch { /* schon beendet */ } });
}

/**
 * Hängt den Effekt zwischen Sprachquelle und Ausgang und startet die Sprache bei `at`.
 * Gibt eine Funktion zum Abbrechen zurück.
 */
export function playWithEffect(c: BaseAudioContext, src: AudioBufferSourceNode, out: AudioNode, e: EffectId, at: number): () => void {
  const stops: (() => void)[] = [];
  const speechAt = at + LEAD[e];
  src.playbackRate.value = RATE[e];
  switch (e) {
    case 'stadion': {
      const conv = c.createConvolver();
      const [l, r] = impulse(c.sampleRate, 2.4, 3);
      const ir = c.createBuffer(2, l.length, c.sampleRate);
      ir.copyToChannel(l as Float32Array<ArrayBuffer>, 0);
      ir.copyToChannel(r as Float32Array<ArrayBuffer>, 1);
      conv.buffer = ir;
      const pre = c.createDelay(0.2);
      pre.delayTime.value = 0.04;
      src.connect(gainNode(c, 0.85)).connect(out);
      src.connect(pre).connect(conv).connect(filter(c, 'lowpass', 4500)).connect(gainNode(c, 0.5)).connect(out);
      break;
    }
    case 'echo': {
      const d = c.createDelay(1);
      d.delayTime.value = 0.34;
      const fb = gainNode(c, 0.42);
      src.connect(out);
      src.connect(d);
      d.connect(fb).connect(d);
      d.connect(filter(c, 'lowpass', 3000)).connect(gainNode(c, 0.7)).connect(out);
      break;
    }
    case 'megafon':
      src.connect(filter(c, 'highpass', 650)).connect(filter(c, 'lowpass', 3300))
        .connect(filter(c, 'peaking', 1800, 1, 9)).connect(shaper(c, 25)).connect(gainNode(c, 0.8)).connect(out);
      break;
    case 'funk': {
      src.connect(filter(c, 'highpass', 450)).connect(filter(c, 'lowpass', 2500))
        .connect(shaper(c, 60)).connect(gainNode(c, 0.75)).connect(out);
      const len = src.buffer ? src.buffer.duration / RATE[e] : 0;
      squelch(c, out, at, 0.25, stops);
      squelch(c, out, speechAt + len + 0.05, 0.3, stops);
      break;
    }
    case 'riese':
      src.connect(filter(c, 'lowshelf', 220, 0.7, 5)).connect(out);
      break;
    case 'roboter': {
      // Ringmodulator: die Sprache wird mit einem tiefen Ton multipliziert, dazu ein metallischer Kamm
      const ring = gainNode(c, 0);
      const osc = c.createOscillator();
      osc.frequency.value = 50;
      osc.connect(ring.gain);
      osc.start(speechAt);
      stops.push(() => { try { osc.stop(); } catch { /* schon beendet */ } });
      const comb = c.createDelay(0.05);
      comb.delayTime.value = 0.011;
      const fb = gainNode(c, 0.45);
      src.connect(ring);
      ring.connect(gainNode(c, 1.6)).connect(out);
      ring.connect(comb);
      comb.connect(fb).connect(comb);
      comb.connect(gainNode(c, 0.5)).connect(out);
      src.connect(gainNode(c, 0.2)).connect(out);
      const end = speechAt + (src.buffer?.duration ?? 0) + TAIL[e];
      osc.stop(end);
      break;
    }
    default:
      src.connect(out);
  }
  src.start(speechAt);
  stops.push(() => { try { src.stop(); } catch { /* schon beendet */ } });
  return () => stops.forEach(s => s());
}
