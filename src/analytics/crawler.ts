import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type {
  ChannelRecord,
  NicheAnalyzerScores,
  RecencyToken,
  WatchlistConfig,
} from '../types.js';
import type { ResearchRepository } from '../db/repository.js';
import {
  computeNicheAnalyzerScores,
  extractTopTagsFromTitles,
  mean,
  median,
  percentile,
} from './stats.js';
import {
  fetchChannelWithVideos,
  fetchVideoDetails,
  fetchWatchNextChannelIds,
  searchYouTubeChannels,
  searchYouTubeVideos,
} from '../youtube/fetchers.js';
import { buildTfIdfVectors, cosineSimilarity } from './clustering.js';

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;
  async function run() {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await worker(items[idx]);
    }
  }
  const runners = Array.from({ length: Math.min(limit, items.length) }, () => run());
  await Promise.all(runners);
  return results;
}

export interface CrawlNicheOptions {
  maxChannels?: number;
  videosPerChannel?: number;
  window?: RecencyToken | string;
  language?: string;
  excludeNiche?: string[];
  extractSponsors?: boolean;
  forceRefresh?: boolean;
}

export interface CrawlNicheResult {
  query: string;
  channelsDiscovered: number;
  channelsCrawled: number;
  channelsFromCache: number;
  videosIndexed: number;
  sponsorsDetected: number;
  failedChannels: Array<{ channelId: string; error: string }>;
}

const DEFAULT_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

export async function crawlNiche(
  repo: ResearchRepository,
  query: string,
  options: CrawlNicheOptions = {},
): Promise<CrawlNicheResult> {
  const maxChannels = Math.min(Math.max(options.maxChannels ?? 15, 1), 60);
  const videosPerChannel = Math.min(Math.max(options.videosPerChannel ?? 35, 10), 120);
  const window = options.window ?? 'year';
  const excludeLower = (options.excludeNiche ?? []).map((s) => s.toLowerCase().trim()).filter(Boolean);
  const extractSponsors = options.extractSponsors ?? true;

  const [videoHits, channelHits] = await Promise.all([
    searchYouTubeVideos(query, { uploadDate: window, pages: 2 }),
    searchYouTubeChannels(query, Math.min(15, maxChannels)),
  ]);

  const orderedIds: string[] = [];
  const seen = new Set<string>();
  const addCandidate = (channelId: string, label: string) => {
    if (!channelId || seen.has(channelId)) return;
    const lower = label.toLowerCase();
    if (excludeLower.some((kw) => lower.includes(kw))) return;
    seen.add(channelId);
    orderedIds.push(channelId);
  };

  for (const vh of videoHits) {
    addCandidate(vh.channelId, `${vh.channelTitle} ${vh.title}`);
  }
  for (const ch of channelHits) {
    addCandidate(ch.channelId, ch.title);
  }

  const targets = orderedIds.slice(0, maxChannels);
  let channelsCrawled = 0;
  let channelsFromCache = 0;
  let videosIndexed = 0;
  let sponsorsDetected = 0;
  const failedChannels: Array<{ channelId: string; error: string }> = [];

  await mapWithConcurrency(targets, 3, async (channelId) => {
    try {
      const res = await fetchChannelWithVideos(repo, channelId, {
        maxVideos: videosPerChannel,
        forceRefresh: options.forceRefresh,
        cacheTtlMs: DEFAULT_CACHE_TTL_MS,
      });

      if (res.source === 'cache') {
        channelsFromCache++;
      } else {
        channelsCrawled++;
      }
      videosIndexed += res.videos.length;

      if (extractSponsors && res.source === 'live' && res.videos.length > 0) {
        // Enrich top 2 videos by views for real description sponsor links
        const topVideos = [...res.videos]
          .sort((a, b) => (b.views ?? 0) - (a.views ?? 0))
          .slice(0, 2);
        for (const tv of topVideos) {
          try {
            const detail = await fetchVideoDetails(repo, tv.videoId);
            sponsorsDetected += detail.sponsorsDetected.length;
          } catch {
            // Skip failed video detail enrichment
          }
        }
      }
    } catch (error) {
      failedChannels.push({
        channelId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });

  return {
    query,
    channelsDiscovered: orderedIds.length,
    channelsCrawled,
    channelsFromCache,
    videosIndexed,
    sponsorsDetected,
    failedChannels,
  };
}

export function parseSeedListFile(filePath: string): string[] {
  const raw = readFileSync(filePath, 'utf8').trim();
  if (!raw) return [];

  if (filePath.toLowerCase().endsWith('.json')) {
    const parsed = JSON.parse(raw) as unknown;
    const arr = Array.isArray(parsed)
      ? parsed
      : Array.isArray((parsed as { seeds?: unknown[] })?.seeds)
        ? (parsed as { seeds: unknown[] }).seeds
        : [];
    return [...new Set(arr.map((x) => String(x).trim()).filter(Boolean))];
  }

  const seeds: string[] = [];
  const seen = new Set<string>();
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const firstCol = trimmed.split(',')[0].trim().replace(/^["']|["']$/g, '');
    if (!firstCol || /^handle$|^channel$/i.test(firstCol)) continue;
    if (seen.has(firstCol)) continue;
    seen.add(firstCol);
    seeds.push(firstCol);
  }
  return seeds;
}

export interface SeedSnowballOptions {
  seeds?: string[];
  filePath?: string;
  videosPerChannel?: number;
  snowballDepth?: number;
  maxSnowball?: number;
  language?: string;
  extractSponsors?: boolean;
  forceRefresh?: boolean;
}

export interface SeedSnowballResult {
  seedsTotal: number;
  seedsCrawled: number;
  seedsFromCache: number;
  snowballDiscovered: number;
  snowballCrawled: number;
  videosIndexed: number;
  sponsorsDetected: number;
  failed: Array<{ seed: string; error: string }>;
}

export async function crawlSeedSnowball(
  repo: ResearchRepository,
  options: SeedSnowballOptions = {},
): Promise<SeedSnowballResult> {
  const fromFile = options.filePath ? parseSeedListFile(options.filePath) : [];
  const combined = [...new Set([...(options.seeds ?? []), ...fromFile].map((s) => s.trim()).filter(Boolean))].slice(0, 60);

  const videosPerChannel = Math.min(Math.max(options.videosPerChannel ?? 30, 10), 120);
  const snowballDepth = Math.min(Math.max(options.snowballDepth ?? 1, 0), 1);
  const maxSnowball = Math.min(Math.max(options.maxSnowball ?? 30, 0), 80);
  const extractSponsors = options.extractSponsors ?? true;
  const langFilter = options.language?.trim().toLowerCase().split(/[-_]/)[0] || null;

  let seedsCrawled = 0;
  let seedsFromCache = 0;
  let snowballCrawled = 0;
  let videosIndexed = 0;
  let sponsorsDetected = 0;
  const failed: Array<{ seed: string; error: string }> = [];
  const seedChannelIds = new Set<string>();
  const snowballCandidateIds = new Set<string>();

  await mapWithConcurrency(combined, 3, async (seed) => {
    try {
      const res = await fetchChannelWithVideos(repo, seed, {
        maxVideos: videosPerChannel,
        forceRefresh: options.forceRefresh,
        cacheTtlMs: DEFAULT_CACHE_TTL_MS,
      });
      seedChannelIds.add(res.channel.channelId);
      if (res.source === 'cache') seedsFromCache++;
      else seedsCrawled++;
      videosIndexed += res.videos.length;

      if (extractSponsors && res.source === 'live' && res.videos.length > 0) {
        const top = [...res.videos].sort((a, b) => (b.views ?? 0) - (a.views ?? 0)).slice(0, 1);
        for (const tv of top) {
          try {
            const detail = await fetchVideoDetails(repo, tv.videoId);
            sponsorsDetected += detail.sponsorsDetected.length;
          } catch {
            // Skip optional sponsor enrichment
          }
        }
      }

      if (snowballDepth >= 1 && res.videos.length > 0) {
        const topVid = [...res.videos].sort((a, b) => (b.views ?? 0) - (a.views ?? 0))[0];
        try {
          const neighbours = await fetchWatchNextChannelIds(topVid.videoId);
          for (const n of neighbours) {
            if (!seedChannelIds.has(n.channelId)) {
              snowballCandidateIds.add(n.channelId);
            }
          }
        } catch {
          // Skip optional snowball expansion
        }
      }
    } catch (error) {
      failed.push({ seed, error: error instanceof Error ? error.message : String(error) });
    }
  });

  // Remove any channels that were already hydrated as seeds
  for (const sid of seedChannelIds) {
    snowballCandidateIds.delete(sid);
  }

  const snowballTargets =
    snowballDepth >= 1 ? [...snowballCandidateIds].slice(0, maxSnowball) : [];

  await mapWithConcurrency(snowballTargets, 3, async (cid) => {
    try {
      const res = await fetchChannelWithVideos(repo, cid, {
        maxVideos: Math.min(videosPerChannel, 25),
        forceRefresh: options.forceRefresh,
        cacheTtlMs: DEFAULT_CACHE_TTL_MS,
      });
      if (
        langFilter &&
        res.channel.primaryLanguage &&
        !res.channel.primaryLanguage.toLowerCase().startsWith(langFilter)
      ) {
        return;
      }
      snowballCrawled++;
      videosIndexed += res.videos.length;
    } catch (error) {
      failed.push({ seed: cid, error: error instanceof Error ? error.message : String(error) });
    }
  });

  return {
    seedsTotal: combined.length,
    seedsCrawled,
    seedsFromCache,
    snowballDiscovered: snowballCandidateIds.size,
    snowballCrawled,
    videosIndexed,
    sponsorsDetected,
    failed,
  };
}

function tokenize(text: string): Set<string> {
  const tags = extractTopTagsFromTitles([text], 40);
  return new Set(tags);
}

function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const item of a) {
    if (b.has(item)) intersection++;
  }
  const union = a.size + b.size - intersection;
  return union > 0 ? intersection / union : 0;
}

export interface RelatedChannelHit {
  channel: ChannelRecord;
  similarityScore: number;
  coWatched: boolean;
  sharedKeywords: string[];
}

export async function findRelatedChannels(
  repo: ResearchRepository,
  seedInput: string,
  options: {
    maxCandidates?: number;
    subscribersFrom?: number;
    subscribersTo?: number;
    minSimilarity?: number;
  } = {},
): Promise<{ seed: ChannelRecord; related: RelatedChannelHit[] }> {
  const maxCandidates = Math.min(Math.max(options.maxCandidates ?? 15, 3), 30);
  const minSimilarity = options.minSimilarity ?? 0.04;

  const seedRes = await fetchChannelWithVideos(repo, seedInput, { maxVideos: 40 });
  const seed = seedRes.channel;
  const seedText = `${seed.title} ${seed.description ?? ''} ${seedRes.videos.slice(0, 20).map((v) => v.title).join(' ')}`;
  const seedKeywords = extractTopTagsFromTitles(seedRes.videos.slice(0, 20).map((v) => v.title), 12);
  const seedTokens = tokenize(seedText);

  // 1. Real YouTube co-watched algorithmic neighbours from watch_next_feed on seed's top 2 videos
  const coWatchedIds = new Set<string>();
  const topSeedVideos = [...seedRes.videos]
    .sort((a, b) => (b.views ?? 0) - (a.views ?? 0))
    .slice(0, 2);
  for (const tv of topSeedVideos) {
    try {
      const neighbours = await fetchWatchNextChannelIds(tv.videoId);
      for (const n of neighbours) {
        if (n.channelId !== seed.channelId) coWatchedIds.add(n.channelId);
      }
    } catch {
      // Optional sidebar signal
    }
  }

  // 2. Keyword search candidates
  const queries: string[] = [];
  if (seedKeywords.length >= 2) queries.push(seedKeywords.slice(0, 3).join(' '));
  if (seedKeywords.length >= 5) queries.push(seedKeywords.slice(2, 5).join(' '));
  if (queries.length === 0) queries.push(seed.title);

  const candidateIds = new Set<string>(coWatchedIds);
  for (const q of queries) {
    try {
      const [vHits, cHits] = await Promise.all([
        searchYouTubeVideos(q, { uploadDate: 'year', pages: 1 }),
        searchYouTubeChannels(q, 10),
      ]);
      for (const v of vHits) {
        if (v.channelId !== seed.channelId) candidateIds.add(v.channelId);
      }
      for (const c of cHits) {
        if (c.channelId !== seed.channelId) candidateIds.add(c.channelId);
      }
    } catch {
      // Keep collecting from remaining queries
    }
  }

  // Include already-cached channels in SQLite that might match
  const localChannels = repo.queryChannels({ size: 40 });
  for (const lc of localChannels) {
    if (lc.channelId !== seed.channelId) candidateIds.add(lc.channelId);
  }

  const fetched: ChannelRecord[] = [];
  const toHydrate = [...candidateIds].slice(0, maxCandidates);
  await mapWithConcurrency(toHydrate, 3, async (cid) => {
    try {
      const res = await fetchChannelWithVideos(repo, cid, {
        maxVideos: 25,
        cacheTtlMs: DEFAULT_CACHE_TTL_MS,
      });
      fetched.push(res.channel);
    } catch {
      // Skip unreachable candidates
    }
  });

  // 3. Score with TF-IDF cosine similarity + co-watch boost (+0.15)
  const eligible = fetched.filter((ch) => {
    if (options.subscribersFrom !== undefined && (ch.subscribers ?? 0) < options.subscribersFrom) {
      return false;
    }
    if (options.subscribersTo !== undefined && (ch.subscribers ?? Infinity) > options.subscribersTo) {
      return false;
    }
    return true;
  });

  const candidateDocs = eligible.map((ch) => {
    const chVideos = repo.getChannelVideos(ch.channelId, false, 20);
    return `${ch.title} ${ch.description ?? ''} ${chVideos.map((v) => v.title).join(' ')}`;
  });

  const allVectors = buildTfIdfVectors([seedText, ...candidateDocs]);
  const seedVec = allVectors[0];

  const scored: RelatedChannelHit[] = [];
  for (let i = 0; i < eligible.length; i++) {
    const ch = eligible[i];
    const chTokens = tokenize(candidateDocs[i]);
    const cos = cosineSimilarity(seedVec, allVectors[i + 1]);
    const jac = jaccardSimilarity(seedTokens, chTokens);
    const coWatched = coWatchedIds.has(ch.channelId);
    const combined = cos * 0.7 + jac * 0.3 + (coWatched ? 0.15 : 0);
    const sharedKeywords = [...seedTokens].filter((t) => chTokens.has(t)).slice(0, 8);

    if (combined >= minSimilarity || coWatched) {
      scored.push({
        channel: ch,
        similarityScore: Number(Math.min(1, combined).toFixed(3)),
        coWatched,
        sharedKeywords,
      });
    }
  }

  scored.sort((a, b) => b.similarityScore - a.similarityScore);
  return { seed, related: scored.slice(0, maxCandidates) };
}

export interface NicheAnalysisReport {
  query: string | null;
  relatedChannelId: string | null;
  sampleSize: number;
  topTags: string[];
  scores: NicheAnalyzerScores;
  metrics: {
    medianSubscribers: number;
    medianViews: number;
    p25Views: number;
    p75Views: number;
    avgViewsToSubsRatio: number;
    medianRpmLow: number;
    medianRpmHigh: number;
    lostAdsCount: number;
    terminatedCount: number;
  };
  cohorts: {
    newcomersCount: number;
    newcomersAvgViewsToSubs: number | null;
    establishedCount: number;
    establishedAvgViewsToSubs: number | null;
    smallBreakouts: Array<{
      channelId: string;
      handle: string | null;
      title: string;
      subscribers: number | null;
      averageViews: number | null;
      viewsToSubsRatio: number | null;
    }>;
  };
  momentum: {
    available: boolean;
    note: string;
    typicalChannelChangePct: number | null;
  };
  channels: Array<{
    channelId: string;
    handle: string | null;
    title: string;
    subscribers: number | null;
    averageViews: number | null;
    medianViews: number | null;
    viewsToSubsRatio: number | null;
    estimatedRpmLow: number | null;
    estimatedRpmHigh: number | null;
    adsenseDetected: boolean | null;
    joinedDate: string | null;
  }>;
  disclaimer: string;
}

export async function findRelatedOutliersByVideo(
  repo: ResearchRepository,
  videoIdOrUrl: string,
  options: {
    publishedAtFrom?: string;
    averageViewsRatioFrom?: number;
    subscribersFrom?: number;
    subscribersTo?: number;
    language?: string;
    size?: number;
  } = {},
) {
  const detail = await fetchVideoDetails(repo, videoIdOrUrl);
  const seed = detail.video;
  const keywords = extractTopTagsFromTitles([seed.title, ...seed.tags.slice(0, 8)], 3);
  const derivedQuery = keywords.length > 0 ? keywords.join(' ') : seed.title;

  const pre = repo.queryOutliers({ query: derivedQuery, size: 10 });
  if (pre.length < 5) {
    await crawlNiche(repo, derivedQuery, {
      maxChannels: 10,
      videosPerChannel: 30,
      window: options.publishedAtFrom ?? 'year',
      language: options.language,
    });
  }

  const hits = repo
    .queryOutliers({
      query: derivedQuery,
      publishedAtFrom: options.publishedAtFrom ?? 'year',
      averageViewsRatioFrom: options.averageViewsRatioFrom,
      subscribersFrom: options.subscribersFrom,
      subscribersTo: options.subscribersTo,
      language: options.language,
      size: (options.size ?? 25) + 1,
    })
    .filter((h) => h.videoId !== seed.videoId)
    .slice(0, options.size ?? 25);

  return { seedVideoId: seed.videoId, seedTitle: seed.title, derivedQuery, count: hits.length, hits };
}

export async function analyzeNiche(
  repo: ResearchRepository,
  input: {
    query?: string;
    relatedChannelId?: string;
    language?: string;
    maxChannels?: number;
    window?: string;
    forceCrawl?: boolean;
  },
): Promise<NicheAnalysisReport> {
  const maxChannels = Math.min(Math.max(input.maxChannels ?? 20, 5), 50);
  let channels: ChannelRecord[] = [];

  if (input.relatedChannelId) {
    const rel = await findRelatedChannels(repo, input.relatedChannelId, {
      maxCandidates: maxChannels,
    });
    channels = [rel.seed, ...rel.related.map((r) => r.channel)];
  } else if (input.query) {
    const existing = repo.queryChannels({ query: input.query, language: input.language, size: maxChannels });
    if (input.forceCrawl || existing.length < Math.min(10, maxChannels)) {
      await crawlNiche(repo, input.query, {
        maxChannels,
        videosPerChannel: 30,
        window: input.window ?? 'year',
        language: input.language,
        extractSponsors: true,
      });
    }
    channels = repo.queryChannels({ query: input.query, language: input.language, size: maxChannels });
  } else {
    channels = repo.queryChannels({ language: input.language, size: maxChannels });
  }

  const allTitles: string[] = [];
  const scoreInputs = channels.map((c) => {
    const vids = repo.getChannelVideos(c.channelId, false, 120);
    for (const v of vids) allTitles.push(v.title);
    const maxVideoViews = vids.reduce((max, v) => Math.max(max, v.views ?? 0), 0);
    return {
      channelId: c.channelId,
      handle: c.handle,
      title: c.title,
      subscribers: c.subscribers,
      averageViews: c.averageViews,
      maxVideoViews,
      estimatedRpmLow: c.estimatedRpmLow,
    };
  });

  const scores = computeNicheAnalyzerScores(scoreInputs);
  const topTags = extractTopTagsFromTitles(allTitles, 12);

  const subs = channels.map((c) => c.subscribers ?? 0).filter((v) => v > 0);
  const meds = channels.map((c) => c.medianViews ?? 0).filter((v) => v > 0);
  const vts = channels.map((c) => c.viewsToSubsRatio ?? 0).filter((v) => v > 0);
  const rpmLows = channels.map((c) => c.estimatedRpmLow ?? 0).filter((v) => v > 0);
  const rpmHighs = channels.map((c) => c.estimatedRpmHigh ?? 0).filter((v) => v > 0);

  const oneYearAgoMs = Date.now() - 365 * 24 * 60 * 60 * 1000;
  const newcomers: ChannelRecord[] = [];
  const established: ChannelRecord[] = [];
  for (const c of channels) {
    const joinedMs = c.joinedDate ? Date.parse(c.joinedDate) : NaN;
    if (Number.isFinite(joinedMs) && joinedMs >= oneYearAgoMs) {
      newcomers.push(c);
    } else if (Number.isFinite(joinedMs)) {
      established.push(c);
    }
  }

  const smallBreakouts = channels
    .filter((c) => (c.subscribers ?? Infinity) < 10_000 && (c.viewsToSubsRatio ?? 0) >= 1.0)
    .sort((a, b) => (b.viewsToSubsRatio ?? 0) - (a.viewsToSubsRatio ?? 0))
    .slice(0, 8)
    .map((c) => ({
      channelId: c.channelId,
      handle: c.handle,
      title: c.title,
      subscribers: c.subscribers,
      averageViews: c.averageViews,
      viewsToSubsRatio: c.viewsToSubsRatio,
    }));

  // Snapshot momentum check
  const changePcts: number[] = [];
  for (const c of channels) {
    const snaps = repo.getSnapshotsForChannel(c.channelId);
    if (snaps.length >= 2) {
      const oldest = snaps[0];
      const latest = snaps[snaps.length - 1];
      if (oldest.medianViews && oldest.medianViews > 0 && latest.medianViews !== null) {
        changePcts.push(((latest.medianViews - oldest.medianViews) / oldest.medianViews) * 100);
      }
    }
  }

  const lostAdsCount = channels.filter(
    (c) => c.adsenseDetected === false && c.monetizationChangedAt !== null,
  ).length;
  const terminatedCount = channels.filter((c) => c.isTerminated).length;

  return {
    query: input.query ?? null,
    relatedChannelId: input.relatedChannelId ?? null,
    sampleSize: channels.length,
    topTags,
    scores,
    metrics: {
      medianSubscribers: Math.round(median(subs)),
      medianViews: Math.round(median(meds)),
      p25Views: Math.round(percentile(meds, 25)),
      p75Views: Math.round(percentile(meds, 75)),
      avgViewsToSubsRatio: Number(mean(vts).toFixed(2)),
      medianRpmLow: Number(median(rpmLows).toFixed(2)),
      medianRpmHigh: Number(median(rpmHighs).toFixed(2)),
      lostAdsCount,
      terminatedCount,
    },
    cohorts: {
      newcomersCount: newcomers.length,
      newcomersAvgViewsToSubs:
        newcomers.length > 0
          ? Number(mean(newcomers.map((c) => c.viewsToSubsRatio ?? 0)).toFixed(2))
          : null,
      establishedCount: established.length,
      establishedAvgViewsToSubs:
        established.length > 0
          ? Number(mean(established.map((c) => c.viewsToSubsRatio ?? 0)).toFixed(2))
          : null,
      smallBreakouts,
    },
    momentum:
      changePcts.length >= 3
        ? {
            available: true,
            note: `Computed from ${changePcts.length} channels with multiple local snapshot dates.`,
            typicalChannelChangePct: Number(median(changePcts).toFixed(1)),
          }
        : {
            available: false,
            note: 'No historical snapshots yet — run watchlist_run over time to track monthly momentum.',
            typicalChannelChangePct: null,
          },
    channels: channels.map((c) => ({
      channelId: c.channelId,
      handle: c.handle,
      title: c.title,
      subscribers: c.subscribers,
      averageViews: c.averageViews,
      medianViews: c.medianViews,
      viewsToSubsRatio: c.viewsToSubsRatio,
      estimatedRpmLow: c.estimatedRpmLow,
      estimatedRpmHigh: c.estimatedRpmHigh,
      adsenseDetected: c.adsenseDetected,
      joinedDate: c.joinedDate,
    })),
    disclaimer:
      'RPM and revenue figures are heuristic estimate bands based on topic keywords and country tier (not official YouTube Analytics data).',
  };
}

export interface WatchlistRunResult {
  date: string;
  niches: Array<{
    name: string;
    isBaseline: boolean;
    newChannels: Array<{ channelId: string; handle: string | null; title: string; medianViews: number | null }>;
    movers: Array<{
      channelId: string;
      handle: string | null;
      title: string;
      prevMedianViews: number;
      currentMedianViews: number;
      changePct: number;
    }>;
    adChanges: Array<{ channelId: string; handle: string | null; title: string; adsenseDetected: boolean | null }>;
    terminated: Array<{ channelId: string; handle: string | null; title: string }>;
  }>;
  digestPath: string | null;
}

export async function runWatchlist(
  repo: ResearchRepository,
  options: { nicheName?: string; workspaceDir?: string } = {},
): Promise<WatchlistRunResult> {
  const today = new Date().toISOString().slice(0, 10);
  const nowIso = new Date().toISOString();

  // Sync optional watchlist/config.json from workspaceDir if present
  if (options.workspaceDir) {
    const configPath = join(options.workspaceDir, 'watchlist', 'config.json');
    if (existsSync(configPath)) {
      try {
        const raw = JSON.parse(readFileSync(configPath, 'utf8')) as {
          niches?: Array<{ name: string; search: Record<string, unknown> }>;
        };
        for (const n of raw.niches ?? []) {
          const query = Array.isArray(n.search?.query)
            ? String(n.search.query[0] ?? n.name)
            : String(n.search?.query ?? n.name);
          const existing = repo.getWatchlistConfig(n.name);
          repo.saveWatchlistConfig({
            name: n.name,
            search: {
              query,
              publishedAtFrom: (n.search?.publishedAtFrom as RecencyToken) ?? 'month',
              maxChannels: Number(n.search?.size ?? 15),
              videosPerChannel: 30,
            },
            lastRunAt: existing?.lastRunAt ?? null,
          });
        }
      } catch {
        // Ignore malformed workspace config
      }
    }
  }

  let configs: WatchlistConfig[] = options.nicheName
    ? (() => {
        const c = repo.getWatchlistConfig(options.nicheName);
        return c ? [c] : [];
      })()
    : repo.listWatchlistConfigs();

  const results: WatchlistRunResult['niches'] = [];

  for (const cfg of configs) {
    const isBaseline = !cfg.lastRunAt;
    const prevRunIso = cfg.lastRunAt;

    await crawlNiche(repo, cfg.search.query, {
      maxChannels: cfg.search.maxChannels ?? 15,
      videosPerChannel: cfg.search.videosPerChannel ?? 30,
      window: cfg.search.publishedAtFrom ?? 'month',
      excludeNiche: cfg.search.excludeNiche,
      forceRefresh: !isBaseline,
    });

    const channels = repo.queryChannels({
      query: cfg.search.query,
      size: cfg.search.maxChannels ?? 20,
    });

    const newChannels: WatchlistRunResult['niches'][0]['newChannels'] = [];
    const movers: WatchlistRunResult['niches'][0]['movers'] = [];
    const adChanges: WatchlistRunResult['niches'][0]['adChanges'] = [];
    const terminated: WatchlistRunResult['niches'][0]['terminated'] = [];

    for (const ch of channels) {
      if (!isBaseline && prevRunIso && ch.firstSeenAt > prevRunIso) {
        newChannels.push({
          channelId: ch.channelId,
          handle: ch.handle,
          title: ch.title,
          medianViews: ch.medianViews,
        });
      }

      const snaps = repo.getSnapshotsForChannel(ch.channelId);
      if (!isBaseline && snaps.length >= 2) {
        const prev = snaps[snaps.length - 2];
        const curr = snaps[snaps.length - 1];
        if (prev.medianViews && prev.medianViews > 0 && curr.medianViews !== null) {
          const pct = ((curr.medianViews - prev.medianViews) / prev.medianViews) * 100;
          if (pct > 50) {
            movers.push({
              channelId: ch.channelId,
              handle: ch.handle,
              title: ch.title,
              prevMedianViews: Math.round(prev.medianViews),
              currentMedianViews: Math.round(curr.medianViews),
              changePct: Number(pct.toFixed(1)),
            });
          }
        }
        if (
          prev.adsenseDetected !== null &&
          curr.adsenseDetected !== null &&
          prev.adsenseDetected !== curr.adsenseDetected
        ) {
          adChanges.push({
            channelId: ch.channelId,
            handle: ch.handle,
            title: ch.title,
            adsenseDetected: curr.adsenseDetected,
          });
        }
        if (!prev.isTerminated && curr.isTerminated) {
          terminated.push({
            channelId: ch.channelId,
            handle: ch.handle,
            title: ch.title,
          });
        }
      }
    }

    repo.saveWatchlistConfig({ ...cfg, lastRunAt: nowIso });
    results.push({ name: cfg.name, isBaseline, newChannels, movers, adChanges, terminated });
  }

  let digestPath: string | null = null;
  if (options.workspaceDir && results.length > 0) {
    const dir = join(options.workspaceDir, 'watchlist');
    mkdirSync(dir, { recursive: true });
    digestPath = join(dir, `${today}.md`);
    const lines: string[] = [`# Watchlist Digest: ${today}`, ''];
    for (const r of results) {
      lines.push(`## ${r.name}${r.isBaseline ? ' (baseline run)' : ''}`);
      lines.push(`- New channels: ${r.newChannels.length}`);
      for (const c of r.newChannels) lines.push(`  - ${c.handle ?? c.title} (median ${c.medianViews ?? 'n/a'})`);
      lines.push(`- Movers (>50% median jump): ${r.movers.length}`);
      for (const m of r.movers) lines.push(`  - ${m.handle ?? m.title}: ${m.prevMedianViews} -> ${m.currentMedianViews} (+${m.changePct}%)`);
      lines.push(`- AdSense changes: ${r.adChanges.length}`);
      lines.push(`- Newly terminated: ${r.terminated.length}`);
      lines.push('');
    }
    writeFileSync(digestPath, lines.join('\n'), 'utf8');
  }

  return { date: today, niches: results, digestPath };
}
