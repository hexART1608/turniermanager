// Zahlen als deutsche Wörter („Runde 12“ → „Runde zwölf“). Supertonic liest Ziffern nicht
// zuverlässig vor (eigene Textaufbereitung fehlt), Piper/espeak-ng schon.

const ONES = ['null', 'eins', 'zwei', 'drei', 'vier', 'fünf', 'sechs', 'sieben', 'acht', 'neun', 'zehn',
  'elf', 'zwölf', 'dreizehn', 'vierzehn', 'fünfzehn', 'sechzehn', 'siebzehn', 'achtzehn', 'neunzehn'];
const TENS = ['', '', 'zwanzig', 'dreißig', 'vierzig', 'fünfzig', 'sechzig', 'siebzig', 'achtzig', 'neunzig'];

/** 0–999 999 als Wort, sonst Ziffern */
export function numberWord(n: number): string {
  if (!Number.isInteger(n) || n < 0 || n > 999_999) return String(n);
  if (n < 20) return ONES[n]!;
  if (n < 100) {
    const one = n % 10, ten = TENS[Math.floor(n / 10)]!;
    return one ? `${one === 1 ? 'ein' : ONES[one]}und${ten}` : ten;
  }
  if (n < 1000) {
    const h = Math.floor(n / 100), rest = n % 100;
    return `${h === 1 ? 'ein' : ONES[h]}hundert${rest ? numberWord(rest) : ''}`;
  }
  const k = Math.floor(n / 1000), rest = n % 1000;
  return `${k === 1 ? 'ein' : numberWord(k)}tausend${rest ? numberWord(rest) : ''}`;
}

/** ersetzt alle ganzen Zahlen im Text durch Wörter */
export const spellNumbers = (text: string) => text.replace(/\d+/g, d => numberWord(Number(d)));
