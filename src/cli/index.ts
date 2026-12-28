#!/usr/bin/env node
import { Command } from 'commander';
import { LocalDatabase } from '../db/database.js';
import { ResearchRepository } from '../db/repository.js';
import {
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
import { startMcpServer } from '../mcp/server.js';
import { getPackageVersion } from '../version.js';
import type { RecencyToken, SponsorType } from '../types.js';

function parseIntOpt(value: string, label: string, min = 0, max = 1_000_000): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error(`Invalid ${label}: "${value}" (expected integer between ${min} and ${max})`);
  }
  return n;
}

function parseNumOpt(value: string, label: string, min = 0, max = 1_000_000_000): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n < min || n > max) {
    throw new Error(`Invalid ${label}: "${value}" (expected finite number between ${min} and ${max})`);
  }
  return n;
}

function fmtNum(n: number | null | undefined): string {
  if (n === null || n === undefined) return 'n/a';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(Math.round(n));
}

function createRepo() {
  const db = new LocalDatabase();
  const repo = new ResearchRepository(db);
  return { db, repo };
}

const program = new Command();

program
  .name('yt-research')
  .description('Zero-credit local YouTube Research MCP server and CLI (youtubei.js + SQLite)')
  .version(getPackageVersion());

program
  .command('mcp')
  .description('Start the stdio MCP server (for Claude Code, Cursor, Antigravity, Codex)')
  .action(async () => {
    await startMcpServer();
  });

program
  .command('stats')
  .description('Show local SQLite index statistics')
  .option('--json', 'Output JSON')
  .action((opts) => {
    const { db, repo } = createRepo();
    try {
      const stats = repo.getIndexStats();
      if (opts.json) {
        console.log(JSON.stringify(stats, null, 2));
      } else {
        console.log(`DB path:    ${stats.dbPath}`);
        console.log(`Channels:   ${stats.channelsCount}`);
        console.log(`Videos:     ${stats.videosCount} (Shorts: ${stats.shortsCount})`);
        console.log(`Outliers:   ${stats.outliersCount}`);
        console.log(`Sponsors:   ${stats.sponsorsCount}`);
        console.log(`Snapshots:  ${stats.snapshotsCount}`);
        console.log(`Watchlists: ${stats.watchlistCount}`);
      }
    } finally {
      db.close();
    }
  });

program
  .command('channel <handleOrId>')
  .description('Fetch channel stats, RPM/revenue estimate band, and video outlier ratios')
  .option('--videos <n>', 'Max long-form videos to fetch', '30')
  .option('--refresh', 'Bypass local SQLite cache')
  .option('--json', 'Output JSON')
  .action(async (handleOrId, opts) => {
    const { db, repo } = createRepo();
    try {
      const res = await fetchChannelWithVideos(repo, handleOrId, {
        maxVideos: parseIntOpt(opts.videos, '--videos', 5, 120),
        forceRefresh: Boolean(opts.refresh),
      });
      if (opts.json) {
        console.log(JSON.stringify(res, null, 2));
        return;
      }
      const c = res.channel;
      console.log(`# ${c.title} (${c.handle ?? c.channelId}) [${res.source}]`);
      console.log(`Subscribers: ${fmtNum(c.subscribers)} | Avg: ${fmtNum(c.averageViews)} | Median: ${fmtNum(c.medianViews)} (90d: ${fmtNum(c.recentMedianViews)}) | Views/Subs: ${c.viewsToSubsRatio ?? 'n/a'} | Lang: ${c.primaryLanguage ?? 'n/a'}`);
      console.log(`Outliers: ${c.positiveOutliersCount}/${res.videos.length} | AdSense hint: ${c.adsenseDetected === null ? 'unknown' : c.adsenseDetected} | Faceless: ${c.isFaceless ?? 'unknown'} | AI: ${c.madeWithAi ?? 'unknown'}`);
      console.log(`Est. RPM band: $${c.estimatedRpmLow ?? '?'}-$${c.estimatedRpmHigh ?? '?'} | Est. monthly rev: $${fmtNum(c.estimatedMonthlyRevenueLow)}-$${fmtNum(c.estimatedMonthlyRevenueHigh)} (heuristic)`);
      console.log('\nTop videos by outlier ratio:');
      const top = [...res.videos]
        .sort((a, b) => (b.averageViewsRatio ?? 0) - (a.averageViewsRatio ?? 0))
        .slice(0, 12);
      for (const v of top) {
        console.log(`  [avg ${v.averageViewsRatio ?? '?'}x | med ${v.medianViewsRatio ?? '?'}x] ${fmtNum(v.views).padStart(7)} | ${v.videoId} | ${v.title} (${v.publishedText ?? 'n/a'})`);
      }
    } finally {
      db.close();
    }
  });

program
  .command('video <videoIdOrUrl>')
  .description('Inspect video metadata, sponsors, optional transcript and comments')
  .option('--transcript', 'Fetch transcript + spoken sponsors')
  .option('--hook', 'Fetch first 45 seconds of transcript only')
  .option('--comments', 'Fetch top comments')
  .option('--json', 'Output JSON')
  .action(async (videoIdOrUrl, opts) => {
    const { db, repo } = createRepo();
    try {
      const detail = await fetchVideoDetails(repo, videoIdOrUrl);
      const transcript =
        opts.transcript || opts.hook
          ? await fetchVideoTranscript(videoIdOrUrl, { maxSeconds: opts.hook ? 45 : undefined })
          : null;
      const comments = opts.comments ? await fetchVideoComments(videoIdOrUrl, 30) : null;

      if (opts.json) {
        console.log(JSON.stringify({ detail, transcript, comments }, null, 2));
        return;
      }

      const v = detail.video;
      console.log(`# ${v.title}`);
      console.log(`URL: ${detail.videoUrl}`);
      console.log(`Views: ${fmtNum(v.views)} | Likes: ${fmtNum(v.likes)} | Duration: ${v.durationSeconds ?? '?'}s | Published: ${v.publishedAt ?? 'n/a'} | Audio: ${v.defaultAudioLanguage ?? 'n/a'}`);
      console.log(`Formula: ${v.titleFormula ?? 'n/a'}`);
      if (detail.sponsorsDetected.length > 0) {
        console.log(`Description links/sponsors: ${detail.sponsorsDetected.map((s) => `${s.brandName} (${s.type})`).join(', ')}`);
      }
      if (transcript) {
        console.log(`\nTranscript (${transcript.events.length} segments${transcript.truncated ? ', truncated' : ''}):`);
        console.log(transcript.text.slice(0, 1200));
        if (transcript.spokenSponsors.length > 0) {
          console.log(`Spoken sponsors: ${transcript.spokenSponsors.map((s) => `${s.brandName} @ ${s.timestampSec}s (${s.url})`).join(', ')}`);
        }
      }
      if (comments) {
        console.log(`\nTop comments (${comments.comments.length}${comments.disabled ? ', disabled' : ''}):`);
        for (const c of comments.comments.slice(0, 10)) {
          console.log(`  [${c.likes} likes] ${c.author}: ${c.text.replace(/\s+/g, ' ').slice(0, 160)}`);
        }
      }
    } finally {
      db.close();
    }
  });

program
  .command('channels')
  .description('Filter indexed channels locally by language, subs, AdSense hint, faceless, and AI signals')
  .option('--query <q>', 'Optional keyword or @handle filter')
  .option('--lang <code>', 'ISO language filter (e.g. en, vi, es, pt)')
  .option('--min-subs <n>', 'Minimum subscribers')
  .option('--max-subs <n>', 'Maximum subscribers')
  .option('--adsense', 'Only channels with adsenseDetected=true')
  .option('--faceless', 'Only channels with heuristic isFaceless=true')
  .option('--ai', 'Only channels with heuristic madeWithAi=true')
  .option('--limit <n>', 'Max results', '25')
  .option('--json', 'Output JSON')
  .action((opts) => {
    const { db, repo } = createRepo();
    try {
      const hits = repo.queryChannels({
        query: opts.query,
        language: opts.lang,
        subscribersFrom: opts.minSubs !== undefined ? parseIntOpt(opts.minSubs, '--min-subs', 0, 1_000_000_000) : undefined,
        subscribersTo: opts.maxSubs !== undefined ? parseIntOpt(opts.maxSubs, '--max-subs', 0, 1_000_000_000) : undefined,
        monetizationAdsense: opts.adsense ? true : undefined,
        faceless: opts.faceless ? true : undefined,
        madeWithAi: opts.ai ? true : undefined,
        size: parseIntOpt(opts.limit, '--limit', 1, 100),
      });
      if (opts.json) {
        console.log(JSON.stringify(hits, null, 2));
        return;
      }
      console.log(`Found ${hits.length} indexed channel(s):`);
      for (const c of hits) {
        console.log(
          `  [${c.primaryLanguage ?? '??'}] ${c.handle ?? c.title} | subs=${fmtNum(c.subscribers)} | med=${fmtNum(c.medianViews)} | vts=${c.viewsToSubsRatio ?? 'n/a'} | ads=${c.adsenseDetected ?? '?'} | faceless=${c.isFaceless ?? '?'} | ai=${c.madeWithAi ?? '?'}`,
        );
      }
    } finally {
      db.close();
    }
  });

program
  .command('crawl <query>')
  .description('Crawl a YouTube niche into the local SQLite database')
  .option('--channels <n>', 'Max channels to crawl', '15')
  .option('--videos <n>', 'Max videos per channel', '30')
  .option('--window <token>', 'Recency token: month|trimester|semester|year', 'year')
  .option('--lang <code>', 'ISO language code hint (e.g. en, vi)')
  .option('--refresh', 'Force re-fetch cached channels')
  .action(async (query, opts) => {
    const { db, repo } = createRepo();
    try {
      const res = await crawlNiche(repo, query, {
        maxChannels: parseIntOpt(opts.channels, '--channels', 1, 60),
        videosPerChannel: parseIntOpt(opts.videos, '--videos', 10, 120),
        window: opts.window,
        language: opts.lang,
        forceRefresh: Boolean(opts.refresh),
      });
      console.log(JSON.stringify(res, null, 2));
    } finally {
      db.close();
    }
  });

program
  .command('outliers <query>')
  .description('Find outlier videos ranked by views / channel average')
  .option('--window <token>', 'month|trimester|semester|year', 'year')
  .option('--lang <code>', 'ISO language filter (e.g. en, vi)')
  .option('--min-ratio <n>', 'Minimum outlier ratio', '1.5')
  .option('--max-subs <n>', 'Maximum channel subscribers')
  .option('--pattern <wildcard>', 'Wildcard title pattern (e.g. "Why * Failed")')
  .option('--crawl <n>', 'Crawl N channels first if needed', '0')
  .option('--json', 'Output JSON')
  .action(async (query, opts) => {
    const { db, repo } = createRepo();
    try {
      const crawlN = parseIntOpt(opts.crawl, '--crawl', 0, 60);
      if (crawlN > 0) {
        await crawlNiche(repo, query, { maxChannels: crawlN, videosPerChannel: 30, window: opts.window, language: opts.lang });
      }
      const hits = repo.queryOutliers({
        query,
        language: opts.lang,
        publishedAtFrom: opts.window,
        averageViewsRatioFrom: parseNumOpt(opts.minRatio, '--min-ratio', 0, 1000),
        subscribersTo: opts.maxSubs ? parseIntOpt(opts.maxSubs, '--max-subs', 0, 1_000_000_000) : undefined,
        titlePattern: opts.pattern,
        size: 25,
      });
      if (opts.json) {
        console.log(JSON.stringify(hits, null, 2));
        return;
      }
      console.log(`Found ${hits.length} outliers for "${query}":`);
      for (const h of hits) {
        console.log(`  [avg ${h.averageViewsRatio ?? '?'}x | med ${h.medianViewsRatio ?? '?'}x] ${fmtNum(h.views).padStart(7)} | ${h.channelHandle ?? h.channelTitle} (${fmtNum(h.channelSubscribers)}) | ${h.title} | ${h.videoUrl}`);
      }
    } finally {
      db.close();
    }
  });

program
  .command('niche [query]')
  .description('Analyze a niche and compute Market Size, Unsaturated, and Profitable scores')
  .option('--channels <n>', 'Sample size', '15')
  .option('--lang <code>', 'ISO language filter (e.g. en, vi)')
  .option('--seed <channelId>', 'Use a seed channel to gather competitors')
  .option('--force', 'Force fresh crawl')
  .option('--json', 'Output JSON')
  .action(async (query, opts) => {
    const { db, repo } = createRepo();
    try {
      const report = await analyzeNiche(repo, {
        query,
        language: opts.lang,
        relatedChannelId: opts.seed,
        maxChannels: Number(opts.channels),
        forceCrawl: Boolean(opts.force),
      });
      if (opts.json) {
        console.log(JSON.stringify(report, null, 2));
        return;
      }
      console.log(`# Niche Analysis: ${report.query ?? report.relatedChannelId ?? 'local index'}`);
      console.log(`Sample: ${report.sampleSize} channels (scored: ${report.scores.scoredCount}) | Top tags: ${report.topTags.slice(0, 6).join(', ')}`);
      console.log(`Scores (0-100):`);
      console.log(`  Market Size:  ${report.scores.marketSize.score} (${report.scores.marketSize.band})`);
      console.log(`  Unsaturated:  ${report.scores.unsaturated.score} (${report.scores.unsaturated.band})`);
      console.log(`  Profitable:   ${report.scores.profitable.score} (${report.scores.profitable.band})`);
      console.log(`Median subs: ${fmtNum(report.metrics.medianSubscribers)} | Median views: ${fmtNum(report.metrics.medianViews)} | Avg views/subs: ${report.metrics.avgViewsToSubsRatio}`);
      console.log(`Est. RPM band: $${report.metrics.medianRpmLow}-$${report.metrics.medianRpmHigh}`);
      console.log(`Momentum: ${report.momentum.note}`);
    } finally {
      db.close();
    }
  });

program
  .command('related <channel>')
  .description('Find competitor channels similar to a seed channel')
  .option('--max <n>', 'Max candidates', '12')
  .option('--json', 'Output JSON')
  .action(async (channel, opts) => {
    const { db, repo } = createRepo();
    try {
      const res = await findRelatedChannels(repo, channel, { maxCandidates: Number(opts.max) });
      if (opts.json) {
        console.log(JSON.stringify(res, null, 2));
        return;
      }
      console.log(`Related to ${res.seed.title} (${res.seed.handle ?? res.seed.channelId}):`);
      for (const r of res.related) {
        console.log(`  [${r.similarityScore}] ${r.channel.handle ?? r.channel.title} (${fmtNum(r.channel.subscribers)} subs) — shared: ${r.sharedKeywords.join(', ')}`);
      }
    } finally {
      db.close();
    }
  });

program
  .command('sponsors [query]')
  .description('List detected sponsors/affiliates/products across indexed channels')
  .option('--type <type>', 'sponsored|affiliate|product|services|newsletter|community|course')
  .option('--crawl <n>', 'Crawl N channels first', '0')
  .option('--json', 'Output JSON')
  .action(async (query, opts) => {
    const { db, repo } = createRepo();
    try {
      if (query && Number(opts.crawl) > 0) {
        await crawlNiche(repo, query, { maxChannels: Number(opts.crawl), extractSponsors: true });
      }
      const brands = repo.querySponsors({ query, type: opts.type as SponsorType | undefined });
      if (opts.json) {
        console.log(JSON.stringify(brands, null, 2));
        return;
      }
      console.log(`Detected ${brands.length} brands/offers:`);
      for (const b of brands) {
        console.log(`  [${b.type}] ${b.brandName} (${b.domain}) — ${b.channelsCount} channel(s)`);
      }
    } finally {
      db.close();
    }
  });

program
  .command('formulas [query]')
  .description('Cluster outlier titles into reusable title formulas')
  .option('--min-count <n>', 'Minimum videos per formula', '2')
  .option('--min-ratio <n>', 'Minimum avg outlier ratio', '0')
  .option('--json', 'Output JSON')
  .action((query, opts) => {
    const { db, repo } = createRepo();
    try {
      const videos = repo.queryOutliers({ query, size: 100 });
      const formulas = aggregateTitleFormulas(videos, {
        minCount: Number(opts.minCount),
        minAvgRatio: Number(opts.minRatio),
      });
      if (opts.json) {
        console.log(JSON.stringify(formulas, null, 2));
        return;
      }
      for (const f of formulas) {
        console.log(`  [${f.avgRatio}x avg, n=${f.docCount}] ${f.framework}  | triggers: ${f.clickTriggers.join(', ')}`);
      }
    } finally {
      db.close();
    }
  });

program
  .command('heatmap <videoIdOrUrl>')
  .description('Extract Most Replayed retention peaks, drop-offs, and chapters aligned with transcript quotes')
  .option('--json', 'Output JSON')
  .action(async (videoIdOrUrl, opts) => {
    const res = await getVideoHeatmapAnalysis(videoIdOrUrl);
    if (opts.json) {
      console.log(JSON.stringify(res, null, 2));
      return;
    }
    console.log(`# Heatmap: ${res.title ?? res.videoId} (${res.markerCount} markers | hookHoldScore: ${res.hookHoldScore ?? 'n/a'})`);
    if (res.chapters.length > 0) {
      console.log('\nChapters:');
      for (const ch of res.chapters) {
        console.log(`  [${ch.startSec}s] ${ch.title} (avg ${ch.avgIntensity ?? 'n/a'}, peak ${ch.peakIntensity ?? 'n/a'})`);
      }
    }
    console.log('\nTop Most-Replayed Peaks:');
    for (const p of res.peaks) {
      console.log(`  [${p.timestampSec}s | heat ${p.intensity}] ${p.chapterTitle ?? ''} — ${p.url}`);
      if (p.transcriptQuote) console.log(`    "${p.transcriptQuote}"`);
    }
    if (res.valleys.length > 0) {
      console.log('\nDrop-off Valleys:');
      for (const v of res.valleys) {
        console.log(`  [${v.timestampSec}s | heat ${v.intensity}] ${v.chapterTitle ?? ''} — ${v.url}`);
      }
    }
  });

program
  .command('autocomplete <query>')
  .description('Mine YouTube search demand suggestions with intent classification and local supply check')
  .option('--lang <code>', 'Language code (e.g. en, vi, es, pt)', 'en')
  .option('--gl <country>', 'Region country code (e.g. MX, ES, BR, US, VN)')
  .option('--no-expand', 'Query seed only without modifier expansion')
  .option('--json', 'Output JSON')
  .action(async (query, opts) => {
    const { db, repo } = createRepo();
    try {
      const res = await mineSearchDemand(repo, query, { lang: opts.lang, gl: opts.gl, expand: opts.expand });
      if (opts.json) {
        console.log(JSON.stringify(res, null, 2));
        return;
      }
      console.log(`# Demand for "${res.seedQuery}" [${res.language}${res.region ? `/${res.region}` : ''}]: ${res.totalSuggestions} suggestions`);
      console.log(`Intents: ${Object.entries(res.byIntent).map(([k, v]) => `${k}=${v}`).join(' | ')}`);
      for (const s of res.suggestions.slice(0, 25)) {
        console.log(`  [${s.intent.padEnd(10)}] (supply=${s.localSupplyCount}) ${s.query}`);
      }
    } finally {
      db.close();
    }
  });

program
  .command('comments-batch')
  .description('Batch-mine comments across videos into questions, objections, requests, and N-grams')
  .option('--channel <handle>', 'Channel handle or ID')
  .option('--query <q>', 'Topic query')
  .option('--videos <ids...>', 'Explicit video IDs')
  .option('--max <n>', 'Max videos', '8')
  .option('--json', 'Output JSON')
  .action(async (opts) => {
    const { db, repo } = createRepo();
    try {
      const res = await mineCommentsBatch(repo, {
        channel: opts.channel,
        query: opts.query,
        videoIds: opts.videos,
        maxVideos: Number(opts.max),
      });
      if (opts.json) {
        console.log(JSON.stringify(res, null, 2));
        return;
      }
      console.log(`# Batch Comment Mining: ${res.videosAnalyzed} videos, ${res.keptComments}/${res.totalCommentsScanned} clean comments`);
      console.log(`Questions: ${res.questions.length} | Objections: ${res.objections.length} | Requests: ${res.requests.length}`);
      if (res.topPhrases.length > 0) {
        console.log('\nTop Phrases (N-grams):');
        for (const p of res.topPhrases.slice(0, 10)) {
          console.log(`  "${p.phrase}" (${p.count}x, ${p.totalLikes} likes)`);
        }
      }
      if (res.questions.length > 0) {
        console.log('\nTop Questions:');
        for (const q of res.questions.slice(0, 5)) console.log(`  [${q.likes} likes] ${q.text}`);
      }
      if (res.objections.length > 0) {
        console.log('\nTop Objections:');
        for (const o of res.objections.slice(0, 5)) console.log(`  [${o.likes} likes] ${o.text}`);
      }
    } finally {
      db.close();
    }
  });

program
  .command('velocity [query]')
  .description('Analyze Views Per Hour (VPH) to spot rising breakouts vs evergreen winners')
  .option('--channel <handle>', 'Single channel handle or ID')
  .option('--crawl <n>', 'Crawl N channels first', '0')
  .option('--lang <code>', 'ISO language filter')
  .option('--json', 'Output JSON')
  .action(async (query, opts) => {
    const { db, repo } = createRepo();
    try {
      let channelIds: string[] | undefined;
      if (opts.channel) {
        const res = await fetchChannelWithVideos(repo, opts.channel, { maxVideos: 60 });
        channelIds = [res.channel.channelId];
      } else if (query && Number(opts.crawl) > 0) {
        await crawlNiche(repo, query, { maxChannels: Number(opts.crawl), videosPerChannel: 30, language: opts.lang });
      }
      const hits = repo.queryOutliers({ query, channelIds, language: opts.lang, size: 80 });
      const res = computeVideoVelocity(hits);
      if (opts.json) {
        console.log(JSON.stringify(res, null, 2));
        return;
      }
      console.log(`# Velocity Report (${res.sampleSize} videos)`);
      console.log(`Rising breakouts (<=14d): ${res.risingBreakouts.length} | Evergreen winners (>=90d): ${res.evergreenWinners.length}`);
      console.log('\nTop by VPH (Views/Hour):');
      for (const v of res.topByVph.slice(0, 10)) {
        console.log(`  [${v.vph.toFixed(0)} VPH | ${v.ageDays}d | ${v.category}] ${v.title}`);
      }
    } finally {
      db.close();
    }
  });

program
  .command('compare <targetChannel> [competitors...]')
  .description('Benchmark target channel against competitors (duration buckets + topic/formula gaps)')
  .option('--max <n>', 'Max auto-discovered competitors', '5')
  .option('--json', 'Output JSON')
  .action(async (targetChannel, competitors, opts) => {
    const { db, repo } = createRepo();
    try {
      const res = await compareChannels(repo, targetChannel, {
        competitorInputs: competitors?.length ? competitors : undefined,
        maxCompetitors: Number(opts.max),
      });
      if (opts.json) {
        console.log(JSON.stringify(res, null, 2));
        return;
      }
      console.log(`# Benchmark: ${res.target.handle ?? res.target.title} vs ${res.competitors.length} competitors`);
      console.log(`Target: ${fmtNum(res.target.subscribers)} subs | med ${fmtNum(res.target.medianViews)} | ${res.target.uploadsPerWeek} vids/wk`);
      console.log(`Competitors (${res.competitors.filter((c) => c.coWatched).length} co-watched on YouTube sidebar):`);
      for (const c of res.competitors) {
        console.log(`  ${c.coWatched ? '[co-watch] ' : ''}${c.handle ?? c.title}: ${fmtNum(c.subscribers)} subs | med ${fmtNum(c.medianViews)} | ${c.uploadsPerWeek} vids/wk`);
      }
      console.log(`\nBest Duration Bucket in Niche: ${res.bestDurationBucket ?? 'n/a'}`);
      for (const b of res.durationMatrix) {
        console.log(`  ${b.bucket.padEnd(7)} | target n=${b.targetCount} (${b.targetAvgRatio}x) | comps n=${b.competitorsCount} (${b.competitorsAvgRatio}x)`);
      }
      if (res.topicGaps.length > 0) {
        console.log('\nTopic Gaps:');
        for (const g of res.topicGaps) console.log(`  [${g.competitorAvgRatio}x] ${g.label} — ${g.exampleTitle}`);
      }
    } finally {
      db.close();
    }
  });

program
  .command('thumb-metrics')
  .description('Measure thumbnail brightness, contrast, saturation, and dominant colors via sharp')
  .option('--channel <handle>', 'Channel handle or ID')
  .option('--query <q>', 'Topic query')
  .option('--videos <ids...>', 'Explicit video IDs')
  .option('--max <n>', 'Max videos', '20')
  .option('--json', 'Output JSON')
  .action(async (opts) => {
    const { db, repo } = createRepo();
    try {
      const res = await analyzeThumbnailMetrics(repo, {
        channel: opts.channel,
        query: opts.query,
        videoIds: opts.videos,
        maxVideos: Number(opts.max),
      });
      if (opts.json) {
        console.log(JSON.stringify(res, null, 2));
        return;
      }
      console.log(`# Thumbnail Visual Metrics (${res.analyzedCount} analyzed, ${res.failedIds.length} failed)`);
      console.log(`Outliers (n=${res.outlierAvg.count}): bright=${res.outlierAvg.brightness} | contrast=${res.outlierAvg.contrast} | sat=${res.outlierAvg.saturation}% | dark=${res.outlierAvg.darkSharePct}%`);
      console.log(`Baseline (n=${res.baselineAvg.count}): bright=${res.baselineAvg.brightness} | contrast=${res.baselineAvg.contrast} | sat=${res.baselineAvg.saturation}% | dark=${res.baselineAvg.darkSharePct}%`);
      console.log(`Top Dominant Colors: ${res.topDominantColors.map((c) => `${c.hex}(${c.count})`).join(', ')}`);
      for (const it of res.items.slice(0, 8)) {
        console.log(`  ${it.videoId} [${it.tone}] bright=${it.brightness} contrast=${it.contrast} sat=${it.saturation}% dom=${it.dominantHex}`);
      }
    } finally {
      db.close();
    }
  });

program
  .command('clusters [query]')
  .description('Cluster videos into topics via TF-IDF cosine similarity with win/flop rates')
  .option('--channel <handle>', 'Single channel handle or ID')
  .option('--lang <code>', 'ISO language filter')
  .option('--json', 'Output JSON')
  .action(async (query, opts) => {
    const { db, repo } = createRepo();
    try {
      let channelIds: string[] | undefined;
      if (opts.channel) {
        const res = await fetchChannelWithVideos(repo, opts.channel, { maxVideos: 60 });
        channelIds = [res.channel.channelId];
      }
      const videos = repo.queryOutliers({ query, channelIds, language: opts.lang, size: 80 });
      const res = clusterVideosByTopic(videos);
      if (opts.json) {
        console.log(JSON.stringify(res, null, 2));
        return;
      }
      console.log(`# Topic Clusters (${res.clustersCount} clusters from ${res.sampleSize} videos)`);
      for (const c of res.clusters) {
        console.log(`  [${c.status}] ${c.label} — n=${c.videoCount} (${c.channelCount} ch) | avg ${c.avgRatio}x | win=${c.winRatePct}% flop=${c.flopRatePct}%`);
      }
    } finally {
      db.close();
    }
  });

program
  .command('seed-snowball [seeds...]')
  .description('Bulk-crawl seed channels (from args or --file) and snowball via YouTube watch_next_feed')
  .option('--file <path>', 'Path to .txt, .csv, or .json seed list file')
  .option('--videos <n>', 'Videos per channel', '30')
  .option('--depth <0|1>', 'Snowball depth (0=seeds only, 1=expand via watch_next_feed)', '1')
  .option('--max-snowball <n>', 'Max neighbour channels to crawl', '30')
  .option('--lang <code>', 'Optional ISO language filter for snowball channels (e.g. es, pt, en, vi)')
  .option('--refresh', 'Force re-fetch cached channels')
  .action(async (seeds, opts) => {
    const { db, repo } = createRepo();
    try {
      const res = await crawlSeedSnowball(repo, {
        seeds: Array.isArray(seeds) ? seeds : [],
        filePath: opts.file,
        videosPerChannel: parseIntOpt(opts.videos, '--videos', 10, 120),
        snowballDepth: parseIntOpt(opts.depth, '--depth', 0, 1),
        maxSnowball: parseIntOpt(opts.maxSnowball, '--max-snowball', 0, 80),
        language: opts.lang,
        forceRefresh: Boolean(opts.refresh),
      });
      console.log(JSON.stringify(res, null, 2));
    } finally {
      db.close();
    }
  });

program
  .command('thumbnails <videoIds...>')
  .description('Build a numbered contact sheet PNG/HTML from video IDs')
  .option('--out <path>', 'Output PNG file path')
  .action(async (videoIds, opts) => {
    const result = await buildThumbnailContactSheet(videoIds, opts.out);
    console.log(JSON.stringify(result, null, 2));
  });

const watchlistCmd = program.command('watchlist').description('Manage and run saved niche watchlists');

watchlistCmd
  .command('add <name> <query>')
  .option('--window <token>', 'month|trimester|semester|year', 'month')
  .option('--channels <n>', 'Max channels per run', '15')
  .action((name, query, opts) => {
    const { db, repo } = createRepo();
    try {
      repo.saveWatchlistConfig({
        name,
        search: {
          query,
          publishedAtFrom: opts.window as RecencyToken,
          maxChannels: Number(opts.channels),
          videosPerChannel: 30,
        },
      });
      console.log(`Saved watchlist "${name}" for query "${query}"`);
    } finally {
      db.close();
    }
  });

watchlistCmd
  .command('list')
  .action(() => {
    const { db, repo } = createRepo();
    try {
      const list = repo.listWatchlistConfigs();
      console.log(JSON.stringify(list, null, 2));
    } finally {
      db.close();
    }
  });

watchlistCmd
  .command('run [name]')
  .option('--workspace <dir>', 'Optional workspace dir containing watchlist/config.json')
  .action(async (name, opts) => {
    const { db, repo } = createRepo();
    try {
      const res = await runWatchlist(repo, { nicheName: name, workspaceDir: opts.workspace });
      console.log(JSON.stringify(res, null, 2));
    } finally {
      db.close();
    }
  });

program.parseAsync(process.argv).catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
