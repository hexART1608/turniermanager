// Sprachansage der Runden mit dem Sprachpaket (Piper, Stimme „Thorsten“), unabhängig von
// den Stimmen des Browsers. Das Paket wird auf Wunsch einmal geladen und liegt dann im Browser.
import type { Announcement, StyleChoice } from '../engine/announce';
import { isStyleChoice } from '../engine/announce';
import { audio, jingle, jingleDuration, playBuffer, setVolume, type Scheduled } from './sound';
import { KEYS, readJson, writeJson } from './storage';
import { music } from './music.svelte';
import { timer } from './timer.svelte';
import { normalizeSpeech } from './voice/level';
import { EFFECTS, TAIL, type EffectChoice, type EffectId, isEffectChoice } from './voice/effects';
import { type PackManifest, VOICE_CACHE, typeOf, voiceUrl } from './voice/pack';

/** mood: Stimmung (Sprecher des Modells) oder 'zufall'; effect und style ebenso mit 'zufall' */
interface Prefs { enabled: boolean; pause: boolean; volume: number; mood: string; effect: EffectChoice; style: StyleChoice }
type Status = 'checking' | 'missing' | 'available' | 'installing' | 'ready' | 'error';

function parsePrefs(raw: unknown): Prefs {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Partial<Prefs>;
  return {
    enabled: o.enabled === true,
    pause: o.pause !== false,
    volume: typeof o.volume === 'number' ? Math.max(0.5, Math.min(3, o.volume)) : 1.5,
    mood: typeof o.mood === 'string' ? o.mood : 'neutral',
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

class Speech {
  prefs = $state<Prefs>(parsePrefs(readJson(KEYS.speech)));
  status = $state<Status>('checking');
  manifest = $state.raw<PackManifest | null>(null);
  /** neueres Paket auf dem Server (z. B. Stimme mit Stimmungen), während ein älteres installiert ist */
  update = $state.raw<PackManifest | null>(null);
  progress = $state(0);
  error = $state('');
  speaking = $state(false);

  private worker: Worker | null = null;
  private workerReady: Promise<void> | null = null;
  private calls = new Map<number, { ok(v: { samples: Float32Array; rate: number } | undefined): void; fail(e: Error): void }>();
  private nextId = 1;
  private chain: Promise<unknown> = Promise.resolve();
  private cache = new Map<string, AudioBuffer>();
  private pending = new Map<string, Promise<AudioBuffer>>();
  private playing: Scheduled | null = null;
  private token = 0;

  get ready() { return this.status === 'ready'; }
  get active() { return this.prefs.enabled && this.ready; }

  setPrefs(patch: Partial<Prefs>) {
    this.prefs = { ...this.prefs, ...patch };
    writeJson(KEYS.speech, this.prefs);
  }

  /** Prüft, ob das Paket schon im Browser liegt oder auf dem Server angeboten wird. */
  async init() {
    try {
      const cache = await caches.open(VOICE_CACHE);
      const hit = await cache.match(voiceUrl('manifest.json'));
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
      const res = await fetch(voiceUrl('manifest.json'), { cache: 'no-store' });
      if (!res.ok) return null;
      const m = JSON.parse(await res.text()) as PackManifest;
      return Array.isArray(m.files) && m.voice ? m : null;
    } catch {
      return null;
    }
  }

  /** Lädt das Paket vom Server, oder die neuere Stimme, wenn schon eines installiert ist. */
  async install() {
    if (this.status === 'installing') return;
    const upgrading = this.status === 'ready' && !!this.update;
    const m = upgrading ? this.update! : this.manifest;
    if (!m) return;
    const old = upgrading ? this.manifest : null;
    if (upgrading) this.stop();
    this.status = 'installing';
    this.progress = 0;
    this.error = '';
    try {
      void navigator.storage?.persist?.();
      const cache = await caches.open(VOICE_CACHE);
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
      await cache.put(voiceUrl('manifest.json'), new Response(JSON.stringify(m), { headers: { 'Content-Type': 'application/json' } }));
      // Dateien der alten Stimme aufräumen
      for (const f of old?.files ?? []) if (!m.files.some(n => n.name === f.name)) await cache.delete(voiceUrl(f.name));
      if (upgrading) this.resetWorker();
      this.manifest = m;
      this.update = null;
      this.status = 'ready';
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err);
      if (upgrading) {
        // die alte Stimme ist noch vollständig da (ihr Marker wurde nicht überschrieben)
        this.status = 'ready';
      } else {
        await caches.delete(VOICE_CACHE).catch(() => undefined);
        this.status = 'error';
      }
    }
  }

  private resetWorker() {
    this.worker?.terminate();
    this.worker = null;
    this.workerReady = null;
    this.cache.clear();
  }

  /** Stimmungen der installierten Stimme (leer bei einer Stimme ohne Stimmungen) */
  get moods(): string[] { return this.manifest?.speakers ?? []; }

  private speakerFor(text: string): number | undefined {
    const moods = this.moods;
    if (!moods.length) return undefined;
    if (this.prefs.mood === 'zufall') return hash(text, 1) % moods.length;
    const i = moods.indexOf(this.prefs.mood);
    return i >= 0 ? i : Math.max(0, moods.indexOf('neutral'));
  }

  private effectFor(text: string): EffectId {
    if (this.prefs.effect !== 'zufall') return this.prefs.effect;
    const fun = EFFECTS.filter(e => e.id !== 'none');
    return fun[hash(text, 2) % fun.length]!.id;
  }

  async remove() {
    this.stop();
    this.resetWorker();
    this.update = null;
    await caches.delete(VOICE_CACHE).catch(() => undefined);
    this.setPrefs({ enabled: false });
    await this.init();
  }

  // ---------- Synthese ----------

  private call(msg: Record<string, unknown>) {
    return new Promise<{ samples: Float32Array; rate: number } | undefined>((ok, fail) => {
      const id = this.nextId++;
      this.calls.set(id, { ok, fail });
      this.worker!.postMessage({ ...msg, id });
    });
  }

  private ensureWorker(): Promise<void> {
    if (!this.workerReady) {
      this.worker = new Worker(new URL('./voice/piper.worker.ts', import.meta.url), { type: 'module' });
      this.worker.onmessage = (e: MessageEvent<{ id: number; ok: boolean; error?: string; samples?: Float32Array; rate?: number }>) => {
        const c = this.calls.get(e.data.id);
        if (!c) return;
        this.calls.delete(e.data.id);
        if (e.data.ok) c.ok(e.data.samples ? { samples: e.data.samples, rate: e.data.rate! } : undefined);
        else c.fail(new Error(e.data.error));
      };
      this.worker.onerror = ev => { for (const c of this.calls.values()) c.fail(new Error(ev.message)); this.calls.clear(); };
      const base = new URL(import.meta.env.BASE_URL, location.href).href;
      this.workerReady = this.call({ type: 'init', base, voice: this.manifest?.voice ?? 'de_DE-thorsten-medium' }).then(() => undefined);
      this.workerReady.catch(() => { this.worker?.terminate(); this.worker = null; this.workerReady = null; });
    }
    return this.workerReady;
  }

  /** Erzeugt (oder holt aus dem Zwischenspeicher) die Sprachausgabe für einen Text. */
  private render(text: string, speaker: number | undefined): Promise<AudioBuffer> {
    const key = `${speaker ?? ''}|${text}`;
    const hit = this.cache.get(key);
    if (hit) return Promise.resolve(hit);
    let p = this.pending.get(key);
    if (!p) {
      // eine Synthese nach der anderen, sonst belegen mehrere den Prozessor gleichzeitig
      p = this.chain.then(async () => {
        await this.ensureWorker();
        const r = await this.call({ type: 'synth', text, speaker });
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
    void this.render(text, this.speakerFor(text)).catch(() => undefined);
  }

  stop() {
    this.token++;
    this.playing?.stop();
    this.playing = null;
    this.speaking = false;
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
    try {
      const buf = await this.render(text, this.speakerFor(text));
      if (mine !== this.token) return false;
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
