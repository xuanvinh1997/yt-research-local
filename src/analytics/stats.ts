import type {
  ChannelRecord,
  NicheAnalyzerScores,
  NicheScoreBand,
  RecencyToken,
  VideoRecord,
} from '../types.js';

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

function countPhraseHits(paddedLower: string, phrases: string[]): number {
  let score = 0;
  for (const phrase of phrases) {
    const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`(?<=[\\s¿¡([{"'.,:;!?-])${escaped}(?=[\\s?!.,:;)\\]}"'-])`, 'g');
    const matches = paddedLower.match(re);
    if (matches) score += matches.length;
  }
  return score;
}

export function detectPrimaryLanguage(
  titles: string[],
  audioLanguages: Array<string | null> = [],
  country?: string | null,
): string | null {
  const counts = new Map<string, number>();
  for (const raw of audioLanguages) {
    if (!raw) continue;
    const code = raw.trim().toLowerCase().split(/[-_]/)[0];
    if (!code) continue;
    counts.set(code, (counts.get(code) ?? 0) + 1);
  }
  if (counts.size > 0) {
    return [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
  }

  const sample = titles.join(' ').trim();
  if (!sample) return null;

  if (/[\u3040-\u30ff]/.test(sample)) return 'ja';
  if (/[\uac00-\ud7af]/.test(sample)) return 'ko';
  if (/[\u0900-\u097f]/.test(sample)) return 'hi';
  if (/[\u0400-\u04ff]/.test(sample)) return 'ru';
  if (/[\u0600-\u06ff]/.test(sample)) return 'ar';
  if (/[\u4e00-\u9fff]/.test(sample)) return 'zh';

  // Vietnamese EXCLUSIVE characters only (excludes á, é, í, ó, ú, à, â, ê, ô, ã, õ shared with ES/PT/FR)
  if (/[ăđơưĂĐƠƯạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủũứừửữựỳỵỷỹẠẢẤẦẨẪẬẮẰẲẴẶẸẺẼẾỀỂỄỆỈỊỌỎỐỒỔỖỘỚỜỞỠỢỤỦŨỨỪỬỮỰỲỴỶỸ]/.test(sample)) {
    return 'vi';
  }

  const padded = ` ${sample.toLowerCase()} `;
  const esDistinct = (sample.match(/[ñÑ¿¡]/g) ?? []).length;
  const ptDistinct = (sample.match(/[ãõçÃÕÇ]/g) ?? []).length;

  const scores: Record<string, number> = {
    tl: countPhraseHits(padded, ['tagalog', 'paano', 'kaya ba', 'ang mga', 'sa mga', 'bakit', 'paano mag']),
    es:
      esDistinct * 2 +
      countPhraseHits(padded, [
        'cómo', 'para qué', 'está', 'también', 'pero', 'guía', 'práctica', 'funciona',
        'dinero', 'negocio', 'negocios', 'historia', 'explicado', 'electricidad', 'sin',
        'por qué', 'principiantes', 'ganar dinero', 'que es', 'qué es', 'la ', 'las ', 'los ', 'del ', 'una ',
      ]),
    pt:
      ptDistinct * 2 +
      countPhraseHits(padded, [
        'você', 'não', 'história', 'entenda', 'dinheiro', 'negócios', 'iniciantes',
        'ganhar dinheiro', 'melhor', 'como fazer', 'por que', 'vídeo', 'saiba', 'isso',
        'como', 'mais', 'sobre', 'seu', 'sua', 'uma', 'para',
      ]),
    fr: countPhraseHits(padded, ['comment', 'pourquoi', 'avec', 'dans', 'est-ce', 'pour les', 'les', 'des']),
    de: countPhraseHits(padded, ['wie man', 'warum', 'und die', 'für', 'nicht', 'einfach', 'mit']),
  };

  // Avoid generic shared words ("como", "para", "uma") triggering pt alone without pt cues
  const hasStrongPt =
    ptDistinct > 0 ||
    countPhraseHits(padded, ['você', 'não', 'história', 'entenda', 'dinheiro', 'negócios', 'iniciantes', 'ganhar dinheiro', 'melhor', 'como fazer', 'vídeo', 'saiba', 'isso']) > 0;
  if (!hasStrongPt) {
    scores.pt = 0;
  }

  // Avoid generic Spanish words triggering es on English titles
  const hasStrongEs =
    esDistinct > 0 ||
    countPhraseHits(padded, ['cómo', 'para qué', 'está', 'también', 'guía', 'práctica', 'funciona', 'dinero', 'negocio', 'negocios', 'historia', 'explicado', 'electricidad', 'por qué', 'principiantes', 'ganar dinero', 'qué es', 'cómo hacer']) > 0;
  if (!hasStrongEs) {
    scores.es = 0;
  }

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

  if (/[a-zA-Z]/.test(sample)) return 'en';
  return null;
}

export interface ContentFormatSignals {
  isFaceless: boolean | null;
  madeWithAi: boolean | null;
}

export function detectContentFormatSignals(
  channel: Pick<ChannelRecord, 'title' | 'description'>,
  videos: Pick<VideoRecord, 'title'>[],
): ContentFormatSignals {
  const text = `${channel.title} ${channel.description ?? ''} ${videos.slice(0, 25).map((v) => v.title).join(' ')}`.toLowerCase();

  const madeWithAi =
    /\b(elevenlabs|midjourney|runway|heygen|synthesia|invideo ai|suno|udio|ai voice|ai generated|ai-generated|hecho con ia|creado con ia|voz ia|feito com ia|gerado por ia|generado con ia)\b/.test(
      text,
    )
      ? true
      : null;

  const facelessHits = (
    text.match(
      /\b(explained|documentary|animation|whiteboard|stick figure|narrated|faceless|top 10|explicado|explicada|documental|animado|animación|animação|resumen|curiosidades|como funciona|cómo funciona|história|entenda|cash cow|3d animation|animated|no face|sin mostrar la cara|sem aparecer)\b/g,
    ) ?? []
  ).length;

  const onCameraHits = (
    text.match(
      /\b(my vlog|daily vlog|podcast|interview with|day in my life|q&a|mi vlog|entrevista con|meu vlog|reacts to|reaction)\b/g,
    ) ?? []
  ).length;

  let isFaceless: boolean | null = null;
  if (facelessHits >= 2 && facelessHits > onCameraHits) isFaceless = true;
  else if (onCameraHits >= 2 && onCameraHits > facelessHits) isFaceless = false;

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
  keywords: string[];
  low: number;
  high: number;
  label: string;
}

const RPM_BUCKETS: RpmBucket[] = [
  {
    keywords: [
      'finance', 'investing', 'stock', 'crypto', 'real estate', 'mortgage', 'credit card',
      'tax', 'accounting', 'bookkeeping', 'saas', 'b2b', 'startup', 'entrepreneur',
      'marketing', 'agency', 'ecommerce', 'dropshipping', 'business', 'make money', 'side hustle',
      // Spanish (es)
      'finanzas', 'invertir', 'inversión', 'inversiones', 'bolsa', 'cripto', 'bienes raíces',
      'hipoteca', 'impuestos', 'contabilidad', 'negocio', 'negocios', 'emprendimiento',
      'emprender', 'ganar dinero', 'ingresos pasivos', 'tarjeta de crédito', 'ahorro',
      // Portuguese (pt)
      'finanças', 'investir', 'ações', 'imóveis', 'renda extra', 'ganhar dinheiro',
      'empreendedorismo', 'negócios', 'dinheiro', 'educação financeira',
    ],
    low: 8,
    high: 22,
    label: 'finance/business',
  },
  {
    keywords: [
      'ai ', 'artificial intelligence', 'automation', 'coding', 'programming', 'developer',
      'software', 'python', 'javascript', 'typescript', 'cloud', 'cybersecurity', 'data science',
      'tech', 'productivity', 'notion', 'excel', 'n8n', 'claude', 'chatgpt',
      // Spanish (es)
      'inteligencia artificial', 'automatización', 'programación', 'tecnología', 'productividad',
      'ciberseguridad', 'desarrollador', 'herramientas ia', 'ia ',
      // Portuguese (pt)
      'inteligência artificial', 'automação', 'programação', 'tecnologia', 'produtividade',
    ],
    low: 5,
    high: 14,
    label: 'tech/ai',
  },
  {
    keywords: [
      'health', 'fitness', 'workout', 'nutrition', 'psychology', 'self improvement',
      'therapy', 'medical', 'doctor', 'science', 'education', 'tutorial', 'course',
      'career', 'interview', 'law', 'legal',
      // Spanish (es) & Portuguese (pt)
      'salud', 'nutrición', 'psicología', 'desarrollo personal', 'hábitos', 'educación',
      'ciencia', 'médico', 'derecho', 'curso', 'saúde', 'psicologia', 'ciência', 'educação',
    ],
    low: 4,
    high: 10,
    label: 'health/education',
  },
  {
    keywords: [
      'history', 'documentary', 'mystery', 'explained', 'geopolitics', 'geography',
      'true crime', 'storytelling', 'automotive', 'car', 'diy', 'woodworking', 'home improvement',
      'travel', 'cooking', 'recipe',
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
    keywords: [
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

const TIER1_COUNTRIES = new Set([
  'united states', 'us', 'usa', 'united kingdom', 'uk', 'gb', 'canada', 'ca',
  'australia', 'au', 'new zealand', 'nz', 'germany', 'de', 'france', 'fr',
  'netherlands', 'nl', 'switzerland', 'ch', 'sweden', 'se', 'norway', 'no', 'denmark', 'dk',
]);

const TIER1_5_COUNTRIES = new Set([
  'spain', 'españa', 'es', 'italy', 'italia', 'it', 'portugal', 'pt',
  'japan', 'jp', 'south korea', 'korea', 'kr', 'singapore', 'sg',
]);

const TIER2_COUNTRIES = new Set([
  'mexico', 'méxico', 'mx', 'brazil', 'brasil', 'br', 'argentina', 'ar',
  'colombia', 'co', 'chile', 'cl', 'peru', 'perú', 'pe', 'poland', 'pl',
  'vietnam', 'việt nam', 'vn', 'philippines', 'ph',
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
  const haystack = `${channel.title} ${channel.description ?? ''} ${videos.slice(0, 20).map((v) => v.title).join(' ')}`.toLowerCase();

  let matched: RpmBucket = { keywords: [], low: 2.5, high: 6, label: 'general' };
  let bestScore = 0;

  for (const bucket of RPM_BUCKETS) {
    let score = 0;
    for (const kw of bucket.keywords) {
      if (haystack.includes(kw)) score++;
    }
    if (score > bestScore) {
      bestScore = score;
      matched = bucket;
    }
  }

  let countryMultiplier = 0.75; // unknown default (moderate blend)
  if (channel.country) {
    const normalizedCountry = channel.country.trim().toLowerCase();
    if (TIER1_COUNTRIES.has(normalizedCountry)) countryMultiplier = 1.0;
    else if (TIER1_5_COUNTRIES.has(normalizedCountry)) countryMultiplier = 0.65;
    else if (TIER2_COUNTRIES.has(normalizedCountry)) countryMultiplier = 0.38;
    else countryMultiplier = 0.45;
  }

  const longVideos = videos.filter((v) => !v.isShort);
  const shortRatio = videos.length > 0 ? (videos.length - longVideos.length) / videos.length : 0;
  const formatMultiplier = shortRatio > 0.7 ? 0.05 : 1.0;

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

export function wildcardToRegExp(pattern: string): RegExp {
  const escaped = pattern
    .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*');
  return new RegExp(`^${escaped}$`, 'i');
}

export function extractTopTagsFromTitles(titles: string[], limit = 12): string[] {
  const STOP_WORDS = new Set([
    'the', 'a', 'an', 'and', 'or', 'but', 'in', 'on', 'at', 'to', 'for', 'of', 'with', 'by',
    'from', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'have', 'has', 'had', 'do',
    'does', 'did', 'will', 'would', 'could', 'should', 'can', 'may', 'might', 'this', 'that',
    'these', 'those', 'it', 'its', 'you', 'your', 'we', 'our', 'they', 'their', 'my', 'me',
    'i', 'he', 'she', 'him', 'her', 'how', 'why', 'what', 'when', 'where', 'who', 'which',
    'not', 'no', 'yes', 'all', 'any', 'more', 'most', 'very', 'just', 'only', 'also', 'than',
    'then', 'now', 'here', 'there', 'about', 'into', 'over', 'after', 'before', 'out', 'up',
    'down', 'get', 'got', 'make', 'made', 'one', 'two', 'three', 'new', 'best', 'top', 'every',
    'really', 'actually', 'need', 'want', 'use', 'using', 'like', 'know', 'way', 'time', 'day',
    'days', 'year', 'years', 'video', 'videos', 'youtube', 'channel', 'part', 'full', 'vs',
  ]);

  const counts = new Map<string, number>();
  for (const title of titles) {
    const words = title
      .toLowerCase()
      .replace(/[^a-z0-9\s-]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 3 && !STOP_WORDS.has(w) && !/^\d+$/.test(w));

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
