// Sprachansage der Runden mit eigenen Sprachpaketen, unabhängig von den Stimmen des Browsers.
// Zwei Engines: Piper (Stimme „Thorsten“ mit Stimmungen) und Supertonic 3 (zehn Sprecher).
// Jedes Paket wird auf Wunsch einmal geladen und liegt dann im Browser (offline nutzbar).
import type { Announcement, StyleChoice } from '../engine/announce';
import { isStyleChoice } from '../engine/announce';
import { audio, jingle, jingleDuration, playBuffer, setVolume, type Scheduled } from './sound';
import { KEYS, readJson, writeJson } from './storage';
import { music } from './music.svelte';
import { timer } from './timer.svelte';
import { normalizeSpeech } from './voice/level';
import { EFFECTS, TAIL, type EffectChoice, type EffectId, isEffectChoice } from './voice/effects';
import { ENGINES, type EngineId, type PackManifest, VOICE_CACHE, forEngine, typeOf, voiceUrl } from './voice/pack';

/**
 * engine: gewählte Engine; mood: Stimmung bei Piper, speaker: Sprecher bei Supertonic
 * (beide auch 'zufall'); effect und style ebenso mit 'zufall'
 */
interface Prefs { enabled: boolean; pause: boolean; volume: number; engine: EngineId; mood: string; speaker: string; effect: EffectChoice; style: StyleChoice }
type Status = 'checking' | 'missing' | 'available' | 'installing' | 'ready' | 'error';

function parsePrefs(raw: unknown): Prefs {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Partial<Prefs>;
  return {
    enabled: o.enabled === true,
    pause: o.pause !== false,
    volume: typeof o.volume === 'number' ? Math.max(0.5, Math.min(3, o.volume)) : 1.5,
    engine: o.engine === 'supertonic' ? 'supertonic' : 'piper',
    mood: typeof o.mood === 'string' ? o.mood : 'neutral',
    speaker: typeof o.speaker === 'string' ? o.speaker : 'M1',
    effect: isEffectChoice(o.effect) ? o.effect : 'none',
    style: isStyleChoice(o.style) ? o.style : 'klassisch',
  };
}

/** Streuwert eines Textes: „Zufall“ soll für dieselbe Ansage gleich ausfallen (Vorbereiten, Wiederholen) */
function hash(text: string, salt: number): number {
  let h = 2166136261 ^ salt;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** Ein Sprachpaket auf dem Server bzw. im Browser-Speicher */
class Pack {
  status = $state<Status>('checking');
  manifest = $state.raw<PackManifest | null>(null);
  /** neueres Paket auf dem Server (z. B. Stimme mit Stimmungen), während ein älteres installiert ist */
  update = $state.raw<PackManifest | null>(null);
  progress = $state(0);
  error = $state('');

  constructor(readonly id: EngineId, private readonly others: () => Pack[]) {}

  private get marker() { return voiceUrl(`${ENGINES[this.id].dir}manifest.json`); }

  async init() {
    try {
      const cache = await caches.open(VOICE_CACHE);
      const hit = await cache.match(this.marker);
      if (hit) {
        this.manifest = await hit.json() as PackManifest;
        this.status = 'ready';
        // im Hintergrund: gibt es auf dem Server eine andere Stimme?
        void this.serverManifest().then(m => { this.update = m && m.voice !== this.manifest?.voice ? m : null; });
        return;
      }
    } catch { /* Cache-Speicher nicht verfügbar */ }
    const m = await this.serverManifest();
    this.manifest = m;
    this.status = m ? 'available' : 'missing';
  }

  private async serverManifest(): Promise<PackManifest | null> {
    try {
      // der Typ im Header ist egal (ältere nginx-Einstellungen liefern application/octet-stream); es zählt der Inhalt
      const res = await fetch(this.marker, { cache: 'no-store' });
      if (!res.ok) return null;
      const m = JSON.parse(await res.text()) as PackManifest;
      return Array.isArray(m.files) && m.voice ? m : null;
    } catch {
      return null;
    }
  }

  /** Dateien, die ein anderes installiertes Paket noch braucht (z. B. die ONNX-Laufzeit) */
  private shared(): Set<string> {
    return new Set(this.others().filter(p => p.status === 'ready').flatMap(p => p.manifest?.files.map(f => f.name) ?? []));
  }

  /** Lädt das Paket vom Server, oder die neuere Stimme, wenn schon eines installiert ist. true = erfolgreich */
  async install(): Promise<boolean> {
    if (this.status === 'installing') return false;
    const upgrading = this.status === 'ready' && !!this.update;
    const m = upgrading ? this.update! : this.manifest;
    if (!m) return false;
    const old = upgrading ? this.manifest : null;
    this.status = 'installing';
    this.progress = 0;
    this.error = '';
    const cache = await caches.open(VOICE_CACHE);
    try {
      void navigator.storage?.persist?.();
      let loaded = 0;
      for (const f of m.files) {
        const res = await fetch(voiceUrl(f.name), { cache: 'no-store' });
        if (!res.ok || !res.body) throw new Error(`${f.name}: Server antwortet mit ${res.status}`);
        const reader = res.body.getReader();
        const chunks: Uint8Array<ArrayBuffer>[] = [];
        let size = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          chunks.push(value as Uint8Array<ArrayBuffer>);
          size += value.length;
          loaded += value.length;
          this.progress = Math.min(1, loaded / m.total);
        }
        if (size !== f.size) throw new Error(`${f.name}: unvollständig geladen`);
        await cache.put(voiceUrl(f.name), new Response(new Blob(chunks), { headers: { 'Content-Type': typeOf(f.name) } }));
      }
      // Marker zuletzt: erst jetzt gilt das Paket als vollständig
      await cache.put(this.marker, new Response(JSON.stringify(m), { headers: { 'Content-Type': 'application/json' } }));
      // Dateien der alten Stimme aufräumen
      const keep = this.shared();
      for (const f of old?.files ?? []) if (!m.files.some(n => n.name === f.name) && !keep.has(f.name)) await cache.delete(voiceUrl(f.name));
      this.manifest = m;
      this.update = null;
      this.status = 'ready';
      return true;
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err);
      if (upgrading) {
        // die alte Stimme ist noch vollständig da (ihr Marker wurde nicht überschrieben)
        this.status = 'ready';
      } else {
        await this.deleteFiles(m, cache);
        this.status = 'error';
      }
      return false;
    }
  }

  private async deleteFiles(m: PackManifest | null, cache: Cache) {
    const keep = this.shared();
    await cache.delete(this.marker).catch(() => undefined);
    for (const f of m?.files ?? []) if (!keep.has(f.name)) await cache.delete(voiceUrl(f.name)).catch(() => undefined);
  }

  async remove() {
    await this.deleteFiles(this.manifest, await caches.open(VOICE_CACHE)).catch(() => undefined);
    this.update = null;
    await this.init();
  }
}

type SynthResult = { samples: Float32Array; rate: number } | undefined;

/** Hintergrund-Thread einer Engine */
class Synth {
  private worker: Worker;
  private calls = new Map<number, { ok(v: SynthResult): void; fail(e: Error): void }>();
  private nextId = 1;
  readonly ready: Promise<void>;

  constructor(engine: EngineId, manifest: PackManifest | null) {
    // Vite erkennt Worker nur in dieser wörtlichen Form
    this.worker = engine === 'supertonic'
      ? new Worker(new URL('./voice/supertonic.worker.ts', import.meta.url), { type: 'module' })
      : new Worker(new URL('./voice/piper.worker.ts', import.meta.url), { type: 'module' });
    this.worker.onmessage = (e: MessageEvent<{ id: number; ok: boolean; error?: string; samples?: Float32Array; rate?: number }>) => {
      const c = this.calls.get(e.data.id);
      if (!c) return;
      this.calls.delete(e.data.id);
      if (e.data.ok) c.ok(e.data.samples ? { samples: e.data.samples, rate: e.data.rate! } : undefined);
      else c.fail(new Error(e.data.error));
    };
    this.worker.onerror = ev => { for (const c of this.calls.values()) c.fail(new Error(ev.message)); this.calls.clear(); };
    const base = new URL(import.meta.env.BASE_URL, location.href).href;
    this.ready = engine === 'supertonic'
      ? this.call({ type: 'init', base, dir: ENGINES.supertonic.dir, styles: manifest?.speakers ?? ['M1'], steps: 5 }).then(() => undefined)
      : this.call({ type: 'init', base, voice: manifest?.voice ?? 'de_DE-thorsten-medium' }).then(() => undefined);
  }

  call(msg: Record<string, unknown>) {
    return new Promise<SynthResult>((ok, fail) => {
      const id = this.nextId++;
      this.calls.set(id, { ok, fail });
      this.worker.postMessage({ ...msg, id });
    });
  }

  terminate() {
    this.worker.terminate();
    for (const c of this.calls.values()) c.fail(new Error('abgebrochen'));
    this.calls.clear();
  }
}

class Speech {
  prefs = $state<Prefs>(parsePrefs(readJson(KEYS.speech)));
  packs: Record<EngineId, Pack>;
  speaking = $state(false);
  /** Ansage wird gerade erzeugt (Supertonic braucht dafür einige Sekunden) */
  rendering = $state(false);
  error = $state('');

  private synth: { engine: EngineId; s: Synth } | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  private cache = new Map<string, AudioBuffer>();
  private pending = new Map<string, Promise<AudioBuffer>>();
  private playing: Scheduled | null = null;
  private token = 0;

  constructor() {
    const all = () => Object.values(this.packs);
    this.packs = {
      piper: new Pack('piper', () => all().filter(p => p.id !== 'piper')),
      supertonic: new Pack('supertonic', () => all().filter(p => p.id !== 'supertonic')),
    };
  }

  /** Engine, die tatsächlich spricht: die gewählte, sonst eine andere geladene */
  get engine(): EngineId {
    if (this.packs[this.prefs.engine].status === 'ready') return this.prefs.engine;
    return (Object.keys(this.packs) as EngineId[]).find(id => this.packs[id].status === 'ready') ?? this.prefs.engine;
  }
  get pack() { return this.packs[this.engine]; }
  get ready() { return this.pack.status === 'ready'; }
  get active() { return this.prefs.enabled && this.ready; }
  get installed(): EngineId[] { return (Object.keys(this.packs) as EngineId[]).filter(id => this.packs[id].status === 'ready'); }
  /** Stimmungen (Piper) bzw. Sprecher (Supertonic) der sprechenden Engine */
  get voices(): string[] { return this.pack.manifest?.speakers ?? []; }
  get voice(): string { return this.engine === 'supertonic' ? this.prefs.speaker : this.prefs.mood; }

  setPrefs(patch: Partial<Prefs>) {
    this.prefs = { ...this.prefs, ...patch };
    writeJson(KEYS.speech, this.prefs);
  }

  setVoice(v: string) {
    this.setPrefs(this.engine === 'supertonic' ? { speaker: v } : { mood: v });
  }

  /** Prüft, welche Pakete im Browser liegen oder auf dem Server angeboten werden. */
  async init() {
    await Promise.all(Object.values(this.packs).map(p => p.init()));
  }

  async install(id: EngineId) {
    const p = this.packs[id];
    if (p.status === 'ready' && p.update) { this.stop(); this.dropSynth(id); }
    if (await p.install()) this.setPrefs({ engine: id });
  }

  async remove(id: EngineId) {
    this.stop();
    this.dropSynth(id);
    await this.packs[id].remove();
    if (!this.installed.length) this.setPrefs({ enabled: false });
  }

  private dropSynth(id: EngineId) {
    if (this.synth?.engine !== id) return;
    this.synth.s.terminate();
    this.synth = null;
    this.cache.clear();
  }

  private speakerFor(text: string): number | undefined {
    const list = this.voices;
    if (!list.length) return undefined;
    const choice = this.voice;
    if (choice === 'zufall') return hash(text, 1) % list.length;
    const i = list.indexOf(choice);
    return i >= 0 ? i : Math.max(0, list.indexOf(this.engine === 'supertonic' ? 'M1' : 'neutral'));
  }

  private effectFor(text: string): EffectId {
    if (this.prefs.effect !== 'zufall') return this.prefs.effect;
    const fun = EFFECTS.filter(e => e.id !== 'none');
    return fun[hash(text, 2) % fun.length]!.id;
  }

  // ---------- Synthese ----------

  private async synthFor(engine: EngineId): Promise<Synth> {
    if (this.synth?.engine !== engine) {
      // nur eine Engine im Speicher halten (Supertonic belegt einige hundert MB)
      this.synth?.s.terminate();
      this.synth = { engine, s: new Synth(engine, this.packs[engine].manifest) };
    }
    const cur = this.synth;
    try {
      await cur.s.ready;
    } catch (err) {
      if (this.synth === cur) { cur.s.terminate(); this.synth = null; }
      throw err;
    }
    return cur.s;
  }

  /** Erzeugt (oder holt aus dem Zwischenspeicher) die Sprachausgabe für einen Text. */
  private render(text: string): Promise<AudioBuffer> {
    const engine = this.engine;
    const speaker = this.speakerFor(text);
    const said = forEngine(text, engine);
    const key = `${engine}|${speaker ?? ''}|${said}`;
    const hit = this.cache.get(key);
    if (hit) return Promise.resolve(hit);
    let p = this.pending.get(key);
    if (!p) {
      // eine Synthese nach der anderen, sonst belegen mehrere den Prozessor gleichzeitig
      p = this.chain.then(async () => {
        const s = await this.synthFor(engine);
        const r = await s.call({ type: 'synth', text: said, speaker });
        if (!r) throw new Error('Keine Sprachausgabe erhalten');
        normalizeSpeech(r.samples);
        const buf = audio().createBuffer(1, r.samples.length, r.rate);
        buf.copyToChannel(r.samples as Float32Array<ArrayBuffer>, 0);
        this.cache.set(key, buf);
        while (this.cache.size > 8) this.cache.delete(this.cache.keys().next().value as string);
        return buf;
      });
      this.chain = p.catch(() => undefined);
      this.pending.set(key, p);
      void p.finally(() => this.pending.delete(key)).catch(() => undefined);
    }
    return p;
  }

  /** Im Hintergrund vorbereiten (z. B. die nächste Runde), damit die Ansage sofort kommt. */
  prepare(text: string) {
    if (!this.active || !text) return;
    void this.render(text).catch(() => undefined);
  }

  stop() {
    this.token++;
    this.playing?.stop();
    this.playing = null;
    this.speaking = false;
    this.rendering = false;
  }

  /** Spricht die Ansage (mit Jingles und Effekt); die Musik wird währenddessen leiser. */
  async speak(a: string | Announcement): Promise<boolean> {
    const { text, intro, outro } = typeof a === 'string' ? { text: a } as Announcement : a;
    if (!this.ready || !text) return false;
    this.stop();
    const mine = this.token;
    audio(); // innerhalb des Klicks starten (Autoplay-Regeln)
    setVolume(timer.sound.volume);
    this.speaking = true;
    this.rendering = true;
    this.error = '';
    try {
      const buf = await this.render(text);
      if (mine !== this.token) return false;
      this.rendering = false;
      setVolume(timer.sound.volume);
      const parts: Scheduled[] = [];
      // Gong/Fanfare vorweg (die Sprache setzt im Ausklang ein), Jubel am Ende
      const start = intro ? (parts.push(jingle(intro, 0.05)), 0.05 + jingleDuration(intro) - 0.45) : 0;
      const effect = this.effectFor(text);
      const voice = playBuffer(buf, this.prefs.volume, effect, start);
      parts.push(voice);
      if (outro) parts.push(jingle(outro, Math.max(start, voice.duration - TAIL[effect] - 0.3)));
      const p: Scheduled = { duration: Math.max(...parts.map(x => x.duration)), stop: () => parts.forEach(x => x.stop()) };
      this.playing = p;
      music.duck(0, p.duration);
      setTimeout(() => { if (this.playing === p) { this.playing = null; this.speaking = false; } }, p.duration * 1000 + 100);
      return true;
    } catch (err) {
      if (mine === this.token) {
        this.speaking = false;
        this.rendering = false;
        const msg = err instanceof Error ? err.message : String(err);
        // WebAssembly wird von strengen Sicherheitsregeln (CSP) des Servers blockiert
        this.error = /wasm|WebAssembly|Content Security|CSP|unsafe-eval/i.test(msg)
          ? `${msg} – Der Server erlaubt WebAssembly noch nicht: einmalig „sudo bash deploy/install.sh“ ausführen.`
          : msg;
      }
      return false;
    }
  }
}

export const speech = new Speech();
