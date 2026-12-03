// Das Sprachpaket (Piper-Engine + Stimme, ca. 108 MB) liegt auf dem Server unter voices/ und wird
// erst auf Wunsch geladen. Danach steckt es im Cache-Speicher des Browsers; der Service Worker
// liefert es von dort aus, damit die Sprachansage auch ohne Netz funktioniert.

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

export const voiceUrl = (name: string) => new URL(`voices/${name}`, new URL(import.meta.env.BASE_URL, location.href)).href;

const TYPES: Record<string, string> = { js: 'application/javascript', wasm: 'application/wasm', json: 'application/json' };
export const typeOf = (name: string) => TYPES[name.split('.').pop() ?? ''] ?? 'application/octet-stream';
