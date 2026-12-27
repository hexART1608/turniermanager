// Alle Änderungen am Turnier als reine Funktionen: Sie bekommen einen Stand und liefern einen
// neuen (der alte bleibt unverändert, das macht Rückgängig trivial). Unzulässiges wird mit
// einer deutschen Meldung als ActionError abgelehnt.

import {
  type Match,
  type Player,
  type Pool,
  type Settings,
  type Side,
  type Tournament,
  LIMITS,
  LOCKED_SETTINGS,
  matchPlayers,
  newTournament,
  teamSize,
  usesFixedTeams,
  usesPools,
} from './types';
import { type Rng, catchUpOffset, checkStart, completeFixedTeams, generateMatches, matchesPerRound } from './pairing';
import { openTies, sittingOut } from './ranking';
import { resolveTie } from './tiebreak';
import { buildRibbonPlan, openPairCount } from './ribbon';

export class ActionError extends Error {}

const fail = (msg: string): never => { throw new ActionError(msg); };

function clone(t: Tournament): Tournament {
  return structuredClone(t);
}

export function cleanName(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim().slice(0, LIMITS.nameMax);
}

function assertUniqueName(t: Tournament, name: string, exceptId?: number) {
  const key = name.toLocaleLowerCase('de');
  if (t.players.some(p => p.id !== exceptId && p.name.toLocaleLowerCase('de') === key)) {
    fail(`„${name}“ gibt es schon. Bitte den Namen unterscheidbar machen (z. B. „${name} B.“).`);
  }
}

function findPlayer(t: Tournament, id: number): Player {
  return t.players.find(p => p.id === id) ?? fail('Spieler nicht gefunden.');
}

function isScheduled(t: Tournament, id: number): boolean {
  return t.rounds.some(r => r.matches.some(m => matchPlayers(m).includes(id)));
}

// ---------- Einstellungen ----------

export function updateSettings(t: Tournament, patch: Partial<Settings>): Tournament {
  const next = clone(t);
  if (t.phase !== 'setup') {
    for (const key of LOCKED_SETTINGS) {
      if (key in patch && JSON.stringify(patch[key]) !== JSON.stringify(t.settings[key])) {
        fail('Das Turnierformat ist seit dem Start festgelegt und kann nicht mehr geändert werden.');
      }
    }
  }
  const s = { ...next.settings, ...patch };
  s.name = cleanName(s.name) || 'Turnier';
  s.courts = clampInt(s.courts, LIMITS.courtsMin, LIMITS.courtsMax);
  s.plannedRounds = clampInt(s.plannedRounds, LIMITS.roundsMin, LIMITS.roundsMax);
  s.poolLabels = [cleanName(s.poolLabels[0]) || 'Topf 1', cleanName(s.poolLabels[1]) || 'Topf 2'];
  next.settings = s;
  const endChanged = s.roundMode !== t.settings.roundMode || (s.roundMode === 'fixed' && s.plannedRounds !== t.settings.plannedRounds);
  if (next.phase !== 'running' || next.plan === null || !endChanged) return next;
  // Rundenziel im laufenden Schleifchenturnier geändert: Spielplan anpassen, Handänderungen bleiben
  if (s.roundMode === 'fixed') s.plannedRounds = Math.max(s.plannedRounds, Math.min(LIMITS.roundsMax, next.rounds.length + 1));
  const edited = next.planEdited || !!next.draft?.edited;
  const rebuilt = rebuildPlan(next, Math.random, edited ? upcomingOf(next) : []);
  if (edited) {
    rebuilt.planEdited = true;
    if (rebuilt.draft) rebuilt.draft.edited = true;
  }
  return rebuilt;
}

export function clampInt(v: number, min: number, max: number): number {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
}

// ---------- Spieler ----------

export function addPlayer(t: Tournament, rawName: string, pool: Pool, rng: Rng = Math.random): Tournament {
  const name = cleanName(rawName);
  if (!name) fail('Bitte einen Namen eingeben.');
  assertUniqueName(t, name);
  const next = clone(t);
  const player: Player = { id: next.nextPlayerId++, name, pool: usesPools(t.settings) ? pool : 1, active: true, fairnessOffset: 0 };
  next.players.push(player);
  if (next.phase !== 'setup') {
    player.fairnessOffset = catchUpOffset(next, player);
    if (usesFixedTeams(next.settings)) next.fixedTeams = completeFixedTeams(next.players, next.fixedTeams);
    return refreshDraft(next, rng);
  }
  return next;
}

/** Mehrere Namen auf einmal (eingefügte Liste, eine Zeile oder Komma je Name). */
export function addPlayers(t: Tournament, raw: string, pool: Pool, rng: Rng = Math.random): { t: Tournament; added: number; skipped: string[] } {
  const names = raw.split(/[\n,;\t]+/).map(cleanName).filter(Boolean);
  let cur = t;
  let added = 0;
  const skipped: string[] = [];
  for (const n of names) {
    try { cur = addPlayer(cur, n, pool, rng); added++; } catch (e) {
      if (e instanceof ActionError) skipped.push(n); else throw e;
    }
  }
  return { t: cur, added, skipped };
}

export function removePlayer(t: Tournament, id: number, rng: Rng = Math.random): Tournament {
  findPlayer(t, id);
  if (isScheduled(t, id)) fail('Wer schon gespielt hat, kann nicht gelöscht werden – bitte stattdessen auf „Pause“ setzen.');
  const next = clone(t);
  next.players = next.players.filter(p => p.id !== id);
  next.fixedTeams = next.fixedTeams.filter(team => !team.includes(id));
  if (next.phase !== 'setup') {
    if (usesFixedTeams(next.settings)) next.fixedTeams = completeFixedTeams(next.players, next.fixedTeams);
    resetEdits(next, id);
    return refreshDraft(next, rng);
  }
  return next;
}

export function renamePlayer(t: Tournament, id: number, rawName: string): Tournament {
  const name = cleanName(rawName);
  if (!name) fail('Der Name darf nicht leer sein.');
  assertUniqueName(t, name, id);
  const next = clone(t);
  findPlayer(next, id).name = name;
  return next;
}

export function setPool(t: Tournament, id: number, pool: Pool, rng: Rng = Math.random): Tournament {
  const next = clone(t);
  const p = findPlayer(next, id);
  if (p.pool === pool) return t;
  p.pool = pool;
  if (next.phase !== 'setup') {
    p.fairnessOffset = catchUpOffset(next, p);
    return refreshDraft(next, rng);
  }
  return next;
}

/** Reihenfolge ändern (bestimmt im Setup die festen Teams: 1+2, 3+4 …). */
export function movePlayer(t: Tournament, id: number, delta: number): Tournament {
  if (t.phase !== 'setup') fail('Die Reihenfolge ist nur vor dem Start änderbar.');
  const next = clone(t);
  const i = next.players.findIndex(p => p.id === id);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= next.players.length) return t;
  const [p] = next.players.splice(i, 1);
  next.players.splice(j, 0, p!);
  return next;
}

export function setActive(t: Tournament, id: number, active: boolean, rng: Rng = Math.random): Tournament {
  const next = clone(t);
  const p = findPlayer(next, id);
  if (p.active === active) return t;
  p.active = active;
  if (next.phase === 'setup') return next;
  if (active) p.fairnessOffset = catchUpOffset(next, p);
  resetEdits(next, id);
  return refreshDraft(next, rng);
}

/** Steht der Spieler in einer Auslosung, die von Hand geändert wurde, wird sie neu berechnet. */
function resetEdits(t: Tournament, id: number) {
  if (t.draft && t.draft.matches.some(m => matchPlayers(m).includes(id))) t.draft.edited = false;
  if (t.plan?.some(r => r.some(m => matchPlayers(m).includes(id)))) t.planEdited = false;
}

// ---------- Ablauf ----------

/** Schleifchenturnier: Rundenzahl, bis jeder aus Topf 1 mit jedem aus Topf 2 gespielt hat (hängt von Spielern und Feldern ab). */
export function ribbonRounds(t: Tournament): number {
  const n = buildRibbonPlan({ ...t, rounds: [] }, () => 0.5).length;
  return clampInt(n, LIMITS.roundsMin, LIMITS.roundsMax);
}

const isRibbon = (t: Tournament) => t.settings.ribbon && usesPools(t.settings);

/**
 * Die noch offenen Runden passend zum Rundenziel: bis jeder mit jedem gespielt hat (auto), genau bis
 * zur gewünschten Zahl (fixed) oder immer mindestens eine weitere (endless). `keep` bleibt vorne stehen.
 */
function upcomingRounds(t: Tournament, rng: Rng, keep: Match[][]): Match[][] {
  const { roundMode, plannedRounds } = t.settings;
  const after = (list: Match[][]) => ({ ...t, rounds: [...t.rounds, ...list.map((matches, i) => ({ no: t.rounds.length + i + 1, matches, calledAt: 0 }))] });
  if (roundMode === 'auto') return [...keep, ...buildRibbonPlan(after(keep), rng)];
  const wanted = roundMode === 'fixed' ? plannedRounds - t.rounds.length : 1;
  const out = [...keep];
  // Durchgang für Durchgang anhängen, bis genug Runden da sind
  while (out.length < wanted) {
    const cycle = buildRibbonPlan(after(out), rng, true);
    if (!cycle.length) break;
    out.push(...cycle);
  }
  return roundMode === 'fixed' ? out.slice(0, Math.max(0, wanted)) : out;
}

/** Spielplan neu berechnen: erste Runde wird der Entwurf, der Rest der Plan. Danach passt die Rundenzahl. */
function rebuildPlan(t: Tournament, rng: Rng, keep: Match[][] = []): Tournament {
  const rounds = upcomingRounds(t, rng, keep);
  const first = rounds.shift();
  const next = { ...t, draft: first ? { matches: first, edited: false } : null, plan: rounds, planEdited: false };
  return syncPlanned(next);
}

function syncPlanned(t: Tournament): Tournament {
  // nur bei „auto“ folgt die Zahl dem Plan, sonst gibt sie ihn vor
  if (t.plan === null || t.settings.roundMode !== 'auto') return t;
  const n = t.rounds.length + (t.draft ? 1 : 0) + t.plan.length;
  t.settings = { ...t.settings, plannedRounds: clampInt(n, LIMITS.roundsMin, LIMITS.roundsMax) };
  return t;
}

/** Der Spielplan ist ganz gespielt: keine Runde mehr offen. */
export function planDone(t: Tournament): boolean {
  return t.plan !== null && t.draft === null;
}

/** Schleifchenturnier: Sind in der letzten Runde alle Ergebnisse da, endet das Turnier von selbst. */
function maybeFinish(t: Tournament): Tournament {
  if (t.phase !== 'running' || !planDone(t)) return t;
  const last = t.rounds[t.rounds.length - 1];
  if (!last || last.matches.some(m => !m.winner)) return t;
  return finish(t);
}

export function start(t: Tournament, rng: Rng = Math.random, now = Date.now()): Tournament {
  if (t.phase !== 'setup') fail('Das Turnier läuft bereits.');
  const check = checkStart(t);
  if (check.errors.length) fail(check.errors.join('\n'));
  const next = clone(t);
  next.phase = 'running';
  next.startedAt = now;
  next.rounds = [];
  next.players.forEach(p => { p.fairnessOffset = 0; });
  next.fixedTeams = usesFixedTeams(next.settings) ? completeFixedTeams(next.players.filter(p => p.active), []) : [];
  next.draft = null;
  next.plan = null;
  next.planEdited = false;
  if (isRibbon(next)) return rebuildPlan(next, rng);
  return refreshDraft(next, rng);
}

/** Nächste Runde neu auslosen – automatisch nur, solange niemand sie von Hand geändert hat. */
export function refreshDraft(t: Tournament, rng: Rng = Math.random, force = false): Tournament {
  if (t.phase === 'setup') return t;
  if (t.plan !== null) {
    if ((t.draft?.edited || t.planEdited) && !force) return t;
    return rebuildPlan(t, rng);
  }
  if (t.draft?.edited && !force) return t;
  const next = { ...t };
  next.draft = { matches: generateMatches(next, rng), edited: false };
  return next;
}

export function reroll(t: Tournament, rng: Rng = Math.random): Tournament {
  if (t.phase !== 'running') fail('Das Turnier läuft nicht.');
  const next = refreshDraft(clone(t), rng, true);
  if (!next.draft?.matches.length) fail('Mit den aktiven Spielern ist keine Paarung möglich.');
  return next;
}

export function draftProblems(t: Tournament): string[] {
  if (planDone(t)) return [];
  const d = t.draft;
  if (!d || !d.matches.length) return ['Für die nächste Runde gibt es keine Paarung (zu wenige aktive Spieler?).'];
  const byId = new Map(t.players.map(p => [p.id, p]));
  const paused = d.matches.flatMap(matchPlayers).filter(id => !byId.get(id)?.active).map(id => byId.get(id)?.name ?? '?');
  const dup = doublePlayers(d.matches).map(id => byId.get(id)?.name ?? '?');
  if (dup.length) return [`In der Auslosung stehen Spieler doppelt: ${dup.join(', ')}.`];
  return paused.length ? [`In der Auslosung stehen pausierende Spieler: ${paused.join(', ')}.`] : [];
}

/** Ausgeloste Runde auf die Felder rufen. */
export function callRound(t: Tournament, rng: Rng = Math.random, now = Date.now()): Tournament {
  if (t.phase !== 'running') fail('Das Turnier läuft nicht.');
  if (planDone(t)) fail('Alle Paarungen sind gespielt.');
  const problems = draftProblems(t);
  if (problems.length) fail(problems.join('\n'));
  const next = clone(t);
  next.rounds.push({ no: next.rounds.length + 1, matches: next.draft!.matches, calledAt: now });
  if (next.plan !== null) {
    const upcoming = next.plan.shift();
    next.draft = upcoming ? { matches: upcoming, edited: false } : null;
    // Endlos (oder festes Ziel noch nicht erreicht): nächsten Durchgang auslosen
    if (!next.draft && next.settings.roundMode !== 'auto') return rebuildPlan(next, rng);
    return syncPlanned(next);
  }
  next.draft = null;
  return refreshDraft(next, rng);
}

export function finish(t: Tournament, now = Date.now()): Tournament {
  if (t.phase !== 'running') fail('Das Turnier läuft nicht.');
  const next = clone(t);
  next.phase = 'finished';
  next.finishedAt = now;
  next.tiebreak = null;
  // Gleichstand vorn: erst Entscheidungsspiele anbieten, dann die Siegerehrung
  if (hasTies(next)) next.tiebreak = { open: true, matches: [] };
  return next;
}

// ---------- Entscheidungsspiele ----------

/** Gleichstand auf den Plätzen 1–3, gesamt oder in einem der Töpfe. */
export function hasTies(t: Tournament): boolean {
  return ([undefined, ...(usesPools(t.settings) ? [1, 2] as const : [])]).some(pool => openTies(t, pool).length > 0);
}

function withTiebreak(t: Tournament): Tournament & { tiebreak: NonNullable<Tournament['tiebreak']> } {
  if (t.phase !== 'finished') fail('Entscheidungsspiele gibt es erst nach dem Turnierende.');
  const next = clone(t);
  return { ...next, tiebreak: next.tiebreak ?? { open: true, matches: [] } };
}

export function setTiebreakOpen(t: Tournament, open: boolean): Tournament {
  const next = withTiebreak(t);
  next.tiebreak.open = open;
  return next;
}

/** Jeder gegen jeden im Einzel; schon angesetzte Begegnungen dieses Durchgangs bleiben. */
export function addTieMatches(t: Tournament, ids: number[]): Tournament {
  const next = withTiebreak(t);
  const { matches } = next.tiebreak;
  const [group, ...rest] = resolveTie(ids, matches);
  if (!group || rest.length || ids.length < 2) fail('Hier gibt es keinen Gleichstand mehr.');
  const { stage } = group!;
  ids.forEach((a, i) => ids.slice(i + 1).forEach(b => {
    const met = matches.some(m => m.stage === stage && ((m.teamA.includes(a) && m.teamB.includes(b)) || (m.teamA.includes(b) && m.teamB.includes(a))));
    if (!met) matches.push({ stage, teamA: [a], teamB: [b], winner: null });
  }));
  return next;
}

export function setTieTeams(t: Tournament, idx: number, teamA: number[], teamB: number[]): Tournament {
  const next = withTiebreak(t);
  const m = next.tiebreak.matches[idx] ?? fail('Spiel nicht gefunden.');
  const all = [...teamA, ...teamB];
  all.forEach(id => findPlayer(next, id));
  if (teamA.length !== teamB.length || teamA.length < 1 || teamA.length > 2 || new Set(all).size !== all.length) fail('So passt die Paarung nicht.');
  Object.assign(m, { teamA, teamB, winner: null });
  return next;
}

export function setTieWinner(t: Tournament, idx: number, winner: Side | null): Tournament {
  const next = withTiebreak(t);
  (next.tiebreak.matches[idx] ?? fail('Spiel nicht gefunden.')).winner = winner;
  return next;
}

export function removeTieMatch(t: Tournament, idx: number): Tournament {
  const next = withTiebreak(t);
  if (!next.tiebreak.matches[idx]) fail('Spiel nicht gefunden.');
  next.tiebreak.matches.splice(idx, 1);
  return next;
}

export function resume(t: Tournament, rng: Rng = Math.random): Tournament {
  if (t.phase !== 'finished') return t;
  const next = clone(t);
  next.phase = 'running';
  next.finishedAt = null;
  next.tiebreak = null; // nach weiteren Runden gilt ein anderer Gleichstand
  if (next.plan !== null) {
    // fehlen noch Partnerschaften (z. B. neue Spieler), geht der Plan weiter; sonst wird frei weitergelost
    const moreToPlay = next.settings.roundMode === 'auto' ? openPairCount(next) > 0
      : next.settings.roundMode === 'endless' || next.rounds.length < next.settings.plannedRounds;
    if (moreToPlay) return rebuildPlan(next, rng);
    next.plan = null;
    next.planEdited = false;
    next.draft = null;
  }
  return refreshDraft(next, rng);
}

/** Neues Turnier; auf Wunsch mit denselben Spielern und Einstellungen (z. B. fürs nächste Jahr). */
export function freshTournament(t: Tournament, keepPlayers: boolean, now = Date.now()): Tournament {
  const next = newTournament(now);
  next.settings = { ...structuredClone(t.settings) };
  if (keepPlayers) {
    next.players = t.players.map((p, i) => ({ id: i + 1, name: p.name, pool: p.pool, active: true, fairnessOffset: 0 }));
    next.nextPlayerId = next.players.length + 1;
  }
  return next;
}

// ---------- Ergebnisse ----------

function findMatch(t: Tournament, roundNo: number, idx: number): Match {
  const r = t.rounds.find(r => r.no === roundNo) ?? fail(`Runde ${roundNo} nicht gefunden.`);
  return r.matches[idx] ?? fail('Match nicht gefunden.');
}

export function setWinner(t: Tournament, roundNo: number, idx: number, winner: Side | null): Tournament {
  const next = clone(t);
  const m = findMatch(next, roundNo, idx);
  m.winner = winner;
  if (!winner || (m.score && (m.score[0] > m.score[1] ? 'A' : 'B') !== winner)) m.score = null;
  return maybeFinish(next);
}

export function setScore(t: Tournament, roundNo: number, idx: number, a: number, b: number): Tournament {
  if (!t.settings.scoreTracking) fail('Punkte werden in diesem Turnier nicht erfasst.');
  for (const v of [a, b]) {
    if (!Number.isInteger(v) || v < 0 || v > LIMITS.scoreMax) fail(`Punkte bitte als ganze Zahl von 0 bis ${LIMITS.scoreMax}.`);
  }
  if (a === b) fail('Unentschieden gibt es nicht – bitte den Sieger mit einem Punkt Vorsprung eintragen.');
  const next = clone(t);
  const m = findMatch(next, roundNo, idx);
  m.score = [a, b];
  m.winner = a > b ? 'A' : 'B';
  return maybeFinish(next);
}

// ---------- Paarungen von Hand ändern ----------

export type RoundRef = { kind: 'draft' } | { kind: 'plan'; i: number } | { kind: 'round'; no: number };

function matchesOf(t: Tournament, ref: RoundRef): Match[] {
  if (ref.kind === 'draft') return t.draft?.matches ?? fail('Keine Auslosung vorhanden.');
  if (ref.kind === 'plan') return t.plan?.[ref.i] ?? fail('Runde nicht gefunden.');
  return (t.rounds.find(r => r.no === ref.no) ?? fail(`Runde ${ref.no} nicht gefunden.`)).matches;
}

/**
 * Setzt einen Spieler auf einen Platz. Steht er in derselben Runde schon woanders,
 * tauschen beide die Plätze – so kann niemand doppelt in einer Runde stehen.
 */
export function placePlayer(t: Tournament, ref: RoundRef, idx: number, side: Side, slot: number, playerId: number): Tournament {
  findPlayer(t, playerId);
  const next = clone(t);
  const matches = matchesOf(next, ref);
  const m = matches[idx] ?? fail('Match nicht gefunden.');
  const team = side === 'A' ? m.teamA : m.teamB;
  if (slot < 0 || slot >= team.length) fail('Ungültiger Platz.');
  const current = team[slot]!;
  if (current === playerId) return t;
  for (const other of matches) {
    for (const ot of [other.teamA, other.teamB]) {
      const j = ot.indexOf(playerId);
      if (j >= 0) ot[j] = current;
    }
  }
  team[slot] = playerId;
  markEdited(next, ref);
  return next;
}

function markEdited(t: Tournament, ref: RoundRef) {
  if (ref.kind === 'draft') t.draft!.edited = true;
  else if (ref.kind === 'plan') t.planEdited = true;
}

export function removeMatch(t: Tournament, ref: RoundRef, idx: number): Tournament {
  const next = clone(t);
  const matches = matchesOf(next, ref);
  if (!matches[idx]) fail('Match nicht gefunden.');
  matches.splice(idx, 1);
  if (ref.kind === 'plan' && matches.length === 0) next.plan!.splice(ref.i, 1);
  markEdited(next, ref);
  if (ref.kind === 'round' && matches.length === 0) return deleteRound(next, ref.no);
  return syncPlanned(next);
}

export type MatchPos = { round: number; idx: number };

/** Alle noch nicht gestarteten Runden in Reihenfolge: zuerst die Auslosung, dann der Spielplan. */
function upcomingOf(t: Tournament): Match[][] {
  return [...(t.draft ? [t.draft.matches] : []), ...(t.plan ?? [])];
}

/**
 * Verschiebt ein kommendes Match (Positionen zählen über alle noch nicht gestarteten Runden).
 * „swap“: beide Matches tauschen die Plätze. „insert“: das Match wird an der Zielposition
 * eingefügt, alle dazwischen rutschen nach hinten (bzw. vor). Rundengrößen und Feldnummern
 * der Plätze bleiben erhalten.
 */
export function moveMatch(t: Tournament, from: MatchPos, to: MatchPos, mode: 'swap' | 'insert'): Tournament {
  if (t.phase !== 'running') fail('Das Turnier läuft nicht.');
  const next = clone(t);
  const rounds = upcomingOf(next);
  const slots = rounds.flatMap((r, ri) => r.map(m => ({ ri, court: m.court })));
  const flat = rounds.flat();
  const at = (p: MatchPos) => {
    if (!rounds[p.round]?.[p.idx]) fail('Match nicht gefunden.');
    return rounds.slice(0, p.round).reduce((n, r) => n + r.length, 0) + p.idx;
  };
  const a = at(from), b = at(to);
  if (a === b) return t;
  if (mode === 'swap') [flat[a], flat[b]] = [flat[b]!, flat[a]!];
  else { const [m] = flat.splice(a, 1); flat.splice(b, 0, m!); }
  const out: Match[][] = rounds.map(() => []);
  flat.forEach((m, i) => out[slots[i]!.ri]!.push({ ...m, court: slots[i]!.court, winner: null, score: null }));
  if (next.draft) { next.draft.matches = out.shift()!; next.draft.edited = true; }
  if (next.plan) { next.plan = out; next.planEdited = true; }
  return next;
}

/** Spieler, die in einer Runde mehr als einmal eingesetzt sind. */
export function doublePlayers(matches: Match[]): number[] {
  const seen = new Set<number>(), dup = new Set<number>();
  for (const id of matches.flatMap(matchPlayers)) (seen.has(id) ? dup : seen).add(id);
  return [...dup];
}

/** Zusätzliches Match in der Auslosung aus pausierenden Spielern, falls ein Feld frei ist. */
export function addDraftMatch(t: Tournament): Tournament {
  const d = t.draft ?? fail('Keine Auslosung vorhanden.');
  const used = new Set(d.matches.map(m => m.court));
  const court = Array.from({ length: t.settings.courts }, (_, i) => i + 1).find(c => !used.has(c));
  if (court === undefined) fail('Alle Felder sind schon belegt.');
  const free = sittingOut(t, d).map(p => p.id);
  const n = teamSize(t.settings);
  if (free.length < 2 * n) fail('Es pausieren nicht genug Spieler für ein weiteres Match.');
  const next = clone(t);
  next.draft!.matches.push({ court: court!, teamA: free.slice(0, n), teamB: free.slice(n, 2 * n), winner: null, score: null });
  next.draft!.matches.sort((a, b) => a.court - b.court);
  next.draft!.edited = true;
  return next;
}

export function deleteRound(t: Tournament, no: number): Tournament {
  const next = clone(t);
  if (!next.rounds.some(r => r.no === no)) fail(`Runde ${no} nicht gefunden.`);
  next.rounds = next.rounds.filter(r => r.no !== no);
  next.rounds.forEach((r, i) => { r.no = i + 1; });
  return next;
}

export function freeCourts(t: Tournament): number {
  return t.draft ? t.settings.courts - t.draft.matches.length : 0;
}

export { matchesPerRound };
