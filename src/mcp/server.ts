import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { LocalDatabase } from '../db/database.js';
import { ResearchRepository } from '../db/repository.js';
import {
  fetchChannelShorts,
  fetchChannelWithVideos,
  fetchVideoComments,
  fetchVideoDetails,
  fetchVideoTranscript,
} from '../youtube/fetchers.js';
import {
  analyzeNiche,
  crawlNiche,
  crawlSeedSnowball,
  findRelatedChannels,
  findRelatedOutliersByVideo,
  runWatchlist,
} from '../analytics/crawler.js';
import { aggregateTitleFormulas } from '../analytics/formulas.js';
import { analyzeThumbnailMetrics, buildThumbnailContactSheet } from '../analytics/thumbnails.js';
import { getVideoHeatmapAnalysis } from '../analytics/heatmap.js';
import { mineSearchDemand } from '../analytics/demand.js';
import { mineCommentsBatch } from '../analytics/comments.js';
import { computeVideoVelocity } from '../analytics/velocity.js';
import { clusterVideosByTopic } from '../analytics/clustering.js';
import { compareChannels } from '../analytics/benchmark.js';
import { getPackageVersion } from '../version.js';

const stringOrFirst = z.union([z.string(), z.array(z.string()).min(1)]).transform((v) =>
  Array.isArray(v) ? v[0] : v,
);

function jsonContent(payload: unknown) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }],
  };
}

function errorContent(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return {
    content: [{ type: 'text' as const, text: JSON.stringify({ error: message }) }],
    isError: true,
  };
}

export async function startMcpServer(): Promise<void> {
  const database = new LocalDatabase();
  const repo = new ResearchRepository(database);

  const server = new McpServer({
    name: 'yt-research-local',
    version: getPackageVersion(),
  });

  server.tool(
    'get_index_stats',
    'Free local SQLite index stats: channel/video/outlier/sponsor/snapshot counts and database path. Zero credits.',
    {},
    async () => {
      try {
        return jsonContent({
          credits: 'unlimited (local, 0 cost)',
          ...repo.getIndexStats(),
        });
      } catch (err) {
        return errorContent(err);
      }
    },
  );

  server.tool(
    'get_channel',
    'Fetch a YouTube channel profile plus up to 120 long-form videos with computed outlier ratios, z-scores, heuristic RPM/revenue bands, and detected links/sponsors.',
    {
      channel: z.string().describe('YouTube channel ID (UC...), @handle, or channel URL'),
      maxVideos: z.number().int().min(5).max(120).optional().describe('Max long-form videos to fetch (default 120)'),
      forceRefresh: z.boolean().optional().describe('Bypass 6-hour SQLite cache'),
    },
    async ({ channel, maxVideos, forceRefresh }) => {
      try {
        const res = await fetchChannelWithVideos(repo, channel, { maxVideos, forceRefresh });
        return jsonContent({
          source: res.source,
          terminated: Boolean(res.terminated),
          channel: res.channel,
          videosCount: res.videos.length,
          videos: res.videos,
        });
      } catch (err) {
        return errorContent(err);
      }
    },
  );

  server.tool(
    'get_channel_videos',
    'Alias for get_channel: returns channel stats and up to 120 long-form videos with outlier ratios and z-scores.',
    {
      channel: z.string().describe('YouTube channel ID (UC...), @handle, or channel URL'),
      maxVideos: z.number().int().min(5).max(120).optional(),
      forceRefresh: z.boolean().optional(),
    },
    async ({ channel, maxVideos, forceRefresh }) => {
      try {
        const res = await fetchChannelWithVideos(repo, channel, { maxVideos, forceRefresh });
        return jsonContent({
          source: res.source,
          channel: res.channel,
          videosCount: res.videos.length,
          videos: res.videos,
        });
      } catch (err) {
        return errorContent(err);
      }
    },
  );

  server.tool(
    'get_channel_shorts',
    'Fetch a sample of Shorts for a YouTube channel with computed outlier ratios.',
    {
      channel: z.string().describe('YouTube channel ID (UC...), @handle, or channel URL'),
      limit: z.number().int().min(5).max(80).optional().describe('Max Shorts to fetch (default 40)'),
    },
    async ({ channel, limit }) => {
      try {
        return jsonContent(await fetchChannelShorts(repo, channel, limit ?? 40));
      } catch (err) {
        return errorContent(err);
      }
    },
  );

  server.tool(
    'get_video',
    'Fetch exact video metadata (publish date, full description, tags, views, likes, audio language) and detect sponsor/affiliate/product links.',
    {
      videoId: z.string().describe('YouTube 11-char video ID or full URL'),
    },
    async ({ videoId }) => {
      try {
        return jsonContent(await fetchVideoDetails(repo, videoId));
      } catch (err) {
        return errorContent(err);
      }
    },
  );

  server.tool(
    'get_video_transcript',
    'Fetch timed video transcript events (with json3 fallback) and extract spoken sponsor mentions with timestamps.',
    {
      videoId: z.string().describe('YouTube 11-char video ID or full URL'),
      maxSeconds: z.number().int().min(10).max(18000).optional().describe('Limit transcript to first N seconds (e.g. 45 for hooks)'),
    },
    async ({ videoId, maxSeconds }) => {
      try {
        return jsonContent(await fetchVideoTranscript(videoId, { maxSeconds }));
      } catch (err) {
        return errorContent(err);
      }
    },
  );

  server.tool(
    'get_video_comments',
    'Fetch up to 100 top comments for a video, deduplicated with likes and owner flag.',
    {
      videoId: z.string().describe('YouTube 11-char video ID or full URL'),
      limit: z.number().int().min(1).max(200).optional().describe('Max comments (default 100)'),
    },
    async ({ videoId, limit }) => {
      try {
        return jsonContent(await fetchVideoComments(videoId, limit ?? 100));
      } catch (err) {
        return errorContent(err);
      }
    },
  );

  server.tool(
    'crawl_niche',
    'Crawl YouTube on demand for a topic/niche, index channels + videos + outlier ratios + sponsor links into the local SQLite database.',
    {
      query: z.string().describe('Topic or niche keyword to crawl'),
      maxChannels: z.number().int().min(1).max(50).optional().describe('Max channels to crawl (default 15)'),
      videosPerChannel: z.number().int().min(10).max(120).optional().describe('Videos per channel (default 35)'),
      window: z.enum(['month', 'trimester', 'semester', 'year']).optional().describe('Recency window (default year)'),
      language: z.string().optional().describe('ISO language code hint (e.g. en, vi, es)'),
      excludeNiche: z.array(z.string()).optional().describe('Keywords to exclude'),
      forceRefresh: z.boolean().optional(),
    },
    async (args) => {
      try {
        return jsonContent(await crawlNiche(repo, args.query, args));
      } catch (err) {
        return errorContent(err);
      }
    },
  );

  server.tool(
    'search_channels',
    'Search indexed channels with rich filters (subs, median views, views/subs ratio, revenue band, adsense, terminated, language, relatedChannelId). Auto-crawls when query yields <5 local matches.',
    {
      query: stringOrFirst.optional(),
      language: stringOrFirst.optional().describe('Filter by detected ISO language code (e.g. en, vi, es, pt)'),
      relatedChannelId: stringOrFirst.optional().describe('Optional seed channel ID or @handle to restrict results to similar channels'),
      publishedAtFrom: z.string().optional().describe('month|trimester|semester|year or ISO date (filters channels with a video published since then)'),
      joinedDateFrom: z.string().optional().describe('month|trimester|semester|year or ISO date'),
      subscribersFrom: z.number().optional(),
      subscribersTo: z.number().optional(),
      averageViewsFrom: z.number().optional(),
      averageViewsTo: z.number().optional(),
      medianViewsFrom: z.number().optional(),
      medianViewsTo: z.number().optional(),
      avgViewsToSubscribersRatioFrom: z.number().optional(),
      avgViewsToSubscribersRatioTo: z.number().optional(),
      revenueMonthlyEstimationFrom: z.number().optional(),
      monetizationAdsense: z.boolean().optional(),
      monetizationChanged: z.boolean().optional(),
      terminated: z.boolean().optional(),
      faceless: z.boolean().optional().describe('Filter heuristic faceless channels'),
      madeWithAi: z.boolean().optional().describe('Filter heuristic AI-production channels'),
      excludeNiche: z.array(z.string()).optional(),
      sortBy: z.enum(['foundAt', 'subscribers', 'medianViews', 'averageViews', 'viewsToSubs']).optional(),
      sortOrder: z.enum(['asc', 'desc']).optional(),
      size: z.number().int().min(1).max(100).optional(),
      from: z.number().int().min(0).optional(),
      fresh: z.boolean().optional().describe('Force live crawl before querying'),
    },
    async ({ fresh, relatedChannelId, ...filters }) => {
      try {
        if (relatedChannelId && relatedChannelId.trim()) {
          const rel = await findRelatedChannels(repo, relatedChannelId.trim(), {
            maxCandidates: Math.min(Math.max(filters.size ?? 20, 5), 30),
            subscribersFrom: filters.subscribersFrom,
            subscribersTo: filters.subscribersTo,
          });
          const relIds = new Set(rel.related.map((r) => r.channel.channelId));
          const hits = repo
            .queryChannels({ ...filters, size: 100 })
            .filter((ch) => relIds.has(ch.channelId))
            .slice(0, filters.size ?? 20);
          return jsonContent({
            seedChannelId: rel.seed.channelId,
            relatedCandidatesCount: relIds.size,
            count: hits.length,
            disclaimer: 'RPM, revenue, and AdSense fields are local heuristic estimates/hints.',
            hits,
          });
        }
        if (filters.query && !filters.query.trim().startsWith('@')) {
          const pre = repo.queryChannels(filters);
          if (fresh || pre.length < 5) {
            await crawlNiche(repo, filters.query, {
              maxChannels: 12,
              videosPerChannel: 30,
              window: filters.publishedAtFrom ?? 'year',
              language: filters.language,
              excludeNiche: filters.excludeNiche,
            });
          }
        } else if (filters.query && filters.query.trim().startsWith('@')) {
          const pre = repo.getChannelByIdOrHandle(filters.query.trim());
          if (!pre || fresh) {
            await fetchChannelWithVideos(repo, filters.query.trim(), { maxVideos: 40, forceRefresh: fresh });
          }
        }
        const hits = repo.queryChannels(filters);
        return jsonContent({
          count: hits.length,
          disclaimer: 'RPM, revenue, and AdSense fields are local heuristic estimates/hints.',
          hits,
        });
      } catch (err) {
        return errorContent(err);
      }
    },
  );

  server.tool(
    'search_related_channels',
    'Find competitor/similar channels to a seed channel by keyword search + content token overlap.',
    {
      channel: z.string().describe('Seed channel ID (UC...), @handle, or URL'),
      maxCandidates: z.number().int().min(3).max(30).optional(),
      subscribersFrom: z.number().optional(),
      subscribersTo: z.number().optional(),
      minSimilarity: z.number().min(0).max(1).optional(),
    },
    async (args) => {
      try {
        return jsonContent(
          await findRelatedChannels(repo, args.channel, {
            maxCandidates: args.maxCandidates,
            subscribersFrom: args.subscribersFrom,
            subscribersTo: args.subscribersTo,
            minSimilarity: args.minSimilarity,
          }),
        );
      } catch (err) {
        return errorContent(err);
      }
    },
  );

  server.tool(
    'search_outliers',
    'Search videos ranked by outlier ratio (views / channel average) with wildcard titlePattern, subscriber ceiling, language, and duration filters. Auto-crawls if local matches <5.',
    {
      query: stringOrFirst.optional(),
      language: stringOrFirst.optional().describe('Filter by audio or channel primary language (e.g. en, vi, es, pt)'),
      publishedAtFrom: z.string().optional().describe('month|trimester|semester|year or ISO date'),
      averageViewsRatioFrom: z.number().optional(),
      averageViewsRatioTo: z.number().optional(),
      viewCountFrom: z.number().optional(),
      viewCountTo: z.number().optional(),
      subscribersFrom: z.number().optional(),
      subscribersTo: z.number().optional(),
      durationFrom: z.number().optional(),
      durationTo: z.number().optional(),
      isShort: z.boolean().optional(),
      titlePattern: z.string().optional().describe('Wildcard pattern like "Why * Failed"'),
      excludeKeyword: z.array(z.string()).optional(),
      sortBy: z.enum(['averageViewsRatio', 'views', 'publishedAt', 'zScore']).optional(),
      sortOrder: z.enum(['asc', 'desc']).optional(),
      size: z.number().int().min(1).max(100).optional(),
      from: z.number().int().min(0).optional(),
      fresh: z.boolean().optional(),
    },
    async ({ fresh, ...filters }) => {
      try {
        if (filters.query) {
          const pre = repo.queryOutliers({ ...filters, size: 10 });
          if (fresh || pre.length < 5) {
            await crawlNiche(repo, filters.query, {
              maxChannels: 12,
              videosPerChannel: 30,
              window: filters.publishedAtFrom ?? 'year',
              excludeNiche: filters.excludeKeyword,
            });
          }
        }
        const hits = repo.queryOutliers(filters);
        return jsonContent({ count: hits.length, hits });
      } catch (err) {
        return errorContent(err);
      }
    },
  );

  server.tool(
    'search_related_outliers',
    'Find outliers from channels similar to a seed channel, videos matching a seed videoId, or videos matching a title/keyword query.',
    {
      relatedChannelId: stringOrFirst.optional().describe('Seed channel ID or @handle'),
      videoId: z.string().optional().describe('Seed YouTube video ID or URL'),
      title: z.string().optional().describe('Topic or title query to match'),
      language: stringOrFirst.optional(),
      publishedAtFrom: z.string().optional(),
      averageViewsRatioFrom: z.number().optional(),
      subscribersFrom: z.number().optional(),
      subscribersTo: z.number().optional(),
      size: z.number().int().min(1).max(60).optional(),
    },
    async (args) => {
      try {
        if (args.videoId) {
          return jsonContent(
            await findRelatedOutliersByVideo(repo, args.videoId, {
              publishedAtFrom: args.publishedAtFrom,
              averageViewsRatioFrom: args.averageViewsRatioFrom,
              subscribersFrom: args.subscribersFrom,
              subscribersTo: args.subscribersTo,
              language: args.language,
              size: args.size,
            }),
          );
        }
        if (args.relatedChannelId) {
          const rel = await findRelatedChannels(repo, args.relatedChannelId, {
            maxCandidates: 12,
            subscribersFrom: args.subscribersFrom,
            subscribersTo: args.subscribersTo,
          });
          const channelIds = rel.related.map((r) => r.channel.channelId);
          if (channelIds.length === 0) return jsonContent({ count: 0, hits: [] });
          const hits = repo.queryOutliers({
            channelIds,
            language: args.language,
            publishedAtFrom: args.publishedAtFrom ?? 'year',
            averageViewsRatioFrom: args.averageViewsRatioFrom ?? 1.3,
            size: args.size ?? 30,
          });
          return jsonContent({
            seedChannelId: rel.seed.channelId,
            relatedChannelsCount: channelIds.length,
            count: hits.length,
            hits,
          });
        }
        if (args.title) {
          const pre = repo.queryOutliers({ query: args.title, language: args.language, size: 10 });
          if (pre.length < 5) {
            await crawlNiche(repo, args.title, { maxChannels: 10, videosPerChannel: 30, language: args.language, window: args.publishedAtFrom ?? 'year' });
          }
          const hits = repo.queryOutliers({
            query: args.title,
            language: args.language,
            publishedAtFrom: args.publishedAtFrom,
            averageViewsRatioFrom: args.averageViewsRatioFrom,
            subscribersFrom: args.subscribersFrom,
            subscribersTo: args.subscribersTo,
            size: args.size ?? 25,
          });
          return jsonContent({ count: hits.length, hits });
        }
        return jsonContent({ count: 0, hits: [], note: 'Provide relatedChannelId, videoId, or title' });
      } catch (err) {
        return errorContent(err);
      }
    },
  );

  server.tool(
    'search_sponsors',
    'Aggregate detected sponsors, affiliate programs, courses, products, newsletters, communities, or services across crawled channels in a niche.',
    {
      query: z.string().optional(),
      type: z.enum(['sponsored', 'affiliate', 'product', 'services', 'newsletter', 'community', 'course']).optional(),
      subscribersFrom: z.number().optional(),
      subscribersTo: z.number().optional(),
      size: z.number().int().min(1).max(100).optional(),
      fresh: z.boolean().optional(),
    },
    async ({ fresh, ...filters }) => {
      try {
        if (filters.query) {
          const pre = repo.querySponsors(filters);
          if (fresh || pre.length < 3) {
            await crawlNiche(repo, filters.query, {
              maxChannels: 12,
              videosPerChannel: 25,
              extractSponsors: true,
            });
          }
        }
        const brands = repo.querySponsors(filters);
        return jsonContent({
          count: brands.length,
          note: 'Counts are lower bounds extracted from cached About/video descriptions and transcript sponsor reads.',
          brands,
        });
      } catch (err) {
        return errorContent(err);
      }
    },
  );

  server.tool(
    'analyze_niche',
    'Compute niche statistics and Market Size / Unsaturated / Profitable scores (0-100) from indexed or freshly crawled channels.',
    {
      query: z.string().optional(),
      relatedChannelId: z.string().optional(),
      language: z.string().optional().describe('ISO language code filter (e.g. en, vi)'),
      maxChannels: z.number().int().min(5).max(50).optional(),
      window: z.enum(['month', 'trimester', 'semester', 'year']).optional(),
      forceCrawl: z.boolean().optional(),
    },
    async (args) => {
      try {
        return jsonContent(await analyzeNiche(repo, args));
      } catch (err) {
        return errorContent(err);
      }
    },
  );

  server.tool(
    'search_trending_formats',
    'Cluster indexed outlier titles into reusable title formulas ([Amount], [Timeframe], [Number]) with click triggers, doc counts, and example videos.',
    {
      query: z.string().optional(),
      publishedAtFrom: z.string().optional(),
      minCount: z.number().int().min(1).max(20).optional(),
      minAvgRatio: z.number().min(0).optional(),
      size: z.number().int().min(1).max(50).optional(),
      fresh: z.boolean().optional(),
    },
    async ({ query, publishedAtFrom, minCount, minAvgRatio, size, fresh }) => {
      try {
        if (query) {
          const pre = repo.queryOutliers({ query, size: 15 });
          if (fresh || pre.length < 10) {
            await crawlNiche(repo, query, { maxChannels: 12, videosPerChannel: 35, window: publishedAtFrom ?? 'year' });
          }
        }
        const videos = repo.queryOutliers({
          query,
          publishedAtFrom: publishedAtFrom ?? 'year',
          size: 100,
        });
        const formulas = aggregateTitleFormulas(videos, {
          minCount: minCount ?? 2,
          minAvgRatio: minAvgRatio ?? 0,
          size: size ?? 15,
        });
        return jsonContent({
          sampleVideos: videos.length,
          count: formulas.length,
          formulas,
        });
      } catch (err) {
        return errorContent(err);
      }
    },
  );

  server.tool(
    'build_thumbnail_sheet',
    'Download YouTube mqdefault thumbnails and stitch a numbered contact sheet PNG (with HTML fallback) for visual analysis.',
    {
      videoIds: z.array(z.string()).min(1).max(60).describe('List of 11-char YouTube video IDs'),
      outputPath: z.string().optional().describe('Optional PNG output path'),
    },
    async ({ videoIds, outputPath }) => {
      try {
        return jsonContent(await buildThumbnailContactSheet(videoIds, outputPath));
      } catch (err) {
        return errorContent(err);
      }
    },
  );

  server.tool(
    'watchlist_run',
    'Run saved niche watchlists (or sync watchlist/config.json from workspaceDir), detecting new channels, >50% median-view movers, ad changes, and terminations.',
    {
      nicheName: z.string().optional(),
      workspaceDir: z.string().optional(),
    },
    async (args) => {
      try {
        return jsonContent(await runWatchlist(repo, args));
      } catch (err) {
        return errorContent(err);
      }
    },
  );

  server.tool(
    'get_video_heatmap',
    'Extract YouTube Most Replayed retention heatmap peaks/valleys and chapters aligned with verbatim transcript quotes and exact &t= links.',
    {
      videoId: z.string().describe('YouTube 11-char video ID or URL'),
    },
    async ({ videoId }) => {
      try {
        return jsonContent(await getVideoHeatmapAnalysis(videoId));
      } catch (err) {
        return errorContent(err);
      }
    },
  );

  server.tool(
    'get_search_autocomplete',
    'Measure real YouTube search demand via Autocomplete suggestions (supports en/vi/es/pt expansion and region gl like MX, ES, BR), intent classification, and local supply cross-check.',
    {
      query: z.string().describe('Seed search keyword'),
      lang: z.string().optional().describe('ISO language code (e.g. en, vi, es, pt)'),
      gl: z.string().optional().describe('ISO country code for region targeting (e.g. MX, ES, BR, US, VN)'),
      expand: z.boolean().optional().describe('Expand with modifiers/alphabet (default true)'),
    },
    async ({ query, lang, gl, expand }) => {
      try {
        return jsonContent(await mineSearchDemand(repo, query, { lang, gl, expand }));
      } catch (err) {
        return errorContent(err);
      }
    },
  );

  server.tool(
    'mine_comments_batch',
    'Batch-mine and classify comments across up to 15 videos into top-liked questions, objections, requests, and repeated 2-3 word N-grams (filters spam and creator replies).',
    {
      videoIds: z.array(z.string()).optional().describe('Explicit list of video IDs'),
      channel: z.string().optional().describe('Channel handle or UC ID (picks top outliers + newest)'),
      query: z.string().optional().describe('Topic query to pick local outliers'),
      maxVideos: z.number().int().min(1).max(15).optional(),
      commentsPerVideo: z.number().int().min(10).max(100).optional(),
    },
    async (args) => {
      try {
        return jsonContent(await mineCommentsBatch(repo, args));
      } catch (err) {
        return errorContent(err);
      }
    },
  );

  server.tool(
    'get_video_velocity',
    'Compute Views Per Hour (VPH) and channel-relative velocity ratios to separate rising breakouts (<=14d) from evergreen winners (>=90d).',
    {
      query: z.string().optional(),
      channel: z.string().optional().describe('Analyze velocity for one channel'),
      language: z.string().optional(),
      crawlChannels: z.number().int().min(0).max(20).optional(),
      size: z.number().int().min(1).max(100).optional(),
    },
    async ({ query, channel, language, crawlChannels, size }) => {
      try {
        if (channel) {
          const res = await fetchChannelWithVideos(repo, channel, { maxVideos: 60 });
          const hits = repo.queryOutliers({ channelIds: [res.channel.channelId], size: size ?? 60 });
          return jsonContent(computeVideoVelocity(hits));
        }
        if (query && (crawlChannels ?? 0) > 0) {
          await crawlNiche(repo, query, { maxChannels: crawlChannels, videosPerChannel: 30, language });
        }
        const hits = repo.queryOutliers({ query, language, size: size ?? 80 });
        return jsonContent(computeVideoVelocity(hits));
      } catch (err) {
        return errorContent(err);
      }
    },
  );

  server.tool(
    'compare_channels',
    'Benchmark a target channel against competitors (auto-discovered via watch_next_feed co-watching + TF-IDF if omitted): metrics table, optimal duration-bucket matrix, and topic/formula gaps.',
    {
      targetChannel: z.string().describe('Target channel ID, @handle, or URL'),
      competitors: z.array(z.string()).optional().describe('Optional explicit competitor handles/IDs'),
      maxCompetitors: z.number().int().min(1).max(10).optional(),
    },
    async ({ targetChannel, competitors, maxCompetitors }) => {
      try {
        return jsonContent(
          await compareChannels(repo, targetChannel, {
            competitorInputs: competitors,
            maxCompetitors,
          }),
        );
      } catch (err) {
        return errorContent(err);
      }
    },
  );

  server.tool(
    'analyze_thumbnails_metrics',
    'Quantitatively measure thumbnail brightness, contrast, saturation, tone, and dominant hex colors via sharp, comparing outliers vs baseline videos.',
    {
      videoIds: z.array(z.string()).optional(),
      channel: z.string().optional(),
      query: z.string().optional(),
      maxVideos: z.number().int().min(1).max(40).optional(),
    },
    async (args) => {
      try {
        return jsonContent(await analyzeThumbnailMetrics(repo, args));
      } catch (err) {
        return errorContent(err);
      }
    },
  );

  server.tool(
    'cluster_niche_topics',
    'Cluster indexed videos into semantic-like topic groups using zero-dependency TF-IDF cosine similarity, showing win rate, flop rate, and avg outlier ratio per cluster.',
    {
      query: z.string().optional(),
      channel: z.string().optional(),
      language: z.string().optional(),
      similarityThreshold: z.number().min(0.05).max(0.8).optional(),
      maxClusters: z.number().int().min(2).max(20).optional(),
      size: z.number().int().min(5).max(100).optional(),
    },
    async ({ query, channel, language, similarityThreshold, maxClusters, size }) => {
      try {
        let channelIds: string[] | undefined;
        if (channel) {
          const res = await fetchChannelWithVideos(repo, channel, { maxVideos: 60 });
          channelIds = [res.channel.channelId];
        }
        const videos = repo.queryOutliers({ query, channelIds, language, size: size ?? 80 });
        return jsonContent(clusterVideosByTopic(videos, { similarityThreshold, maxClusters }));
      } catch (err) {
        return errorContent(err);
      }
    },
  );

  server.tool(
    'crawl_seed_list',
    'Bulk-crawl a seed list of channels (from seeds[] or a local .txt/.csv/.json file) and optionally snowball 1 hop via YouTube watch_next_feed co-watched neighbours.',
    {
      seeds: z.array(z.string()).optional().describe('List of @handles, UC IDs, or channel URLs'),
      filePath: z.string().optional().describe('Path to a .txt, .csv, or .json seed list file'),
      videosPerChannel: z.number().int().min(10).max(120).optional(),
      snowballDepth: z.number().int().min(0).max(1).optional().describe('0 = seeds only, 1 = expand via watch_next_feed (default 1)'),
      maxSnowball: z.number().int().min(0).max(80).optional().describe('Max neighbour channels to crawl (default 30)'),
      language: z.string().optional().describe('Optional ISO language filter for snowball channels (e.g. es, pt, en, vi)'),
      extractSponsors: z.boolean().optional(),
      forceRefresh: z.boolean().optional(),
    },
    async (args) => {
      try {
        return jsonContent(await crawlSeedSnowball(repo, args));
      } catch (err) {
        return errorContent(err);
      }
    },
  );

  const transport = new StdioServerTransport();
  await server.connect(transport);

  let closed = false;
  const closeSafely = () => {
    if (closed) return;
    closed = true;
    try {
      database.close();
    } catch {
      // Ignore close errors during shutdown
    }
  };

  server.server.onclose = closeSafely;
  process.once('SIGINT', () => {
    closeSafely();
    process.exit(0);
  });
  process.once('SIGTERM', () => {
    closeSafely();
    process.exit(0);
  });
  process.stdin.once('end', closeSafely);
  process.stdin.once('close', closeSafely);
}
