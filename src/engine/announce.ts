// Text für die Sprachansage einer Runde, in mehreren Stilen. Reine Funktionen, damit sie sich testen lassen.
import { sittingOut } from './ranking';
import type { Match, Tournament } from './types';

/** Kurze Klänge vor bzw. nach der Ansage (erzeugt in sound.ts) */
export type Jingle = 'gong' | 'bahnhof' | 'fanfare' | 'jubel';
export type StyleId = 'klassisch' | 'stadion' | 'boxring' | 'flughafen' | 'bahnhof' | 'arena';
export type StyleChoice = StyleId | 'zufall';

/** text kann Ausdrucks-Marken wie <laugh> oder <sigh> enthalten (siehe forEngine in voice/pack.ts) */
export interface Announcement { text: string; intro?: Jingle; outro?: Jingle }
export interface Field { court: number; a: readonly string[]; b: readonly string[] }

export const STYLES: readonly { id: StyleId; label: string }[] = [
  { id: 'klassisch', label: 'Klassisch' },
  { id: 'stadion', label: 'Stadionsprecher' },
  { id: 'boxring', label: 'Boxkampf' },
  { id: 'flughafen', label: 'Flughafen' },
  { id: 'bahnhof', label: 'Bahnhof' },
  { id: 'arena', label: 'Gladiatoren' },
];

export function isStyleChoice(v: unknown): v is StyleChoice {
  return v === 'zufall' || STYLES.some(s => s.id === v);
}

const list = (names: readonly string[]) =>
  names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} und ${names[names.length - 1]}`;

/** wählt aus einer Liste, wechselt mit der Runde (gleiche Runde → gleicher Spruch, wichtig fürs Vorbereiten) */
const pick = <T>(items: readonly T[], no: number, salt = 0): T => items[(no * 7 + salt * 3) % items.length]!;

/** Reihenfolge für „Zufall“: wirkt gemischt, kein Stil zweimal hintereinander, alle kommen dran */
const SHUFFLED: readonly StyleId[] = ['boxring', 'flughafen', 'stadion', 'bahnhof', 'arena'];

/** Stil für „Zufall“: wechselt von Runde zu Runde, ohne Klassisch */
export function resolveStyle(choice: StyleChoice, no: number): StyleId {
  if (choice !== 'zufall') return choice;
  return SHUFFLED[(Math.max(1, no) - 1) % SHUFFLED.length]!;
}

const singular = (n: number, one: string, many: string) => (n === 1 ? one : many);

type Builder = (no: number, fields: readonly Field[], rest: readonly string[]) => Announcement;

const BUILDERS: Record<StyleId, Builder> = {
  klassisch: (no, fields, rest) => ({
    text: [
      `Runde ${no}.`,
      ...fields.map(f => `Feld ${f.court}: ${list(f.a)} gegen ${list(f.b)}.`),
      ...(rest.length ? [`Pause ${singular(rest.length, 'hat', 'haben')} ${list(rest)}.`] : []),
    ].join(' '),
  }),

  stadion: (no, fields, rest) => ({
    intro: 'fanfare',
    outro: 'jubel',
    text: [
      pick(['Meine Damen und Herren, liebe Sportsfreunde!', 'Hallo Sporthalle! <laugh> Seid ihr bereit?', 'Und jetzt alle mal herhören!'], no),
      `Hier kommt Runde ${no}!`,
      ...fields.map(f => `Auf Feld ${f.court}: ${list(f.a)}! Und ihre Gegner: ${list(f.b)}!`),
      ...(rest.length ? [pick([
        `Auf der Ersatzbank: ${list(rest)}. Bitte anfeuern!`,
        `Einen Applaus für unsere Fans auf der Tribüne: ${list(rest)}!`,
        `Pause ${singular(rest.length, 'hat', 'haben')} ${list(rest)}. Die Laola-Welle startet bei euch!`,
      ], no, 1)] : []),
      pick(['Viel Erfolg!', 'Möge das bessere Team gewinnen!', 'Auf geht’s!'], no, 2),
    ].join(' '),
  }),

  boxring: (no, fields, rest) => ({
    intro: 'gong',
    outro: 'jubel',
    text: [
      `Meine Damen und Herren! Willkommen zu Runde ${no}!`,
      ...fields.map(f => `Feld ${f.court}! In der roten Ecke: ${list(f.a)}! In der blauen Ecke: ${list(f.b)}!`),
      ...(rest.length ? [pick([
        `Am Ring sitzen und Handtücher halten: ${list(rest)}.`,
        `Ringrichter ${singular(rest.length, 'ist', 'sind')} heute: ${list(rest)}.`,
      ], no, 1)] : []),
      'Ring frei!',
    ].join(' '),
  }),

  flughafen: (no, fields, rest) => ({
    intro: 'gong',
    text: [
      `Achtung, eine Durchsage. Runde ${no} ist jetzt zum Einsteigen bereit.`,
      ...fields.map(f => `Die Passagiere ${list([...f.a, ...f.b])} werden gebeten, sich umgehend zu Feld ${f.court} zu begeben.`),
      ...(rest.length ? [pick([
        `Für ${list(rest)}: Ihr Flug hat leider Verspätung.`,
        `${list(rest)}: Sie stehen auf der Warteliste. Bitte halten Sie sich in der Lounge auf.`,
      ], no, 1)] : []),
      'Wir wünschen einen angenehmen Flug.',
    ].join(' '),
  }),

  bahnhof: (no, fields, rest) => ({
    intro: 'bahnhof',
    text: [
      `Runde ${no}.`,
      ...fields.map(f => `Auf Feld ${f.court} fährt ein: ${list(f.a)} gegen ${list(f.b)}.`),
      'Bitte Vorsicht bei der Einfahrt.',
      ...(rest.length ? [pick([
        `<sigh> ${list(rest)}: Ihr Anschluss fällt heute leider aus.`,
        `Für ${list(rest)} verzögert sich die Weiterfahrt um etwa eine Runde. Grund dafür ist eine Pause im Betriebsablauf.`,
        `${list(rest)}: Bitte nicht einsteigen, dieser Zug endet hier.`,
      ], no, 1)] : []),
    ].join(' '),
  }),

  arena: (no, fields, rest) => ({
    intro: 'fanfare',
    outro: 'jubel',
    text: [
      `Ave! Die Spiele von Runde ${no} beginnen!`,
      ...fields.map(f => `In die Arena auf Feld ${f.court} treten: ${list(f.a)}. Ihnen gegenüber: ${list(f.b)}.`),
      ...(rest.length ? [pick([
        `Auf der Tribüne bleiben ${list(rest)} und reichen Weintrauben.`,
        `<laugh> Der Kaiser gewährt ${list(rest)} eine Pause.`,
      ], no, 1)] : []),
      'Kämpft tapfer!',
    ].join(' '),
  }),
};

/** Ansage aus fertigen Namen (auch für die Testansage in den Einstellungen) */
export function compose(style: StyleChoice, no: number, fields: readonly Field[], rest: readonly string[] = []): Announcement {
  return BUILDERS[resolveStyle(style, no)](no, fields, rest);
}

function names(t: Tournament, ids: readonly number[]): string[] {
  return ids.map(id => t.players.find(p => p.id === id)?.name ?? 'Unbekannt');
}

/** „Runde 3. Feld 1: Anne und Finn gegen Jonas und David. … Pause haben Sophie und Ben.“ */
export function announcement(t: Tournament, matches: readonly Match[], no: number, opts: { pause: boolean; style?: StyleChoice }): Announcement {
  const fields = matches.map(m => ({ court: m.court, a: names(t, m.teamA), b: names(t, m.teamB) }));
  const rest = opts.pause ? sittingOut(t, { matches: [...matches] }).map(p => p.name) : [];
  return compose(opts.style ?? 'klassisch', no, fields, rest);
}
