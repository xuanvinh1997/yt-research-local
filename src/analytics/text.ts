export const MULTILINGUAL_STOPWORDS = new Set([
  // English
  'the', 'a', 'an', 'and', 'or', 'but', 'in', 'on', 'at', 'to', 'for', 'of', 'with', 'by',
  'from', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'have', 'has', 'had', 'do',
  'does', 'did', 'will', 'would', 'could', 'should', 'can', 'may', 'might', 'this', 'that',
  'these', 'those', 'it', 'its', 'you', 'your', 'we', 'our', 'they', 'their', 'my', 'me',
  'i', 'he', 'she', 'him', 'her', 'how', 'why', 'what', 'when', 'where', 'who', 'which',
  'not', 'no', 'yes', 'all', 'any', 'more', 'most', 'very', 'just', 'only', 'also', 'than',
  'then', 'now', 'here', 'there', 'about', 'into', 'over', 'after', 'before', 'out', 'up',
  'down', 'get', 'got', 'make', 'made', 'one', 'two', 'three', 'new', 'best', 'top', 'every',
  'really', 'actually', 'need', 'want', 'use', 'using', 'like', 'know', 'way', 'ways', 'time',
  'day', 'days', 'year', 'years', 'video', 'videos', 'youtube', 'channel', 'part', 'full',
  'vs', 'step', 'guide', 'beginner', 'beginners', 'ultimate', 'minutes', 'hours',
  // Vietnamese
  'và', 'của', 'cho', 'với', 'là', 'các', 'những', 'một', 'này', 'để', 'trong', 'không',
  'có', 'được', 'từ', 'khi', 'cách', 'làm', 'hướng', 'dẫn', 'người', 'mới', 'bắt', 'đầu',
  'rất', 'quá', 'hay', 'cảm', 'ơn', 'anh', 'em', 'bạn', 'mình', 'thì', 'mà', 'như', 'về',
  // Spanish
  'el', 'la', 'los', 'las', 'un', 'una', 'unos', 'unas', 'de', 'del', 'al', 'y', 'o',
  'en', 'por', 'para', 'con', 'sin', 'sobre', 'entre', 'que', 'qué', 'como', 'cómo',
  'es', 'son', 'fue', 'ser', 'estar', 'está', 'más', 'muy', 'pero', 'su', 'sus', 'mi',
  'tu', 'te', 'se', 'lo', 'le', 'les', 'nos', 'este', 'esta', 'estos', 'estas', 'todo',
  // Portuguese
  'o', 'a', 'os', 'as', 'um', 'uma', 'uns', 'umas', 'do', 'da', 'dos', 'das', 'no', 'na',
  'nos', 'nas', 'em', 'e', 'ou', 'com', 'sem', 'não', 'nao', 'mais', 'muito', 'voce',
  'você', 'seu', 'sua', 'seus', 'suas', 'isso', 'isto', 'esse', 'essa', 'são', 'está',
  // French
  'le', 'les', 'des', 'du', 'une', 'et', 'ou', 'mais', 'dans', 'pour', 'par', 'sur',
  'avec', 'sans', 'plus', 'très', 'est', 'sont', 'pas', 'qui', 'quoi', 'comment', 'pourquoi',
  // German
  'der', 'die', 'das', 'den', 'dem', 'ein', 'eine', 'und', 'oder', 'aber', 'mit', 'ohne',
  'für', 'von', 'zu', 'im', 'in', 'auf', 'ist', 'sind', 'wie', 'was', 'warum', 'nicht',
  // Italian
  'il', 'lo', 'gli', 'di', 'che', 'per', 'con', 'non', 'più', 'come', 'perché', 'della',
  // Indonesian
  'dan', 'yang', 'di', 'ke', 'dari', 'untuk', 'dengan', 'ini', 'itu', 'tidak', 'adalah', 'cara',
  // Turkish
  've', 'bir', 'bu', 'için', 'ile', 'ama', 'çok', 'daha', 'nasıl', 'neden', 'var', 'yok',
  // Polish
  'i', 'w', 'z', 'na', 'do', 'nie', 'jest', 'się', 'jak', 'dla', 'oraz', 'czy', 'że',
]);

export function normalizeText(input: string): string {
  return input
    .normalize('NFC')
    .replace(/[\u2018\u2019\u2032]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u00A0/g, ' ');
}

export function foldDiacritics(input: string): string {
  return normalizeText(input)
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .normalize('NFC');
}

const UNSPACED_SCRIPT_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\u0e00-\u0e7f\u0e80-\u0eff\u1780-\u17ff]/;
const TECH_TOKEN_RE = /(?<=^|[\s([{"'.,:;!?-])(?:\.net|c\+\+|c#|f#|node\.js|next\.js|vue\.js|nuxt\.js)(?=$|[\s?!.,:;)\]}"'-])/gi;

function segmentUnspaced(text: string): string[] {
  try {
    if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
      const segmenter = new Intl.Segmenter(undefined, { granularity: 'word' });
      const out: string[] = [];
      for (const part of segmenter.segment(text)) {
        if (part.isWordLike) {
          out.push(part.segment.toLowerCase());
        }
      }
      return out;
    }
  } catch {
    // Fallback below
  }
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\s-]+/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

export interface TokenizeOptions {
  minLength?: number;
  removeStopwords?: boolean;
  keepNumbers?: boolean;
}

export function tokenizeUnicode(input: string, options: TokenizeOptions = {}): string[] {
  const minLength = options.minLength ?? 2;
  const removeStopwords = options.removeStopwords ?? false;
  const keepNumbers = options.keepNumbers ?? false;

  const normalized = normalizeText(input);
  const preservedTech: string[] = [];
  const withPlaceholders = normalized.replace(TECH_TOKEN_RE, (m) => {
    preservedTech.push(m.toLowerCase());
    return ` `;
  });

  let rawTokens: string[];
  if (UNSPACED_SCRIPT_RE.test(withPlaceholders)) {
    rawTokens = segmentUnspaced(withPlaceholders);
  } else {
    rawTokens = withPlaceholders
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}\s-]+/gu, ' ')
      .split(/\s+/)
      .map((w) => w.replace(/^-+|-+$/g, ''))
      .filter(Boolean);
  }

  const all = [...rawTokens, ...preservedTech];
  return all.filter((w) => {
    const isTech = preservedTech.includes(w);
    if (!isTech && w.length < minLength) return false;
    if (!keepNumbers && /^\p{N}+$/u.test(w)) return false;
    if (removeStopwords && MULTILINGUAL_STOPWORDS.has(w)) return false;
    return true;
  });
}

export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}
