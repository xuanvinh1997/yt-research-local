import type { ResearchRepository } from '../db/repository.js';
import { mean } from './stats.js';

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

export function classifySearchIntent(suggestion: string): SearchIntent {
  const s = suggestion.trim().toLowerCase();
  const padded = ` ${s} `;

  if (
    /\b(vs\.?|versus|alternative|better than|compared to)\b/.test(padded) ||
    /\s(so sánh|hay hơn|khác gì|comparativa|mejor que|melhor que|ou)(?=[\s?!.,]|$)/.test(padded)
  ) {
    return 'comparison';
  }
  if (
    /\b(how to|tutorial|guide|course|for beginners|step by step|walkthrough|setup|set up|curso|guía|guia)\b/.test(padded) ||
    /\s(cách|hướng dẫn|tự học|cho người mới|từng bước|cómo|como hacer|como fazer|para principiantes|para iniciantes|paso a paso|passo a passo)(?=[\s?!.,]|$)/.test(padded)
  ) {
    return 'tutorial';
  }
  if (
    /\b(price|pricing|cost|worth it|review|best|top|tool|software|agency|make money|precio|preço|costo|custo)\b/.test(padded) ||
    /\s(kiếm tiền|giá|mua|đánh giá|tốt nhất|nên chọn|ganar dinero|ganhar dinheiro|vale la pena|vale a pena|mejor|melhor)(?=[\s?!.,]|$)/.test(padded)
  ) {
    return 'commercial';
  }
  if (
    /\?|^(what|why|when|where|who|can |should |is |are |do |does )/.test(padded.trim()) ||
    /\s(tại sao|là gì|có nên|bao nhiêu|ở đâu|khi nào|qué es|por qué|para qué|o que é|por que|funciona)(?=[\s?!.,]|$)/.test(padded)
  ) {
    return 'question';
  }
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

export async function mineSearchDemand(
  repo: ResearchRepository,
  query: string,
  options: { lang?: string; gl?: string; expand?: boolean } = {},
): Promise<SearchDemandReport> {
  const seed = query.trim();
  const lang = (options.lang ?? 'en').trim().toLowerCase().split(/[-_]/)[0] || 'en';
  const gl = options.gl?.trim().toUpperCase() || null;
  const expand = options.expand ?? true;
  const year = new Date().getUTCFullYear() + 1;

  const queries: string[] = [seed];
  if (expand) {
    if (lang === 'vi') {
      queries.push(
        `cách ${seed}`,
        `${seed} cho người mới`,
        `${seed} là gì`,
        `${seed} kiếm tiền`,
        `${seed} ${year}`,
        `${seed} bằng ai`,
        `${seed} a`,
        `${seed} c`,
      );
    } else if (lang === 'es') {
      queries.push(
        `cómo ${seed}`,
        `${seed} para principiantes`,
        `${seed} qué es`,
        `${seed} ganar dinero`,
        `${seed} tutorial`,
        `${seed} ${year}`,
        `${seed} a`,
        `${seed} c`,
      );
    } else if (lang === 'pt') {
      queries.push(
        `como ${seed}`,
        `${seed} para iniciantes`,
        `${seed} o que é`,
        `${seed} ganhar dinheiro`,
        `${seed} tutorial`,
        `${seed} ${year}`,
        `${seed} a`,
        `${seed} c`,
      );
    } else {
      queries.push(
        `how to ${seed}`,
        `${seed} for `,
        `${seed} vs `,
        `${seed} tutorial`,
        `${seed} ${year}`,
        `${seed} a`,
        `${seed} b`,
        `${seed} p`,
      );
    }
  }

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
      const norm = raw.toLowerCase();
      if (seen.has(norm)) continue;
      seen.add(norm);

      const intent = classifySearchIntent(raw);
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
