// Text as searches compare it: accents, case, curly punctuation and runs of
// whitespace don't matter, so don't finds don’t and cafe finds café.
const PUNCTUATION: Record<string, string> = {
  '‘': "'", '’': "'", '‚': "'", '‛': "'", 'ʼ': "'", '“': '"', '”': '"', '„': '"', '‟': '"',
  '‐': '-', '‑': '-', '‒': '-', '–': '-', '—': '-', '−': '-',
}

export function foldCharacters(value: string): string {
  // Plain text, by far the most common, skips normalization.
  if (!/[^\u0000-\u007f]/.test(value)) return value.toLowerCase()
  return value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[‘’‚‛ʼ“”„‟‐‑‒–—−]/g, (mark) => PUNCTUATION[mark]!).toLowerCase().replace(/[\u0300-\u036f]/g, '')
}

export function foldSearchText(value: string): string {
  // Lowercase ASCII with single spaces already has the searched form.
  if (!/[A-Z]|[^\x00-\x7f]|[^\S ]|  /.test(value)) return value
  return foldCharacters(value).replace(/\s+/g, ' ')
}
