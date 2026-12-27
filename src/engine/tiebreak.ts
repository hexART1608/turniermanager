// Entscheidungsspiele (Stechen): Sie ordnen nur die Gleichplatzierten untereinander und
// zählen nicht als normale Siege.

import { type TieMatch } from './types';

export interface TieGroup {
  ids: number[];
  /** Durchgang, in dem dieses Grüppchen als Nächstes spielt */
  stage: number;
  /** angesetzte Spiele warten noch auf ein Ergebnis */
  pending: boolean;
}

/** Zählt für diese Spieler, wenn auf beiden Seiten jemand von ihnen steht. */
const relevant = (m: TieMatch, set: Set<number>) => m.teamA.some(id => set.has(id)) && m.teamB.some(id => set.has(id));

/**
 * Ordnet Gleichplatzierte nach ihren Entscheidungsspielen: mehr Siege, dann weniger Niederlagen,
 * dann der direkte Vergleich, dann der nächste Durchgang. Gewertet wird ein Durchgang erst, wenn alle
 * gespielt haben und kein Ergebnis fehlt. `settled`: der Durchgang ist für die größere Gruppe schon gewertet.
 */
export function resolveTie(ids: number[], matches: readonly TieMatch[], stage = 1, settled = false): TieGroup[] {
  if (ids.length < 2) return [{ ids, stage, pending: false }];
  const set = new Set(ids);
  const rel = matches.filter(m => m.stage >= stage && relevant(m, set));
  const cur = rel.filter(m => m.stage === stage);
  if (!cur.length && rel.length) return resolveTie(ids, matches, Math.min(...rel.map(m => m.stage)));
  const pending = cur.some(m => !m.winner);
  const all = ids.every(id => cur.some(m => m.teamA.includes(id) || m.teamB.includes(id)));
  if (pending || !all) return settled ? resolveTie(ids, matches, stage + 1) : [{ ids, stage, pending }];

  const table = new Map(ids.map(id => [id, { wins: 0, losses: 0 }]));
  for (const m of cur) for (const side of ['A', 'B'] as const) for (const id of side === 'A' ? m.teamA : m.teamB) {
    const row = table.get(id);
    if (row) row[m.winner === side ? 'wins' : 'losses']++;
  }
  const buckets = new Map<string, number[]>();
  const sorted = [...ids].sort((a, b) => table.get(b)!.wins - table.get(a)!.wins || table.get(a)!.losses - table.get(b)!.losses);
  for (const id of sorted) {
    const key = `${table.get(id)!.wins}-${table.get(id)!.losses}`;
    buckets.set(key, [...(buckets.get(key) ?? []), id]);
  }
  if (buckets.size === 1) return resolveTie(ids, matches, stage + 1);
  return [...buckets.values()].flatMap(b => resolveTie(b, matches, stage, true));
}
