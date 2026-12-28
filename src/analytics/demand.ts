import type { ResearchRepository } from '../db/repository.js';
import { mean } from './stats.js';
import { foldDiacritics, normalizeText } from './text.js';

export type SearchIntent = 'question' | 'comparison' | 'tutorial' | 'commercial' | 'general';

export interface DemandSuggestion {
  query: string;
  intent: SearchIntent;
  localSupplyCount: number;
  localAvgRatio: number | null;
}

export interface SearchDemandReport {
  seedQuery: string;
  language: string;
  region: string | null;
  totalSuggestions: number;
  byIntent: Record<SearchIntent, number>;
  suggestions: DemandSuggestion[];
}

export function classifySearchIntent(suggestion: string, lang?: string): SearchIntent {
  const cleaned = normalizeText(suggestion).trim().replace(/^[¿¡("'[\s]+/, '');
  const lower = cleaned.toLowerCase();
  const folded = foldDiacritics(lower);
  const langCode = lang?.trim().toLowerCase().split(/[-_]/)[0];

  const isComparison =
    /\b(vs\.?|versus|alternative|better than|compared to|difference between)\b/.test(folded) ||
    /\b(so sanh|hay hon|khac gi|comparativa|mejor que|melhor que)\b/.test(folded) ||
    ((langCode === 'pt' || langCode === 'fr') && /\bou\b/.test(folded));
  if (isComparison) return 'comparison';

  const isTutorial =
    /\b(how to|tutorial|guide|course|for beginners|step by step|walkthrough|setup|set up)\b/.test(folded) ||
    /\b(cach|huong dan|tu hoc|cho nguoi moi|tung buoc|como hacer|como fazer|para principiantes|para iniciantes|paso a paso|passo a passo|curso|guia)\b/.test(
      folded,
    ) ||
    /^cómo\s/i.test(lower) ||
    ((langCode === 'es' || langCode === 'pt' || langCode === 'fr') && /^como\s/.test(folded));
  if (isTutorial) return 'tutorial';

  const isCommercial =
    /\b(price|pricing|cost|worth it|review|reviews|best [a-z]+|top \d+|tool|software|agency|make money|buy|discount|coupon)\b/.test(
      folded,
    ) ||
    /\b(kiem tien|gia|mua|danh gia|tot nhat|nen chon|ganar dinero|ganhar dinheiro|vale la pena|vale a pena|precio|preco|costo|custo|mejor|melhor)\b/.test(
      folded,
    );
  if (isCommercial) return 'commercial';

  const isQuestion =
    /[?？؟]/.test(suggestion) ||
    /^(what|why|when|where|who|can |should |is |are |do |does )/.test(folded) ||
    /\b(tai sao|la gi|co nen|bao nhieu|o dau|khi nao|que es|por que|para que|o que e|funciona)\b/.test(folded);
  if (isQuestion) return 'question';

  return 'general';
}

export async function fetchYouTubeAutocomplete(
  query: string,
  lang = 'en',
  gl?: string,
): Promise<string[]> {
  const hl = lang.trim().toLowerCase().split(/[-_]/)[0] || 'en';
  const glParam = gl && gl.trim() ? `&gl=${encodeURIComponent(gl.trim().toUpperCase())}` : '';
  const url = `https://suggestqueries.google.com/complete/search?client=firefox&ds=yt&hl=${encodeURIComponent(hl)}${glParam}&q=${encodeURIComponent(query)}`;
  try {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(6000),
      headers: { 'User-Agent': 'Mozilla/5.0' },
    });
    if (!res.ok) return [];
    const data = (await res.json()) as unknown;
    if (Array.isArray(data) && Array.isArray(data[1])) {
      return data[1].map((x) => String(x).trim()).filter(Boolean);
    }
    return [];
  } catch {
    return [];
  }
}

async function runWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;
  async function worker() {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await fn(items[idx]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
  return results;
}

function buildExpansionQueries(seed: string, lang: string): string[] {
  const now = new Date();
  const year = now.getUTCMonth() >= 9 ? now.getUTCFullYear() + 1 : now.getUTCFullYear();
  const foldedSeed = foldDiacritics(seed).toLowerCase().trim();
  const queries: string[] = [seed];

  const addIfFresh = (candidate: string, guardPrefix?: string) => {
    const norm = candidate.replace(/\s+/g, ' ').trim();
    if (!norm) return;
    if (guardPrefix) {
      const gp = foldDiacritics(guardPrefix).toLowerCase().trim();
      if (foldedSeed.startsWith(gp + ' ') || foldedSeed === gp) return;
    }
    if (!queries.includes(norm)) queries.push(norm);
  };

  if (lang === 'vi') {
    addIfFresh(`cách ${seed}`, 'cách');
    addIfFresh(`${seed} cho người mới`);
    addIfFresh(`${seed} là gì`);
    addIfFresh(`${seed} kiếm tiền`);
    addIfFresh(`${seed} ${year}`);
    addIfFresh(`${seed} bằng ai`);
    addIfFresh(`${seed} a`);
    addIfFresh(`${seed} c`);
  } else if (lang === 'es') {
    addIfFresh(`cómo ${seed}`, 'como');
    addIfFresh(`${seed} para principiantes`);
    addIfFresh(`${seed} qué es`);
    addIfFresh(`${seed} ganar dinero`);
    addIfFresh(`${seed} tutorial`);
    addIfFresh(`${seed} ${year}`);
    addIfFresh(`${seed} a`);
    addIfFresh(`${seed} c`);
  } else if (lang === 'pt') {
    addIfFresh(`como ${seed}`, 'como');
    addIfFresh(`${seed} para iniciantes`);
    addIfFresh(`${seed} o que é`);
    addIfFresh(`${seed} ganhar dinheiro`);
    addIfFresh(`${seed} tutorial`);
    addIfFresh(`${seed} ${year}`);
    addIfFresh(`${seed} a`);
    addIfFresh(`${seed} c`);
  } else if (lang === 'en') {
    addIfFresh(`how to ${seed}`, 'how to');
    addIfFresh(`${seed} for `);
    addIfFresh(`${seed} vs `);
    addIfFresh(`${seed} tutorial`);
    addIfFresh(`${seed} ${year}`);
    addIfFresh(`${seed} a`);
    addIfFresh(`${seed} b`);
    addIfFresh(`${seed} p`);
  } else {
    // Language-neutral expansion for unsupported languages (never inject English templates)
    addIfFresh(`${seed} ${year}`);
    addIfFresh(`${seed} a`);
    addIfFresh(`${seed} b`);
    addIfFresh(`${seed} c`);
    addIfFresh(`${seed} s`);
  }

  return queries;
}

export async function mineSearchDemand(
  repo: ResearchRepository,
  query: string,
  options: { lang?: string; gl?: string; expand?: boolean } = {},
): Promise<SearchDemandReport> {
  const seed = query.trim();
  const lang = (options.lang ?? 'en').trim().toLowerCase().split(/[-_]/)[0] || 'en';
  const gl = options.gl?.trim().toUpperCase() || null;
  const expand = options.expand ?? true;

  const queries = expand ? buildExpansionQueries(seed, lang) : [seed];
  const batches = await runWithConcurrency(queries, 4, (q) => fetchYouTubeAutocomplete(q, lang, gl ?? undefined));
  const seen = new Set<string>();
  const suggestions: DemandSuggestion[] = [];
  const byIntent: Record<SearchIntent, number> = {
    question: 0,
    comparison: 0,
    tutorial: 0,
    commercial: 0,
    general: 0,
  };

  for (const batch of batches) {
    for (const raw of batch) {
      const norm = normalizeText(raw).toLowerCase();
      if (seen.has(norm)) continue;
      seen.add(norm);

      const intent = classifySearchIntent(raw, lang);
      byIntent[intent]++;

      const localHits = repo.queryOutliers({ query: raw, size: 5 });
      const ratios = localHits
        .map((h) => h.averageViewsRatio)
        .filter((r): r is number => typeof r === 'number' && Number.isFinite(r));

      suggestions.push({
        query: raw,
        intent,
        localSupplyCount: localHits.length,
        localAvgRatio: ratios.length > 0 ? Number(mean(ratios).toFixed(2)) : null,
      });
    }
  }

  return {
    seedQuery: seed,
    language: lang,
    region: gl,
    totalSuggestions: suggestions.length,
    byIntent,
    suggestions,
  };
}
