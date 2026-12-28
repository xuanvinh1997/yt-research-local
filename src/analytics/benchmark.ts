import type { ChannelRecord, OutlierHit, VideoRecord } from '../types.js';
import type { ResearchRepository } from '../db/repository.js';
import { fetchChannelWithVideos } from '../youtube/fetchers.js';
import { findRelatedChannels } from './crawler.js';
import { mean, median } from './stats.js';
import { clusterVideosByTopic } from './clustering.js';
import { aggregateTitleFormulas } from './formulas.js';
import { tokenizeUnicode } from './text.js';

export type DurationBucketLabel = '<8m' | '8-15m' | '15-25m' | '25-45m' | '>45m';

export interface DurationBucketStats {
  bucket: DurationBucketLabel;
  count: number;
  medianViews: number;
  avgRatio: number;
  outlierCount: number;
}

const BUCKET_ORDER: DurationBucketLabel[] = ['<8m', '8-15m', '15-25m', '25-45m', '>45m'];

function bucketForSeconds(sec: number): DurationBucketLabel {
  if (sec < 480) return '<8m';
  if (sec < 900) return '8-15m';
  if (sec < 1500) return '15-25m';
  if (sec < 2700) return '25-45m';
  return '>45m';
}

export function computeDurationBuckets(videos: VideoRecord[]): DurationBucketStats[] {
  const groups = new Map<DurationBucketLabel, VideoRecord[]>();
  for (const label of BUCKET_ORDER) groups.set(label, []);

  for (const v of videos) {
    if (v.isShort || v.durationSeconds === null || v.durationSeconds <= 0) continue;
    const label = bucketForSeconds(v.durationSeconds);
    groups.get(label)!.push(v);
  }

  return BUCKET_ORDER.map((bucket) => {
    const list = groups.get(bucket)!;
    const views = list.map((v) => v.views).filter((n): n is number => typeof n === 'number' && n > 0);
    const ratios = list
      .map((v) => v.averageViewsRatio)
      .filter((n): n is number => typeof n === 'number' && Number.isFinite(n));
    return {
      bucket,
      count: list.length,
      medianViews: views.length > 0 ? Math.round(median(views)) : 0,
      avgRatio: ratios.length > 0 ? Number(mean(ratios).toFixed(2)) : 0,
      outlierCount: list.filter((v) => v.isOutlier).length,
    };
  });
}

export function computeUploadsPerWeek(videos: VideoRecord[], nowMs: number = Date.now()): number {
  const longFormDated = videos
    .filter((v) => !v.isShort && v.publishedAt)
    .map((v) => Date.parse(v.publishedAt!))
    .filter((t) => Number.isFinite(t) && t <= nowMs + 86_400_000);
  if (longFormDated.length === 0) return 0;

  const ninetyDaysAgo = nowMs - 90 * 86_400_000;
  const recent = longFormDated.filter((t) => t >= ninetyDaysAgo).length;
  return Number((recent / (90 / 7)).toFixed(2));
}

export interface ChannelBenchmarkRow {
  channelId: string;
  handle: string | null;
  title: string;
  isTarget: boolean;
  coWatched: boolean;
  subscribers: number | null;
  averageViews: number | null;
  medianViews: number | null;
  recentMedianViews: number | null;
  viewsToSubsRatio: number | null;
  variationCoefficient: number | null;
  uploadsPerWeek: number;
  estimatedRpmBand: string;
  primaryLanguage: string | null;
}

export interface ChannelBenchmarkReport {
  target: ChannelBenchmarkRow;
  competitors: ChannelBenchmarkRow[];
  bestDurationBucket: DurationBucketLabel | null;
  durationMatrix: Array<{
    bucket: DurationBucketLabel;
    targetMedianViews: number;
    targetAvgRatio: number;
    targetCount: number;
    competitorsMedianViews: number;
    competitorsAvgRatio: number;
    competitorsCount: number;
  }>;
  topicGaps: Array<{
    label: string;
    competitorAvgRatio: number;
    competitorVideos: number;
    exampleTitle: string;
    exampleUrl: string;
  }>;
  formulaGaps: Array<{
    framework: string;
    competitorAvgRatio: number;
    competitorDocs: number;
    exampleTitle: string;
    exampleUrl: string;
  }>;
}

function toOutlierHit(v: VideoRecord, ch: ChannelRecord): OutlierHit {
  const channelUrl = ch.handle
    ? `https://www.youtube.com/${ch.handle.startsWith('@') ? ch.handle : `@${ch.handle}`}`
    : `https://www.youtube.com/channel/${ch.channelId}`;
  return {
    ...v,
    channelHandle: ch.handle,
    channelTitle: ch.title,
    channelSubscribers: ch.subscribers,
    channelAverageViews: ch.averageViews,
    channelMedianViews: ch.medianViews,
    channelAdsenseDetected: ch.adsenseDetected,
    channelUrl,
    videoUrl: `https://www.youtube.com/watch?v=${v.videoId}`,
  };
}

export async function compareChannels(
  repo: ResearchRepository,
  targetInput: string,
  options: { competitorInputs?: string[]; maxCompetitors?: number } = {},
): Promise<ChannelBenchmarkReport> {
  const maxCompetitors = Math.min(Math.max(options.maxCompetitors ?? 5, 1), 10);
  const targetRes = await fetchChannelWithVideos(repo, targetInput, { maxVideos: 50 });
  const targetCh = targetRes.channel;
  const targetVideos = targetRes.videos;

  const compEntries: Array<{ channel: ChannelRecord; videos: VideoRecord[]; coWatched: boolean }> = [];

  if (options.competitorInputs && options.competitorInputs.length > 0) {
    for (const ci of options.competitorInputs.slice(0, maxCompetitors)) {
      try {
        const res = await fetchChannelWithVideos(repo, ci, { maxVideos: 50 });
        if (res.channel.channelId === targetCh.channelId) continue;
        compEntries.push({ channel: res.channel, videos: res.videos, coWatched: false });
      } catch {
        // Skip unreachable competitor
      }
    }
  } else {
    const rel = await findRelatedChannels(repo, targetCh.channelId, {
      maxCandidates: Math.max(maxCompetitors + 4, 8),
    });
    for (const r of rel.related.slice(0, maxCompetitors)) {
      const vids = repo.getChannelVideos(r.channel.channelId, false, 50);
      compEntries.push({ channel: r.channel, videos: vids, coWatched: r.coWatched });
    }
  }

  const toRow = (ch: ChannelRecord, vids: VideoRecord[], isTarget: boolean, coWatched: boolean): ChannelBenchmarkRow => ({
    channelId: ch.channelId,
    handle: ch.handle,
    title: ch.title,
    isTarget,
    coWatched,
    subscribers: ch.subscribers,
    averageViews: ch.averageViews,
    medianViews: ch.medianViews,
    recentMedianViews: ch.recentMedianViews,
    viewsToSubsRatio: ch.viewsToSubsRatio,
    variationCoefficient: ch.variationCoefficient,
    uploadsPerWeek: computeUploadsPerWeek(vids),
    estimatedRpmBand:
      ch.estimatedRpmLow !== null && ch.estimatedRpmHigh !== null
        ? `$${ch.estimatedRpmLow}-$${ch.estimatedRpmHigh}`
        : 'n/a',
    primaryLanguage: ch.primaryLanguage,
  });

  const targetBuckets = computeDurationBuckets(targetVideos);
  const compAllVideos = compEntries.flatMap((e) => e.videos);
  const compBuckets = computeDurationBuckets(compAllVideos);

  const durationMatrix = BUCKET_ORDER.map((bucket, idx) => ({
    bucket,
    targetMedianViews: targetBuckets[idx].medianViews,
    targetAvgRatio: targetBuckets[idx].avgRatio,
    targetCount: targetBuckets[idx].count,
    competitorsMedianViews: compBuckets[idx].medianViews,
    competitorsAvgRatio: compBuckets[idx].avgRatio,
    competitorsCount: compBuckets[idx].count,
  }));

  const viableCompBuckets = compBuckets.filter((b) => b.count >= 2);
  const bestDurationBucket =
    viableCompBuckets.length > 0
      ? [...viableCompBuckets].sort((a, b) => b.avgRatio - a.avgRatio)[0].bucket
      : null;

  // Tokenized comparison avoids substring bugs (e.g. "Paint" falsely hiding topic term "ai")
  const targetTokenSet = new Set(
    targetVideos.flatMap((v) => tokenizeUnicode(v.title, { minLength: 2, removeStopwords: true })),
  );
  const targetBigramSet = new Set<string>();
  for (const v of targetVideos) {
    const ws = tokenizeUnicode(v.title, { minLength: 2, removeStopwords: true });
    for (let i = 0; i < ws.length - 1; i++) targetBigramSet.add(`${ws[i]} ${ws[i + 1]}`);
  }
  const hasTerm = (term: string): boolean => {
    const norm = term.toLowerCase().trim();
    return norm.includes(' ') ? targetBigramSet.has(norm) : targetTokenSet.has(norm);
  };

  const targetFormulas = new Set(targetVideos.map((v) => v.titleFormula).filter(Boolean));
  const compHits = compEntries.flatMap((e) => e.videos.map((v) => toOutlierHit(v, e.channel)));

  const clusters = clusterVideosByTopic(compHits, { similarityThreshold: 0.16, maxClusters: 12 });
  const topicGaps = clusters.clusters
    .filter((c) => c.avgRatio >= 1.3 && (compEntries.length < 2 || c.channelCount >= 2) && !c.terms.some(hasTerm))
    .slice(0, 5)
    .map((c) => ({
      label: c.label,
      competitorAvgRatio: c.avgRatio,
      competitorVideos: c.videoCount,
      exampleTitle: c.examples[0]?.title ?? '',
      exampleUrl: c.examples[0]?.videoUrl ?? '',
    }));

  const compFormulas = aggregateTitleFormulas(compHits, { minCount: 2, minAvgRatio: 1.3, size: 10 });
  const formulaGaps = compFormulas
    .filter((f) => !targetFormulas.has(f.framework))
    .slice(0, 5)
    .map((f) => ({
      framework: f.framework,
      competitorAvgRatio: f.avgRatio,
      competitorDocs: f.docCount,
      exampleTitle: f.examples[0]?.title ?? '',
      exampleUrl: f.examples[0]?.videoUrl ?? '',
    }));

  return {
    target: toRow(targetCh, targetVideos, true, false),
    competitors: compEntries.map((e) => toRow(e.channel, e.videos, false, e.coWatched)),
    bestDurationBucket,
    durationMatrix,
    topicGaps,
    formulaGaps,
  };
}
