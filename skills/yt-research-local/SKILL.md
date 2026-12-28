---
name: yt-research-local
description: Data-layer guide for the free, zero-credit yt-research-local MCP server (youtubei.js + local SQLite). Use when unsure which tool or filter to call, how on-demand crawling works, or what local estimates cover.
license: MIT
metadata:
  author: yt-research-local
  version: "3.0"
  kind: data-layer
---

# yt-research-local MCP: the zero-credit data layer (v0.3.0)

`yt-research-local` is a local MCP server and CLI backed by YouTube Innertube (`youtubei.js`) and a local SQLite database (`~/.yt-research-local/cache.db` by default, override with `YT_RESEARCH_DB`). Every tool costs **0 credits** and requires **no API key**.

## Tool map (25 free local tools)

| Tool | Purpose |
|---|---|
| `get_index_stats` | Local SQLite counts (channels, videos, Shorts, outliers, sponsors, snapshots, watchlists) and DB path. |
| `get_channel`, `get_channel_videos` | Live fetch (6h cache) of a channel profile + up to 120 long-form videos with `averageViewsRatio`, `medianViewsRatio`, `recentMedianViews`, `primaryLanguage` (en/vi/es/pt/etc.), `isFaceless`, `madeWithAi`, watch-page `adPlacements` AdSense hint, heuristic RPM/revenue bands, and detected links/sponsors. |
| `get_channel_shorts` | Fetch Shorts for a channel with computed outlier ratios. |
| `get_video` | Exact video metadata (publish date, description, tags, views, exact likes, audio language) + description sponsor/affiliate/product extraction. |
| `get_video_transcript` | Timed transcript events (`ANDROID` `json3` + web fallback) + spoken sponsor detection with timestamps. Pass `maxSeconds: 45` for hooks only. |
| `get_video_comments` | Up to 100 top comments, deduplicated with likes and `authorIsChannelOwner`. |
| `get_video_heatmap` | Most Replayed retention peaks, drop-off valleys, `hookHoldScore`, and chapters aligned with verbatim transcript quotes and exact `&t=` links. |
| `get_search_autocomplete` | Real YouTube search demand via Autocomplete (`en`/`vi`/`es`/`pt` expansion + region `gl` like `MX`, `ES`, `BR`), intent classification, and local supply cross-check. |
| `mine_comments_batch` | Batch-mine up to 15 videos in one call: deduplicated, spam/creator-filtered questions, objections, requests (ranked by likes), and repeated 2-3 word N-grams. |
| `get_video_velocity` | Views Per Hour (VPH) and channel-relative velocity ratio separating `rising_breakout` (<=14d) from `evergreen_winner` (>=90d). |
| `compare_channels` | Benchmark target channel against competitors (auto-discovered via `watch_next_feed` co-watching + TF-IDF cosine similarity): metrics table, duration-bucket matrix, and topic/formula gaps. |
| `analyze_thumbnails_metrics` | Quantitative thumbnail metrics via `sharp` (brightness, contrast, saturation, tone, dominant hex color) comparing outliers vs baseline videos. |
| `cluster_niche_topics` | Zero-dependency TF-IDF cosine topic clustering showing win rate, flop rate, and avg outlier ratio per topic cluster. |
| `crawl_niche` | On-demand concurrent crawler: searches YouTube videos + channels, hydrates up to `maxChannels` channels and enriches top 2 video descriptions each into SQLite. |
| `crawl_seed_list` | Bulk-crawl a seed channel list (`seeds[]` or `.txt`/`.csv`/`.json` `filePath`) and snowball 1 hop via YouTube `watch_next_feed` co-watched neighbours. |
| `search_channels` | Filter indexed channels (subs, median/average views, views/subs, revenue band, adsense hint, terminated, `faceless`, `madeWithAi`, `language`). Auto-crawls when `query` returns `<5` local hits. |
| `search_related_channels` | Find competitor/similar channels using YouTube `watch_next_feed` co-watching + TF-IDF cosine similarity. |
| `search_outliers` | Filter indexed videos ranked by `averageViewsRatio` (also returns `medianViewsRatio`, wildcard `titlePattern`, `subscribersTo`, duration, `language`, `publishedAtFrom`). Auto-crawls when `query` returns `<5` local hits. |
| `search_related_outliers` | Outliers from similar channels (`relatedChannelId`), matching a seed video (`videoId`), or matching a topic (`title`). |
| `search_sponsors` | Aggregate detected `sponsored`, `affiliate`, `product`, `services`, `newsletter`, `community`, `course` brands across indexed channels. Self-owned domains are reclassified out of `sponsored`. Counts are lower bounds. |
| `analyze_niche` | Full niche stats + Market Size, Unsaturated, and Profitable scores (0-100), newcomer vs established cohorts, small breakouts, `language` filter, and snapshot momentum. |
| `search_trending_formats` | Cluster outlier titles into reusable formulas (`[Amount]`, `[Timeframe]`, `[Number]`, `[Entity]`) with click triggers, `docCount`, `avgRatio`, and examples. |
| `build_thumbnail_sheet` | Download `mqdefault.jpg` thumbnails and stitch a numbered 5-column contact sheet PNG (with HTML fallback) for visual inspection. |
| `watchlist_run` | Re-crawl saved watchlists (or sync `watchlist/config.json` in `workspaceDir`) and report new channels, `>50%` median-view movers, AdSense flips, and terminations. |

## Practical rules

1. **Prefer compound insight tools to save tokens:** use `mine_comments_batch` instead of 10 separate comment reads; use `get_video_heatmap` alongside `get_video_transcript` for retention-backed script breakdowns; use `compare_channels` for competitive positioning; use `get_search_autocomplete` to validate real search demand alongside supply.
2. **Seed before deep queries.** For broad skills, call `crawl_niche` once with `maxChannels: 15..30` before running multiple filter passes.
3. **Visual + quantitative thumbnail review.** Pair `build_thumbnail_sheet` (qualitative layout review) with `analyze_thumbnails_metrics` (brightness, contrast, saturation, dominant hex deltas).
4. **Honest labels for heuristic estimates.** RPM/revenue bands are keyword + country-tier heuristics. Audience demographics are not public on YouTube. AdSense is a public-page hint. Terminated channels and monthly momentum accumulate locally from the day tracking starts.
5. **Proof line.** Every finding must carry channel handle, verbatim title, views, outlier ratio, and publish date with real YouTube URLs from tool output.
