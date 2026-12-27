---
name: yt-research-local
description: Data-layer guide for the free, zero-credit yt-research-local MCP server (youtubei.js + local SQLite). Use when unsure which tool or filter to call, how on-demand crawling works, or what local estimates cover.
license: MIT
metadata:
  author: yt-research-local
  version: "1.0"
  kind: data-layer
---

# yt-research-local MCP: the zero-credit data layer

`yt-research-local` is a local MCP server and CLI backed by YouTube Innertube (`youtubei.js`) and a local SQLite database (`~/.yt-research-local/cache.db` by default, override with `YT_RESEARCH_DB`). Every tool costs **0 credits** and requires **no API key**.

## Tool map

All 17 tools are free and local:

| Tool | Purpose |
|---|---|
| `get_index_stats` | Local SQLite counts (channels, videos, Shorts, outliers, sponsors, snapshots, watchlists) and DB path. |
| `get_channel`, `get_channel_videos` | Live fetch (6h cache) of a channel profile + up to 120 long-form videos with computed `averageViewsRatio`, `medianViewsRatio`, `recentMedianViews`, `primaryLanguage`, `zScore`, `isOutlier`, `viewsToSubsRatio`, `variationCoefficient`, heuristic RPM/revenue bands, and detected links/sponsors. |
| `get_channel_shorts` | Fetch Shorts for a channel with computed outlier ratios. |
| `get_video` | Exact video metadata (publish date, description, tags, views, likes, audio language) + description sponsor/affiliate/product extraction. |
| `get_video_transcript` | Timed transcript events (Innertube with `json3` fallback) + spoken sponsor detection with timestamps. Pass `maxSeconds: 45` for hooks only. |
| `get_video_comments` | Up to 100 top comments, deduplicated with likes and `authorIsChannelOwner`. |
| `crawl_niche` | On-demand crawler: searches YouTube videos + channels for a topic, hydrates up to `maxChannels` channels and enriches top 2 video descriptions each for sponsor links into SQLite. |
| `search_channels` | Filter indexed channels (subs, median/average views, views/subs, revenue band, adsense hint, terminated, `language`). Auto-crawls when `query` returns `<5` local hits. |
| `search_related_channels` | Find competitor/similar channels to a seed channel via keyword search + content token Jaccard similarity. |
| `search_outliers` | Filter indexed videos ranked by `averageViewsRatio` (also returns `medianViewsRatio`, wildcard `titlePattern`, `subscribersTo`, duration, `language`, `publishedAtFrom`). Auto-crawls when `query` returns `<5` local hits. |
| `search_related_outliers` | Outliers from similar channels (`relatedChannelId`), matching a seed video (`videoId`), or matching a topic (`title`). |
| `search_sponsors` | Aggregate detected `sponsored`, `affiliate`, `product`, `services`, `newsletter`, `community`, `course` brands across indexed channels. Creator self-owned domains are reclassified out of `sponsored`. Counts are lower bounds. |
| `analyze_niche` | Full niche stats + Market Size, Unsaturated, and Profitable scores (0-100), newcomer vs established cohorts, small breakouts, `language` filter, and snapshot momentum (when multi-day snapshots exist). |
| `search_trending_formats` | Cluster outlier titles into reusable formulas (`[Amount]`, `[Timeframe]`, `[Number]`) with click triggers, `docCount`, `avgRatio`, and examples. |
| `build_thumbnail_sheet` | Download `mqdefault.jpg` thumbnails and stitch a numbered 5-column contact sheet PNG (with HTML fallback) for visual inspection. |
| `watchlist_run` | Re-crawl saved watchlists (or sync `watchlist/config.json` in `workspaceDir`) and report new channels, `>50%` median-view movers, AdSense hint flips, and newly terminated channels. |

## Practical rules

1. **Seed before deep queries.** For broad skills (`niche-finder`, `reverse-engineer-niche`, `niche-validator`), call `crawl_niche` once with `maxChannels: 20..30` before running multiple filter passes.
2. **Respect cache TTL.** Channels are cached 6 hours (24 hours during crawls). Pass `forceRefresh: true` only when fresh stats are needed.
3. **Use `build_thumbnail_sheet` for visual checks.** Instead of guessing thumbnails from titles, pass up to 60 video IDs to `build_thumbnail_sheet` and open the generated PNG (or HTML fallback).
4. **Honest labels for heuristic estimates.**
   - **RPM & revenue bands** come from a transparent topic-keyword + country-tier heuristic table — always label them as estimates.
   - **Audience demographics (age/gender/income)** are not public on YouTube — infer cautiously from topic, language, sponsors, and comments, and never invent percentages.
   - **AdSense hint** checks public channel page signals (`yt_ad` / `is_monetization_enabled`). `null` means unknown; `false` only counts as "lost ads" when `monetizationChangedAt` is set from local snapshots.
   - **Terminated channels & monthly momentum** accumulate locally from the day you start running `watchlist_run` and `crawl_niche`. Before multiple snapshot dates exist, state `"no historical snapshots yet"` instead of fabricating growth.
5. **Proof line.** Every finding must carry channel handle, verbatim title, views, outlier ratio, and publish date with real YouTube URLs from tool output.
6. **Hooks and transcripts.** Use `maxSeconds: 45` on `get_video_transcript` when you only need openings. Spoken sponsor reads carry `timestampSec` for exact `&t=<sec>s` links.
7. **Sequential safety.** Our pacer limits Innertube concurrency automatically, but avoid firing 20 parallel channel fetches in one turn; use `crawl_niche` to batch smoothly.
