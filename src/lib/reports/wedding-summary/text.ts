/**
 * The standard PDF fonts only cover WinAnsi (roughly Latin-1). Anything outside it is
 * drawn as garbage by react-pdf and throws in pdf-lib, so text is reduced to that range
 * first: accents that do not fit are dropped from their letter, emoji are removed.
 */

const WIN_ANSI_EXTRAS = '€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ';

const REPLACEMENTS: Record<string, string> = {
  ł: 'l', Ł: 'L', đ: 'd', Đ: 'D', ı: 'i', ħ: 'h', Ħ: 'H',
  '→': '->', '←': '<-', '✓': '-', '✔': '-', '−': '-', '‐': '-', '‑': '-',
  '\u202f': ' ', '\u2009': ' ', '\u2007': ' ',
};

function fitsWinAnsi(char: string): boolean {
  const code = char.codePointAt(0)!;
  return (
    char === '\n' ||
    (code >= 0x20 && code <= 0x7e) ||
    (code >= 0xa0 && code <= 0xff) ||
    WIN_ANSI_EXTRAS.includes(char)
  );
}

export function pdfText(value: unknown, maxLength = 5000): string {
  if (value === null || value === undefined) return '';
  let result = '';
  for (const char of String(value).replace(/\r\n?/g, '\n').replace(/\t/g, ' ').normalize('NFC')) {
    if (fitsWinAnsi(char)) result += char;
    else if (REPLACEMENTS[char]) result += REPLACEMENTS[char];
    else result += Array.from(char.normalize('NFD')).filter(fitsWinAnsi).join('');
  }
  result = result.trim();
  return result.length > maxLength ? `${result.slice(0, maxLength - 1)}…` : result;
}
