import { franc } from 'franc-min';
import type {
  ChannelRecord,
  NicheAnalyzerScores,
  NicheScoreBand,
  RecencyToken,
  VideoRecord,
} from '../types.js';
import { foldDiacritics, normalizeText, tokenizeUnicode } from './text.js';

export function mean(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((sum, v) => sum + v, 0) / values.length;
}

export function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 0) {
    return (sorted[mid - 1] + sorted[mid]) / 2;
  }
  return sorted[mid];
}

export function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = (p / 100) * (sorted.length - 1);
  const lower = Math.floor(index);
  const upper = Math.ceil(index);
  if (lower === upper) return sorted[lower];
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (index - lower);
}

export function stdDev(values: number[]): number {
  if (values.length <= 1) return 0;
  const avg = mean(values);
  const variance = values.reduce((sum, v) => sum + (v - avg) ** 2, 0) / values.length;
  return Math.sqrt(variance);
}

export function variationCoefficient(values: number[]): number | null {
  if (values.length <= 1) return null;
  const avg = mean(values);
  if (avg <= 0) return null;
  return Number((stdDev(values) / avg).toFixed(3));
}

export interface VideoOutlierResult {
  averageViews: number;
  medianViews: number;
  recentMedianViews: number;
  variationCoefficient: number | null;
  positiveOutliersCount: number;
  videos: VideoRecord[];
}

export function computeVideoOutlierStats(videos: VideoRecord[]): VideoOutlierResult {
  const validViews = videos
    .map((v) => v.views)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0);

  if (validViews.length === 0) {
    return {
      averageViews: 0,
      medianViews: 0,
      recentMedianViews: 0,
      variationCoefficient: null,
      positiveOutliersCount: 0,
      videos: videos.map((v) => ({
        ...v,
        averageViewsRatio: null,
        medianViewsRatio: null,
        zScore: null,
        isOutlier: false,
      })),
    };
  }

  const avg = mean(validViews);
  const med = median(validViews);
  const ninetyDaysAgo = Date.now() - 90 * 24 * 60 * 60 * 1000;
  const recentViews = videos
    .filter((v) => {
      if (v.views === null || !Number.isFinite(v.views) || v.views <= 0) return false;
      if (!v.publishedAt) return false;
      const t = Date.parse(v.publishedAt);
      return Number.isFinite(t) && t >= ninetyDaysAgo;
    })
    .map((v) => v.views as number);
  const recentMed = recentViews.length >= 3 ? median(recentViews) : med;

  const sd = stdDev(validViews);
  const cv = variationCoefficient(validViews);

  let positiveOutliersCount = 0;
  const updated = videos.map((v) => {
    if (v.views === null || !Number.isFinite(v.views) || avg <= 0) {
      return {
        ...v,
        averageViewsRatio: null,
        medianViewsRatio: null,
        zScore: null,
        isOutlier: false,
      };
    }
    const ratio = Number((v.views / avg).toFixed(2));
    const medianRatio = med > 0 ? Number((v.views / med).toFixed(2)) : null;
    const zScore = sd > 0 ? Number(((v.views - avg) / sd).toFixed(2)) : 0;
    const isOutlier =
      (ratio >= 1.5 || (medianRatio !== null && medianRatio >= 2.0)) && v.views >= 1000;
    if (isOutlier) positiveOutliersCount++;
    return { ...v, averageViewsRatio: ratio, medianViewsRatio: medianRatio, zScore, isOutlier };
  });

  return {
    averageViews: Math.round(avg),
    medianViews: Math.round(med),
    recentMedianViews: Math.round(recentMed),
    variationCoefficient: cv,
    positiveOutliersCount,
    videos: updated,
  };
}

const ISO3_TO_ISO1: Record<string, string> = {
  eng: 'en', vie: 'vi', spa: 'es', por: 'pt', fra: 'fr', deu: 'de', ita: 'it',
  nld: 'nl', pol: 'pl', tur: 'tr', rus: 'ru', ukr: 'uk', bul: 'bg', ron: 'ro',
  ces: 'cs', slk: 'sk', hun: 'hu', swe: 'sv', nob: 'no', nno: 'no', nor: 'no',
  dan: 'da', fin: 'fi', ell: 'el', heb: 'he', ara: 'ar', fas: 'fa', urd: 'ur',
  hin: 'hi', ben: 'bn', tam: 'ta', mar: 'mr', tha: 'th', ind: 'id', zsm: 'ms',
  tgl: 'tl', jpn: 'ja', kor: 'ko', cmn: 'zh', zho: 'zh', cat: 'ca', sqi: 'sq',
  hrv: 'hr', srp: 'sr', slv: 'sl', lit: 'lt', lav: 'lv', est: 'et',
};

const IGNORED_ISO3 = new Set(['und', 'zxx', 'mul', 'mis']);

// Vietnamese-EXCLUSIVE characters (deliberately EXCLUDES ă/Ă shared with Romanian, ç shared with FR/TR/CA/SQ, á/é/í/ó/ú/à/â/ê/ô/ã/õ shared with ES/PT/FR)
const VI_EXCLUSIVE_RE = /[đơưĐƠƯạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủũứừửữựỳỵỷỹẠẢẤẦẨẪẬẮẰẲẴẶẸẺẼẾỀỂỄỆỈỊỌỎỐỒỔỖỘỚỜỞỠỢỤỦŨỨỪỬỮỰỲỴỶỸ]/;

function countBoundaryPhraseHits(paddedLower: string, phrases: string[]): number {
  let score = 0;
  for (const raw of phrases) {
    const phrase = raw.trim();
    if (!phrase) continue;
    const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`(?<=^|[\\s¿¡([{"'.,:;!?-])${escaped}(?=$|[\\s?!.,:;)\\]}"'-])`, 'gi');
    const matches = paddedLower.match(re);
    if (matches) score += matches.length;
  }
  return score;
}

function detectScriptLanguage(text: string): string | null {
  if (/[\u3040-\u30ff]/.test(text)) return 'ja';
  if (/[\uac00-\ud7af]/.test(text)) return 'ko';
  if (/[\u0e00-\u0e7f]/.test(text)) return 'th';
  if (/[\u0590-\u05ff]/.test(text)) return 'he';
  if (/[\u0370-\u03ff]/.test(text)) return 'el';
  if (/[\u0980-\u09ff]/.test(text)) return 'bn';
  if (/[\u0b80-\u0bff]/.test(text)) return 'ta';
  if (/[\u0900-\u097f]/.test(text)) return 'hi';
  if (/[\u0400-\u04ff]/.test(text)) {
    if (/[іїєґІЇЄҐ]/.test(text)) return 'uk';
    return 'ru';
  }
  if (/[\u0600-\u06ff]/.test(text)) {
    if (/[پچژگک]/.test(text)) return 'fa';
    if (/[ٹڈڑںے]/.test(text)) return 'ur';
    return 'ar';
  }
  if (/[\u4e00-\u9fff]/.test(text)) return 'zh';
  return null;
}

function detectTitleLanguageVote(title: string, country?: string | null): string | null {
  const normalized = normalizeText(title).trim();
  if (!normalized) return null;

  const scriptLang = detectScriptLanguage(normalized);
  if (scriptLang) return scriptLang;

  // Require >=2 VI-exclusive chars on longer titles, or >=1 on short titles with VI words (avoids EN "Phở Guide")
  const viChars = (normalized.match(new RegExp(VI_EXCLUSIVE_RE.source, 'g')) ?? []).length;
  const wordCount = normalized.split(/\s+/).filter(Boolean).length;
  const lower = normalized.toLowerCase();
  const hasViLexeme = countBoundaryPhraseHits(lower, [
    'cách', 'là gì', 'tại sao', 'kiếm tiền', 'hướng dẫn', 'người mới', 'những', 'không', 'được', 'trong', 'cho', 'của', 'với', 'mình',
  ]) > 0;
  if (viChars >= 2 || (viChars >= 1 && (hasViLexeme || wordCount <= 2))) {
    return 'vi';
  }

  // Distinct ES/PT/RO/FR cues
  const esDistinct = (normalized.match(/[ñÑ¿¡]/g) ?? []).length;
  const roDistinct = (normalized.match(/[șțȘȚ]/g) ?? []).length;
  const trDistinct = (normalized.match(/[ğışİĞŞ]/g) ?? []).length;
  const frCue = countBoundaryPhraseHits(lower, ['comment', 'pourquoi', 'avec', 'dans', 'est-ce', 'les', 'des', 'une', 'sur', 'vous', 'nous', 'cette', 'faire']);
  const ptCue =
    (normalized.match(/[ãõÃÕ]/g) ?? []).length * 2 +
    countBoundaryPhraseHits(lower, [
      'você', 'não', 'história', 'entenda', 'dinheiro', 'negócios', 'iniciantes',
      'ganhar dinheiro', 'ganhar', 'bolsa', 'ações', 'imóveis', 'como fazer',
      'por que', 'vídeo', 'saiba', 'isso', 'mais', 'seu', 'sua', 'uma', 'como funciona a',
    ]);
  const esCue =
    esDistinct * 2 +
    countBoundaryPhraseHits(lower, [
      'cómo', 'para qué', 'está', 'también', 'pero', 'guía', 'práctica', 'funciona',
      'dinero', 'negocio', 'negocios', 'historia', 'explicado', 'electricidad', 'sin',
      'por qué', 'principiantes', 'ganar dinero', 'qué es', 'la', 'las', 'los', 'del', 'una', 'el', 'por',
    ]);
  const deCue =
    (normalized.match(/[äöüßÄÖÜ]/g) ?? []).length * 2 +
    countBoundaryPhraseHits(lower, ['wie man', 'warum', 'und', 'die', 'der', 'das', 'für', 'nicht', 'einfach', 'mit']);
  const tlCue = countBoundaryPhraseHits(lower, ['paano', 'kaya ba', 'ang mga', 'sa mga', 'bakit', 'paano mag', 'tagalog']);

  if (roDistinct >= 1) return 'ro';
  if (trDistinct >= 1) return 'tr';

  // Run franc-min when the title has enough length for reliable trigram detection
  if (normalized.length >= 18) {
    const iso3 = franc(normalized, { minLength: 10 });
    if (iso3 && !IGNORED_ISO3.has(iso3)) {
      const mapped = ISO3_TO_ISO1[iso3];
      if (mapped) {
        // Resolve ES/PT ambiguity on short romance titles using strong lexeme cues
        if ((mapped === 'es' || mapped === 'pt') && ptCue > esCue + 1) return 'pt';
        if ((mapped === 'es' || mapped === 'pt') && esCue > ptCue + 1) return 'es';
        // Guard against franc-min misclassifying short English/Vietnamese titles with single loanword
        if (mapped === 'vi' && viChars === 0 && !hasViLexeme) {
          // fall through to cue voting
        } else {
          return mapped;
        }
      }
    }
  }

  // Short-title heuristic fallback
  const hasStrongPt =
    (normalized.match(/[ãõÃÕ]/g) ?? []).length > 0 ||
    countBoundaryPhraseHits(lower, ['você', 'não', 'história', 'entenda', 'dinheiro', 'negócios', 'iniciantes', 'ganhar', 'ações', 'imóveis', 'como fazer', 'vídeo', 'saiba', 'isso', 'bolsa']) > 0;
  const hasStrongEs =
    esDistinct > 0 ||
    countBoundaryPhraseHits(lower, ['cómo', 'para qué', 'está', 'también', 'guía', 'práctica', 'funciona', 'dinero', 'negocio', 'negocios', 'historia', 'explicado', 'electricidad', 'por qué', 'principiantes', 'ganar', 'qué es']) > 0;
  const hasStrongFr = frCue >= 2 || (normalized.includes('ç') && /\b(façade|leçon|français|garçon|reçu|déçu)\b/i.test(normalized));

  const scores: Record<string, number> = {
    tl: tlCue,
    es: hasStrongEs ? esCue : 0,
    pt: hasStrongPt ? ptCue : 0,
    fr: hasStrongFr ? frCue + (normalized.includes('ç') ? 2 : 0) : 0,
    de: deCue >= 2 ? deCue : 0,
  };

  // Explicit Romance cue: "como funciona a " is strongly Portuguese vs "cómo funciona la " Spanish
  if (/\bcomo funciona a\b/i.test(lower) && esDistinct === 0) scores.pt += 3;
  if (/\bc[oó]mo funciona la\b/i.test(lower)) scores.es += 3;

  const ranked = Object.entries(scores)
    .filter(([, sc]) => sc >= 1)
    .sort((a, b) => b[1] - a[1]);

  if (ranked.length > 0) {
    if (ranked.length >= 2 && ranked[0][1] === ranked[1][1]) {
      const c = (country ?? '').trim().toLowerCase();
      if (['brazil', 'brasil', 'br', 'portugal', 'pt'].includes(c) && (ranked[0][0] === 'pt' || ranked[1][0] === 'pt')) {
        return 'pt';
      }
      if (['spain', 'españa', 'es', 'mexico', 'méxico', 'mx', 'argentina', 'colombia', 'chile', 'peru'].includes(c) && (ranked[0][0] === 'es' || ranked[1][0] === 'es')) {
        return 'es';
      }
    }
    return ranked[0][0];
  }

  if (/[a-zA-Z]/.test(normalized)) return 'en';
  return null;
}

export function detectPrimaryLanguage(
  titles: string[],
  audioLanguages: Array<string | null> = [],
  country?: string | null,
): string | null {
  const audioCounts = new Map<string, number>();
  for (const raw of audioLanguages) {
    if (!raw) continue;
    const code = raw.trim().toLowerCase().split(/[-_]/)[0];
    if (!code || code === 'zxx' || code === 'und') continue;
    audioCounts.set(code, (audioCounts.get(code) ?? 0) + 1);
  }
  if (audioCounts.size > 0) {
    return [...audioCounts.entries()].sort((a, b) => b[1] - a[1])[0][0];
  }

  const votes = new Map<string, number>();
  for (const title of titles.slice(0, 30)) {
    const lang = detectTitleLanguageVote(title, country);
    if (!lang) continue;
    votes.set(lang, (votes.get(lang) ?? 0) + 1);
  }

  if (votes.size === 0) return null;

  const ranked = [...votes.entries()].sort((a, b) => b[1] - a[1]);
  if (ranked.length >= 2 && ranked[0][1] === ranked[1][1]) {
    const c = (country ?? '').trim().toLowerCase();
    const tied = new Set([ranked[0][0], ranked[1][0]]);
    if (['brazil', 'brasil', 'br', 'portugal', 'pt'].includes(c) && tied.has('pt')) return 'pt';
    if (['spain', 'españa', 'es', 'mexico', 'méxico', 'mx', 'argentina', 'colombia', 'chile', 'peru'].includes(c) && tied.has('es')) return 'es';
    if (['vietnam', 'việt nam', 'vn'].includes(c) && tied.has('vi')) return 'vi';
    if (['france', 'fr'].includes(c) && tied.has('fr')) return 'fr';
    if (['germany', 'de', 'austria', 'at'].includes(c) && tied.has('de')) return 'de';
  }
  return ranked[0][0];
}

export interface ContentFormatSignals {
  isFaceless: boolean | null;
  madeWithAi: boolean | null;
}

export function detectContentFormatSignals(
  channel: Pick<ChannelRecord, 'title' | 'description'>,
  videos: Pick<VideoRecord, 'title'>[],
): ContentFormatSignals {
  const text = normalizeText(
    `${channel.title} ${channel.description ?? ''} ${videos.slice(0, 25).map((v) => v.title).join(' ')}`,
  ).toLowerCase();

  // Evidence-safe AI production markers (avoids false positives like fashion "runway", "ElevenLabs Review", "AI News")
  const aiStrongRe =
    /(?:made with|created with|generated by|generated with|built with|powered by|using)\s+(?:elevenlabs|midjourney|runway\s*ml|runwayml|heygen|synthesia|invideo\s+ai|suno|udio|kling|sora|veo)\b|\b(?:ai[\s-]voice(?:over)?|ai[\s-]generated|ai[\s-]narrated|hecho con ia|creado con ia|generado con ia|voz\s+(?:de\s+)?ia|feito com ia|gerado por ia|voz\s+artificial)\b/i;

  // Exclude obvious tool reviews/tutorials from triggering madeWithAi
  const isReviewLike = /\b(review|vs\.?|tutorial|pricing|alternatives?)\b/i.test(channel.title);
  const madeWithAi = !isReviewLike && aiStrongRe.test(text) ? true : null;

  // Evidence-safe faceless markers (excludes generic words like "história", "entenda", "como funciona" alone)
  const facelessStrongHits = (
    text.match(
      /\b(faceless|no face|stick figure|whiteboard animation|3d animation|animated documentary|documental animado|animación|animação|sin mostrar la cara|sem aparecer|narrated documentary|cash cow channel|automated channel)\b/g,
    ) ?? []
  ).length;
  const facelessWeakHits = (
    text.match(/\b(explained|documentary|animation|animated|top 10|explicado|explicada|documental|curiosidades|resumen)\b/g) ?? []
  ).length;

  const onCameraHits = (
    text.match(
      /\b(my vlog|daily vlog|podcast|interview with|day in my life|q&a|mi vlog|entrevista con|meu vlog|reacts to|reaction)\b/g,
    ) ?? []
  ).length;

  const facelessScore = facelessStrongHits * 2 + facelessWeakHits;
  let isFaceless: boolean | null = null;
  if ((facelessStrongHits >= 1 || facelessWeakHits >= 3) && facelessScore > onCameraHits) {
    isFaceless = true;
  } else if (onCameraHits >= 2 && onCameraHits > facelessScore) {
    isFaceless = false;
  }

  return { isFaceless, madeWithAi };
}

export function scoreBand(score: number): NicheScoreBand {
  const clamped = Math.max(0, Math.min(100, Math.round(score)));
  const band = clamped < 50 ? 'weak' : clamped <= 70 ? 'fair' : 'strong';
  return { score: clamped, band };
}

export interface NicheChannelMetric {
  channelId: string;
  handle: string | null;
  title: string;
  subscribers: number | null;
  averageViews: number | null;
  maxVideoViews: number;
  estimatedRpmLow: number | null;
}

export function computeNicheAnalyzerScores(
  channels: NicheChannelMetric[],
): NicheAnalyzerScores {
  const excludedChannels: NicheAnalyzerScores['excludedChannels'] = [];

  const eligible = channels.filter((c) => {
    if (c.subscribers === null || c.subscribers < 1000) {
      excludedChannels.push({
        channelId: c.channelId,
        handle: c.handle,
        title: c.title,
        reason: 'Under 1,000 subscribers (ratio unreliable)',
      });
      return false;
    }
    if (!c.averageViews || c.averageViews <= 0) {
      excludedChannels.push({
        channelId: c.channelId,
        handle: c.handle,
        title: c.title,
        reason: 'No positive average views data',
      });
      return false;
    }
    return true;
  });

  if (eligible.length === 0) {
    return {
      marketSize: scoreBand(0),
      unsaturated: scoreBand(0),
      profitable: scoreBand(0),
      scoredCount: 0,
      excludedChannels,
    };
  }

  const ratios = eligible.map((c) => (c.averageViews ?? 0) / (c.subscribers ?? 1));
  const medRatio = median(ratios);

  const filtered = eligible.filter((c, i) => {
    const ratio = ratios[i];
    if (medRatio > 0 && ratio > 3 * medRatio && eligible.length >= 4) {
      excludedChannels.push({
        channelId: c.channelId,
        handle: c.handle,
        title: c.title,
        reason: `Views/subs ratio (${ratio.toFixed(2)}) exceeds 3x sample median (${medRatio.toFixed(2)})`,
      });
      return false;
    }
    return true;
  });

  const sample = filtered.length > 0 ? filtered : eligible;
  const maxViewsList = sample.map((c) => c.maxVideoViews);
  const sampleRatios = sample.map((c) => (c.averageViews ?? 0) / (c.subscribers ?? 1));
  const rpmLows = sample
    .map((c) => c.estimatedRpmLow)
    .filter((v): v is number => typeof v === 'number' && v > 0);

  const marketSizeRaw = (mean(maxViewsList) / 1_000_000) * 100;
  const unsaturatedRaw = (mean(sampleRatios) / 1.1) * 100;
  const profitableRaw = rpmLows.length > 0 ? (mean(rpmLows) / 7) * 100 : 0;

  return {
    marketSize: scoreBand(marketSizeRaw),
    unsaturated: scoreBand(unsaturatedRaw),
    profitable: scoreBand(profitableRaw),
    scoredCount: sample.length,
    excludedChannels,
  };
}

interface RpmBucket {
  terms: string[];
  low: number;
  high: number;
  label: string;
}

const RPM_BUCKETS: RpmBucket[] = [
  {
    terms: [
      'finance', 'investing', 'stock market', 'stocks', 'crypto', 'cryptocurrency',
      'real estate', 'mortgage', 'credit card', 'taxes', 'tax strategy', 'accounting',
      'bookkeeping', 'saas', 'b2b', 'startup', 'entrepreneur', 'marketing', 'agency',
      'ecommerce', 'dropshipping', 'business', 'make money', 'side hustle', 'personal finance',
      // Spanish (es)
      'finanzas', 'invertir', 'inversión', 'inversiones', 'bolsa de valores', 'cripto',
      'bienes raíces', 'hipoteca', 'impuestos', 'contabilidad', 'negocio', 'negocios',
      'emprendimiento', 'emprender', 'ganar dinero', 'ingresos pasivos', 'tarjeta de crédito', 'ahorro',
      // Portuguese (pt)
      'finanças', 'investir', 'bolsa de valores', 'mercado de ações', 'imóveis',
      'renda extra', 'ganhar dinheiro', 'empreendedorismo', 'negócios', 'dinheiro', 'educação financeira',
    ],
    low: 8,
    high: 22,
    label: 'finance/business',
  },
  {
    terms: [
      'artificial intelligence', 'ai', 'automation', 'coding', 'programming', 'developer',
      'software', 'python', 'javascript', 'typescript', 'cloud', 'cybersecurity', 'data science',
      'tech', 'productivity', 'notion', 'excel', 'n8n', 'claude', 'chatgpt',
      // Spanish (es)
      'inteligencia artificial', 'automatización', 'programación', 'tecnología', 'productividad',
      'ciberseguridad', 'desarrollador', 'herramientas ia', 'ia',
      // Portuguese (pt)
      'inteligência artificial', 'automação', 'programação', 'tecnologia', 'produtividade',
    ],
    low: 5,
    high: 14,
    label: 'tech/ai',
  },
  {
    terms: [
      'health', 'fitness', 'workout', 'nutrition', 'psychology', 'self improvement',
      'therapy', 'medical', 'doctor', 'science', 'education', 'tutorial', 'course',
      'career', 'job interview', 'law', 'legal',
      // Spanish (es) & Portuguese (pt)
      'salud', 'nutrición', 'psicología', 'desarrollo personal', 'hábitos', 'educación',
      'ciencia', 'médico', 'derecho', 'curso', 'saúde', 'psicologia', 'ciência', 'educação',
    ],
    low: 4,
    high: 10,
    label: 'health/education',
  },
  {
    terms: [
      'history', 'documentary', 'mystery', 'explained', 'geopolitics', 'geography',
      'true crime', 'storytelling', 'automotive', 'car review', 'cars', 'diy', 'woodworking',
      'home improvement', 'travel', 'cooking', 'recipe',
      // Spanish (es) & Portuguese (pt)
      'historia', 'documental', 'misterio', 'explicado', 'geopolítica', 'geografía',
      'electricidad', 'ingeniería', 'viajes', 'cocina', 'receta', 'curiosidades', 'cómo funciona',
      'história', 'documentário', 'mistério', 'entenda', 'como funciona', 'viagem',
    ],
    low: 3,
    high: 7,
    label: 'documentary/lifestyle',
  },
  {
    terms: [
      'gaming', 'minecraft', 'roblox', 'fortnite', 'valorant', 'meme', 'comedy',
      'prank', 'vlog', 'reaction', 'music', 'anime', 'entertainment', 'sports', 'football',
      // Spanish (es) & Portuguese (pt)
      'videojuegos', 'fútbol', 'comedia', 'broma', 'reacción', 'música', 'entretenimiento',
      'futebol', 'jogos', 'humor', 'entretenimento',
    ],
    low: 1.5,
    high: 4,
    label: 'entertainment/gaming',
  },
];

function compileTermRegex(term: string): RegExp {
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])${escaped}(?![\\p{L}\\p{M}\\p{N}])`, 'iu');
}

const COMPILED_RPM_BUCKETS = RPM_BUCKETS.map((bucket) => ({
  ...bucket,
  regexes: bucket.terms.map(compileTermRegex),
}));

const TIER1_COUNTRIES = new Set([
  'united states', 'us', 'usa', 'united kingdom', 'uk', 'gb', 'canada', 'ca',
  'australia', 'au', 'new zealand', 'nz', 'germany', 'de', 'france', 'fr',
  'netherlands', 'nl', 'switzerland', 'ch', 'sweden', 'se', 'norway', 'no', 'denmark', 'dk',
]);

const TIER2_COUNTRIES = new Set([
  'spain', 'españa', 'es', 'italy', 'italia', 'it', 'portugal', 'pt',
  'japan', 'jp', 'south korea', 'korea', 'kr', 'singapore', 'sg', 'ireland', 'ie', 'belgium', 'be',
]);

const TIER3_COUNTRIES = new Set([
  'mexico', 'méxico', 'mx', 'brazil', 'brasil', 'br', 'argentina', 'ar',
  'colombia', 'co', 'chile', 'cl', 'peru', 'perú', 'pe', 'poland', 'pl',
  'turkey', 'türkiye', 'tr', 'malaysia', 'my', 'thailand', 'th',
]);

const TIER4_COUNTRIES = new Set([
  'vietnam', 'việt nam', 'vn', 'philippines', 'ph', 'indonesia', 'id',
  'india', 'in', 'pakistan', 'pk', 'bangladesh', 'bd', 'nigeria', 'ng', 'egypt', 'eg',
]);

export interface RpmEstimate {
  rpmLow: number;
  rpmHigh: number;
  monthlyRevenueLow: number;
  monthlyRevenueHigh: number;
  monthlyViewsEstimate: number;
  bucketLabel: string;
}

export function estimateRpmAndRevenue(
  channel: Pick<ChannelRecord, 'title' | 'description' | 'country' | 'medianViews' | 'averageViews'>,
  videos: Pick<VideoRecord, 'title' | 'publishedAt' | 'isShort'>[],
): RpmEstimate {
  const haystack = normalizeText(
    `${channel.title} ${channel.description ?? ''} ${videos.slice(0, 20).map((v) => v.title).join(' ')}`,
  ).toLowerCase();

  let matched: RpmBucket = { terms: [], low: 2.5, high: 6, label: 'general' };
  let bestScore = 0;

  for (const bucket of COMPILED_RPM_BUCKETS) {
    let hits = 0;
    for (const re of bucket.regexes) {
      if (re.test(haystack)) hits++;
    }
    if (hits > bestScore) {
      bestScore = hits;
      matched = bucket;
    }
  }

  let countryMultiplier = 0.55; // unknown default
  if (channel.country) {
    const normalizedCountry = channel.country.trim().toLowerCase();
    if (TIER1_COUNTRIES.has(normalizedCountry)) countryMultiplier = 1.0;
    else if (TIER2_COUNTRIES.has(normalizedCountry)) countryMultiplier = 0.65;
    else if (TIER3_COUNTRIES.has(normalizedCountry)) countryMultiplier = 0.42;
    else if (TIER4_COUNTRIES.has(normalizedCountry)) countryMultiplier = 0.22;
    else countryMultiplier = 0.42;
  }

  const longVideos = videos.filter((v) => !v.isShort);
  const shortRatio = videos.length > 0 ? (videos.length - longVideos.length) / videos.length : 0;
  // Continuous blend between long-form (1.0) and Shorts (~0.05) RPM
  const formatMultiplier = 1 - shortRatio * 0.95;

  const rpmLow = Number((matched.low * countryMultiplier * formatMultiplier).toFixed(2));
  const rpmHigh = Number((matched.high * countryMultiplier * formatMultiplier).toFixed(2));

  // Estimate uploads per month from recent 90 days
  const ninetyDaysAgo = Date.now() - 90 * 24 * 60 * 60 * 1000;
  const recentCount = longVideos.filter((v) => {
    if (!v.publishedAt) return false;
    const t = Date.parse(v.publishedAt);
    return Number.isFinite(t) && t >= ninetyDaysAgo;
  }).length;

  const uploadsPerMonth = recentCount > 0 ? recentCount / 3 : Math.min(4, Math.max(1, longVideos.length / 6));
  const typicalViews = channel.medianViews || channel.averageViews || 0;
  const monthlyViewsEstimate = Math.round(uploadsPerMonth * typicalViews);

  const monthlyRevenueLow = Math.round((monthlyViewsEstimate / 1000) * rpmLow);
  const monthlyRevenueHigh = Math.round((monthlyViewsEstimate / 1000) * rpmHigh);

  return {
    rpmLow,
    rpmHigh,
    monthlyRevenueLow,
    monthlyRevenueHigh,
    monthlyViewsEstimate,
    bucketLabel: matched.label,
  };
}

export function resolveRecencyDate(token?: string | null): string | null {
  if (!token) return null;
  const normalized = token.trim().toLowerCase();
  const now = Date.now();
  const dayMs = 24 * 60 * 60 * 1000;

  switch (normalized) {
    case 'week':
      return new Date(now - 7 * dayMs).toISOString();
    case 'month':
      return new Date(now - 30 * dayMs).toISOString();
    case 'trimester':
    case 'quarter':
      return new Date(now - 90 * dayMs).toISOString();
    case 'semester':
      return new Date(now - 180 * dayMs).toISOString();
    case 'year':
      return new Date(now - 365 * dayMs).toISOString();
    default: {
      const parsed = Date.parse(token);
      return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
    }
  }
}

/**
 * Linear-time two-pointer glob matcher supporting `*` and `?` (case-insensitive, ReDoS-safe).
 * Caps pattern length at 160 chars.
 */
export function matchesGlob(text: string, pattern: string): boolean {
  const s = foldDiacritics(text).toLowerCase();
  const p = foldDiacritics(pattern.slice(0, 160)).toLowerCase();
  if (!p) return true;

  let si = 0;
  let pi = 0;
  let starIdx = -1;
  let matchIdx = 0;

  while (si < s.length) {
    if (pi < p.length && (p[pi] === '?' || p[pi] === s[si])) {
      si++;
      pi++;
    } else if (pi < p.length && p[pi] === '*') {
      starIdx = pi;
      matchIdx = si;
      pi++;
    } else if (starIdx !== -1) {
      pi = starIdx + 1;
      matchIdx++;
      si = matchIdx;
    } else {
      return false;
    }
  }

  while (pi < p.length && p[pi] === '*') {
    pi++;
  }
  return pi === p.length;
}

export function extractTopTagsFromTitles(titles: string[], limit = 12): string[] {
  const counts = new Map<string, number>();
  for (const title of titles) {
    const words = tokenizeUnicode(title, { minLength: 3, removeStopwords: true, keepNumbers: false });
    const seenInTitle = new Set<string>();
    for (const word of words) {
      if (seenInTitle.has(word)) continue;
      seenInTitle.add(word);
      counts.set(word, (counts.get(word) ?? 0) + 1);
    }
  }

  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([word]) => word);
}
