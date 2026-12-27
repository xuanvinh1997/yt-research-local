import type { OutlierHit } from '../types.js';
import { mean, median } from './stats.js';

const STOP_WORDS = new Set([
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
  'vs', 'step', 'guide', 'beginner', 'beginners', 'ultimate', 'minutes', 'hours', '2025', '2026', '2027',
  'và', 'của', 'cho', 'với', 'là', 'các', 'những', 'một', 'này', 'để', 'trong', 'không', 'có',
  'được', 'từ', 'khi', 'cách', 'làm', 'hướng', 'dẫn', 'người', 'mới', 'bắt', 'đầu',
]);

export function tokenizeForTfIdf(text: string): string[] {
  const words = text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]+/gu, ' ')
    .split(/\s+/)
    .map((w) => w.replace(/^-+|-+$/g, ''))
    .filter((w) => w.length >= 2 && !STOP_WORDS.has(w) && !/^\d+$/.test(w));

  const tokens: string[] = [...words];
  for (let i = 0; i < words.length - 1; i++) {
    tokens.push(`${words[i]} ${words[i + 1]}`);
  }
  return tokens;
}

export function buildTfIdfVectors(docs: string[]): Array<Map<string, number>> {
  const tokenized = docs.map((d) => tokenizeForTfIdf(d));
  const docCount = docs.length;
  const df = new Map<string, number>();

  for (const tokens of tokenized) {
    const unique = new Set(tokens);
    for (const tok of unique) {
      df.set(tok, (df.get(tok) ?? 0) + 1);
    }
  }

  return tokenized.map((tokens) => {
    const tf = new Map<string, number>();
    for (const tok of tokens) {
      tf.set(tok, (tf.get(tok) ?? 0) + 1);
    }
    const vec = new Map<string, number>();
    const total = Math.max(1, tokens.length);
    for (const [tok, count] of tf.entries()) {
      const idf = Math.log((docCount + 1) / ((df.get(tok) ?? 0) + 1)) + 1;
      vec.set(tok, (count / total) * idf);
    }
    return vec;
  });
}

export function cosineSimilarity(a: Map<string, number>, b: Map<string, number>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;

  for (const [k, v] of a.entries()) {
    normA += v * v;
    const bv = b.get(k);
    if (bv !== undefined) dot += v * bv;
  }
  for (const v of b.values()) {
    normB += v * v;
  }

  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom > 0 ? dot / denom : 0;
}

function addIntoCentroid(centroid: Map<string, number>, vec: Map<string, number>, prevSize: number): void {
  const newSize = prevSize + 1;
  for (const [k, v] of centroid.entries()) {
    centroid.set(k, (v * prevSize) / newSize);
  }
  for (const [k, v] of vec.entries()) {
    centroid.set(k, (centroid.get(k) ?? 0) + v / newSize);
  }
}

export interface TopicCluster {
  label: string;
  terms: string[];
  videoCount: number;
  channelCount: number;
  avgRatio: number;
  medianViews: number;
  winRatePct: number;
  flopRatePct: number;
  status: 'winning' | 'mixed' | 'saturated_or_weak';
  examples: Array<{
    videoId: string;
    title: string;
    channelHandle: string | null;
    views: number | null;
    averageViewsRatio: number | null;
    videoUrl: string;
  }>;
}

export interface TopicClusteringReport {
  sampleSize: number;
  clustersCount: number;
  unclusteredCount: number;
  clusters: TopicCluster[];
}

export function clusterVideosByTopic(
  videos: OutlierHit[],
  options: { similarityThreshold?: number; maxClusters?: number } = {},
): TopicClusteringReport {
  const threshold = options.similarityThreshold ?? 0.16;
  const maxClusters = options.maxClusters ?? 10;

  if (videos.length === 0) {
    return { sampleSize: 0, clustersCount: 0, unclusteredCount: 0, clusters: [] };
  }

  // Deterministic order: highest outlier ratio seeds first
  const sorted = [...videos].sort(
    (a, b) => (b.averageViewsRatio ?? 0) - (a.averageViewsRatio ?? 0),
  );
  const docs = sorted.map((v) => `${v.title} ${v.tags.slice(0, 6).join(' ')}`);
  const vectors = buildTfIdfVectors(docs);

  const rawClusters: Array<{ centroid: Map<string, number>; members: number[] }> = [];

  for (let i = 0; i < sorted.length; i++) {
    const vec = vectors[i];
    let bestIdx = -1;
    let bestSim = 0;

    for (let c = 0; c < rawClusters.length; c++) {
      const sim = cosineSimilarity(vec, rawClusters[c].centroid);
      if (sim > bestSim) {
        bestSim = sim;
        bestIdx = c;
      }
    }

    if (bestIdx !== -1 && bestSim >= threshold) {
      addIntoCentroid(rawClusters[bestIdx].centroid, vec, rawClusters[bestIdx].members.length);
      rawClusters[bestIdx].members.push(i);
    } else if (rawClusters.length < maxClusters) {
      rawClusters.push({ centroid: new Map(vec), members: [i] });
    }
  }

  let unclusteredCount = 0;
  const clusters: TopicCluster[] = [];

  for (const rc of rawClusters) {
    if (rc.members.length < 2) {
      unclusteredCount += rc.members.length;
      continue;
    }

    const members = rc.members.map((idx) => sorted[idx]);
    const termWeights = new Map<string, number>();
    for (const idx of rc.members) {
      for (const [term, w] of vectors[idx].entries()) {
        // Favor unigrams for clean labels when weights are similar
        const boost = term.includes(' ') ? 0.9 : 1.0;
        termWeights.set(term, (termWeights.get(term) ?? 0) + w * boost);
      }
    }

    const terms = [...termWeights.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([t]) => t);

    const ratios = members
      .map((m) => m.averageViewsRatio)
      .filter((r): r is number => typeof r === 'number' && Number.isFinite(r));
    const viewsList = members
      .map((m) => m.views)
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));

    const avgRatio = ratios.length > 0 ? Number(mean(ratios).toFixed(2)) : 0;
    const medViews = viewsList.length > 0 ? Math.round(median(viewsList)) : 0;
    const wins = ratios.filter((r) => r >= 1.5).length;
    const flops = ratios.filter((r) => r < 0.6).length;
    const winRatePct = ratios.length > 0 ? Math.round((wins / ratios.length) * 100) : 0;
    const flopRatePct = ratios.length > 0 ? Math.round((flops / ratios.length) * 100) : 0;

    let status: TopicCluster['status'] = 'mixed';
    if (avgRatio >= 1.5 || winRatePct >= 50) status = 'winning';
    else if (avgRatio < 0.9 || flopRatePct >= 50) status = 'saturated_or_weak';

    const channelIds = new Set(members.map((m) => m.channelId));
    const examples = [...members]
      .sort((a, b) => (b.averageViewsRatio ?? 0) - (a.averageViewsRatio ?? 0))
      .slice(0, 3)
      .map((m) => ({
        videoId: m.videoId,
        title: m.title,
        channelHandle: m.channelHandle,
        views: m.views,
        averageViewsRatio: m.averageViewsRatio,
        videoUrl: m.videoUrl,
      }));

    clusters.push({
      label: terms.join(' / ') || 'topic',
      terms,
      videoCount: members.length,
      channelCount: channelIds.size,
      avgRatio,
      medianViews: medViews,
      winRatePct,
      flopRatePct,
      status,
      examples,
    });
  }

  clusters.sort((a, b) => b.avgRatio - a.avgRatio);
  return {
    sampleSize: videos.length,
    clustersCount: clusters.length,
    unclusteredCount,
    clusters,
  };
}
