// Die Sprachpakete liegen auf dem Server unter voices/ und werden erst auf Wunsch geladen:
// Piper (Stimme „Thorsten“ mit Stimmungen, ca. 106 MB) direkt in voices/, Supertonic 3 (zehn
// Sprecher, ca. 400 MB) in voices/supertonic/. Danach stecken sie im Cache-Speicher des Browsers;
// der Service Worker liefert sie von dort aus, damit die Sprachansage auch ohne Netz funktioniert.
// Die Dateinamen in den Manifesten sind relativ zu voices/ (gemeinsame Dateien wie die
// ONNX-Laufzeit werden so nur einmal gespeichert).

export const VOICE_CACHE = 'voice-pack-v1';

export interface PackFile { name: string; size: number }
/** speakers: Stimmungen eines Modells mit mehreren Sprechern, Reihenfolge = Sprecher-Nummer */
export interface PackManifest { voice: string; name: string; license: string; files: PackFile[]; total: number; speakers?: string[] }

/** deutsche Namen für die Stimmungen von „Thorsten emotional“ */
export const MOOD_LABELS: Record<string, string> = {
  neutral: 'Normal', amused: 'Amüsiert', angry: 'Wütend', disgusted: 'Angewidert',
  drunk: 'Betrunken', sleepy: 'Müde', surprised: 'Überrascht', whisper: 'Flüsternd',
};
export const moodLabel = (m: string) => MOOD_LABELS[m] ?? m;

export type EngineId = 'piper' | 'supertonic';

export const ENGINES: Record<EngineId, { dir: string; label: string; about: string }> = {
  piper: { dir: '', label: 'Thorsten', about: 'Piper, eine Stimme mit acht Stimmungen, schnell' },
  supertonic: { dir: 'supertonic/', label: 'Supertonic 3', about: 'zehn Sprecher, sehr natürlich, braucht etwa 1,5 s Rechenzeit pro Sekunde Ansage' },
};

/** Namen der Supertonic-Sprecher (M = Mann, F = Frau) */
export const speakerLabel = (s: string) => /^([MF])(\d+)$/.test(s) ? `${s[0] === 'M' ? 'Mann' : 'Frau'} ${s.slice(1)}` : moodLabel(s);

/**
 * Text für die Engine: Supertonic versteht Ausdrucks-Marken wie <laugh> oder <sigh>,
 * Piper würde sie vorlesen und bekommt sie deshalb entfernt.
 */
export function forEngine(text: string, engine: EngineId): string {
  return engine === 'supertonic' ? text : text.replace(/\s*<(laugh|sigh|breath)>\s*/g, ' ').replace(/\s{2,}/g, ' ').trim();
}

export const voiceUrl = (name: string) => new URL(`voices/${name}`, new URL(import.meta.env.BASE_URL, location.href)).href;

const TYPES: Record<string, string> = { js: 'application/javascript', wasm: 'application/wasm', json: 'application/json' };
export const typeOf = (name: string) => TYPES[name.split('.').pop() ?? ''] ?? 'application/octet-stream';
