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
  findRelatedChannels,
  runWatchlist,
} from '../analytics/crawler.js';
import { aggregateTitleFormulas } from '../analytics/formulas.js';
import { buildThumbnailContactSheet } from '../analytics/thumbnails.js';
import { startMcpServer } from '../mcp/server.js';
import type { RecencyToken, SponsorType } from '../types.js';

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
  .version('0.1.0');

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
        maxVideos: Number(opts.videos),
        forceRefresh: Boolean(opts.refresh),
      });
      if (opts.json) {
        console.log(JSON.stringify(res, null, 2));
        return;
      }
      const c = res.channel;
      console.log(`# ${c.title} (${c.handle ?? c.channelId}) [${res.source}]`);
      console.log(`Subscribers: ${fmtNum(c.subscribers)} | Avg: ${fmtNum(c.averageViews)} | Median: ${fmtNum(c.medianViews)} (90d: ${fmtNum(c.recentMedianViews)}) | Views/Subs: ${c.viewsToSubsRatio ?? 'n/a'} | Lang: ${c.primaryLanguage ?? 'n/a'}`);
      console.log(`Outliers: ${c.positiveOutliersCount}/${res.videos.length} | AdSense hint: ${c.adsenseDetected === null ? 'unknown' : c.adsenseDetected}`);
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
        maxChannels: Number(opts.channels),
        videosPerChannel: Number(opts.videos),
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
      const crawlN = Number(opts.crawl);
      if (crawlN > 0) {
        await crawlNiche(repo, query, { maxChannels: crawlN, videosPerChannel: 30, window: opts.window, language: opts.lang });
      }
      const hits = repo.queryOutliers({
        query,
        language: opts.lang,
        publishedAtFrom: opts.window,
        averageViewsRatioFrom: Number(opts.minRatio),
        subscribersTo: opts.maxSubs ? Number(opts.maxSubs) : undefined,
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
