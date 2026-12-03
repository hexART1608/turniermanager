import { describe, expect, it } from 'vitest';
import * as A from '../src/engine/actions';
import { announcement, compose, resolveStyle, STYLES } from '../src/engine/announce';
import { newTournament } from '../src/engine/types';

function tournament() {
  let t = A.updateSettings(newTournament(0), { courts: 2, pairing: 'pools', ribbon: false });
  for (const n of ['Anne', 'Marc', 'Lea', 'Jonas', 'Tim']) t = A.addPlayer(t, n, 1, () => 0.5);
  for (const n of ['Ben', 'Clara', 'David', 'Emma', 'Finn', 'Greta']) t = A.addPlayer(t, n, 2, () => 0.5);
  return A.start(t, () => 0.3, 0);
}

describe('Sprachansage', () => {
  it('nennt Runde, Felder und Teams', () => {
    const t = tournament();
    const m = t.draft!.matches;
    const text = announcement(t, m, 4, { pause: false }).text;
    expect(text.startsWith('Runde 4. Feld 1: ')).toBe(true);
    expect(text).toContain(' gegen ');
    expect(text).toContain(`Feld ${m[1]!.court}: `);
    expect(text).not.toContain('Pause');
    // jedes Team: „A und B“
    expect(text).toMatch(/Feld 1: \S+ und \S+ gegen \S+ und \S+\./);
  });

  it('sagt auf Wunsch die Pause an', () => {
    const t = tournament();
    const text = announcement(t, t.draft!.matches, 1, { pause: true }).text;
    expect(text).toMatch(/Pause haben .+ und .+\.$/);
  });

  it('Einzelner Pausierender: „hat“', () => {
    let t = tournament();
    // 11 Spieler, 2 Felder → 3 pausieren; mit einem weiteren Match pausiert niemand mehr als nötig
    const text = announcement(t, [t.draft!.matches[0]!], 1, { pause: true }).text;
    expect(text).toContain('Pause haben');
    t = A.updateSettings(t, {});
    expect(announcement(t, t.draft!.matches, 1, { pause: true }).text.length).toBeGreaterThan(20);
  });
});

describe('Ansage-Stile', () => {
  const fields = [{ court: 1, a: ['Anne', 'Finn'], b: ['Jonas', 'David'] }, { court: 2, a: ['Marc', 'Greta'], b: ['Lea', 'Tim'] }];
  const all = ['Anne', 'Finn', 'Jonas', 'David', 'Marc', 'Greta', 'Lea', 'Tim'];

  it('jeder Stil nennt Runde, alle Felder und alle Namen', () => {
    for (const s of STYLES) for (const no of [1, 2, 3, 7]) {
      const { text } = compose(s.id, no, fields, ['Sophie', 'Ben']);
      expect(text, s.id).toContain(`Runde ${no}`);
      expect(text, s.id).toContain('Feld 1');
      expect(text, s.id).toContain('Feld 2');
      for (const n of [...all, 'Sophie', 'Ben']) expect(text, `${s.id}: ${n}`).toContain(n);
      expect(text, s.id).not.toMatch(/undefined|\s{2}/);
    }
  });

  it('ohne Pausierende keine Pausen-Sprüche', () => {
    for (const s of STYLES) expect(compose(s.id, 2, fields).text).not.toMatch(/Sophie|Pause haben|Ersatzbank|Verspätung|Tribüne bleiben/);
  });

  it('Klassisch bleibt wie bisher und ohne Jingles', () => {
    const a = compose('klassisch', 3, fields, ['Ben']);
    expect(a.text).toBe('Runde 3. Feld 1: Anne und Finn gegen Jonas und David. Feld 2: Marc und Greta gegen Lea und Tim. Pause hat Ben.');
    expect(a.intro).toBeUndefined();
    expect(a.outro).toBeUndefined();
  });

  it('Zufall: gleiche Runde gleicher Stil, über die Runden verschiedene Stile, nie Klassisch', () => {
    expect(resolveStyle('zufall', 4)).toBe(resolveStyle('zufall', 4));
    const seen = new Set(Array.from({ length: 10 }, (_, i) => resolveStyle('zufall', i + 1)));
    expect(seen.size).toBe(STYLES.length - 1);
    expect(seen.has('klassisch')).toBe(false);
    for (let no = 1; no < 12; no++) expect(resolveStyle('zufall', no)).not.toBe(resolveStyle('zufall', no + 1));
    expect(compose('zufall', 5, fields).text).toBe(compose('zufall', 5, fields).text);
  });

  it('Boxkampf mit Gong und Jubel', () => {
    const a = compose('boxring', 1, fields);
    expect(a.text).toContain('In der roten Ecke: Anne und Finn!');
    expect(a.text.endsWith('Ring frei!')).toBe(true);
    expect(a).toMatchObject({ intro: 'gong', outro: 'jubel' });
  });
});

import { distortion, effectDuration, EFFECTS, impulse, LEAD, RATE, TAIL } from '../src/lib/voice/effects';

describe('Klangeffekte', () => {
  it('Nachhall klingt ab und ist reproduzierbar', () => {
    const [l, r] = impulse(8000, 1, 3);
    expect(l.length).toBe(8000);
    const energy = (a: Float32Array, from: number, to: number) => a.slice(from, to).reduce((s, x) => s + x * x, 0);
    expect(energy(l, 0, 1000)).toBeGreaterThan(10 * energy(l, 7000, 8000));
    expect(l).not.toEqual(r);
    expect(impulse(8000, 1, 3)[0]).toEqual(l);
  });
  it('Verzerrung bleibt im Bereich und ist symmetrisch', () => {
    const c = distortion(25, 101);
    expect(Math.max(...c.map(Math.abs))).toBeLessThanOrEqual(1 + 1e-6);
    expect(c[0]).toBeCloseTo(-c[100]!);
    expect(c[50]).toBeCloseTo(0);
  });
  it('Dauer berücksichtigt Tempo, Vorlauf und Nachklang', () => {
    for (const e of EFFECTS) expect(effectDuration(4, e.id)).toBeCloseTo(LEAD[e.id] + 4 / RATE[e.id] + TAIL[e.id]);
    expect(effectDuration(4, 'helium')).toBeLessThan(4);
    expect(effectDuration(4, 'riese')).toBeGreaterThan(4);
    expect(effectDuration(4, 'none')).toBe(4);
  });
});

import { normalizeSpeech, PEAK_LIMIT, TARGET_RMS } from '../src/lib/voice/level';

describe('Lautheit der Sprache', () => {
  it('hebt leise Sprache auf die Ziellautheit', () => {
    const x = Float32Array.from({ length: 2000 }, (_, i) => 0.05 * Math.sin(i / 7));
    const k = normalizeSpeech(x);
    const rms = Math.sqrt(x.reduce((s, v) => s + v * v, 0) / x.length);
    expect(k).toBeGreaterThan(2);
    expect(Math.max(...x.map(Math.abs))).toBeLessThanOrEqual(PEAK_LIMIT + 1e-6);
    expect(rms).toBeLessThanOrEqual(TARGET_RMS + 1e-3);
  });
  it('übersteuert Spitzen nie und lässt Stille in Ruhe', () => {
    const spiky = Float32Array.from({ length: 1000 }, (_, i) => (i === 500 ? 0.9 : 0.001));
    normalizeSpeech(spiky);
    expect(Math.max(...spiky)).toBeLessThanOrEqual(PEAK_LIMIT + 1e-6);
    expect(normalizeSpeech(new Float32Array(100))).toBe(1);
  });
});
