# yt-research-local

**Free, zero-credit local YouTube Research MCP Server, CLI, and 18 AI Agent Skills** powered by `youtubei.js` (Innertube) and built-in `node:sqlite` (FTS5). No API key, no credit quotas, no monthly SaaS fee.

> Skills, agency roles, and playbooks are adapted from [TubeLabHQ/youtube-research-skills](https://github.com/TubeLabHQ/youtube-research-skills) (MIT License), re-engineered to run 100% locally.

## Features

- **Local Stdio MCP Server (25 tools):** Plug directly into Antigravity, Claude Code, Cursor, or Codex.
- **Standalone CLI (`yt-research`):** Fast terminal queries for channels, videos, hooks, comments, heatmaps, autocomplete demand, velocity, benchmarks, topic clusters, thumbnail metrics, seed-snowball crawling, and watchlists.
- **Multi-Market Support (`en`, `vi`, `es`, `pt`):** Accurate script/diacritic language detection (no Spanish/Portuguese → Vietnamese collisions), regional YouTube autocomplete (`--lang es --gl MX`, `ES`, `BR`), and Spanish/Portuguese `RPM_BUCKETS`.
- **Seed-Snowball Crawler (`crawl_seed_list`):** Bulk-ingest a `.txt`/`.csv`/`.json` seed list (e.g. `examples/seeds-es.txt`) and expand 1 hop via YouTube `watch_next_feed` co-watched neighbours.
- **Daily Watchlist Automation:** `npm run watchlist:schedule -- --install` installs a macOS `launchd` daily job (or prints a POSIX cron line) to accumulate lost-ads, termination, and momentum snapshots.
- **Most Replayed Retention Heatmap (`get_video_heatmap`):** Aligns YouTube `heat_map` peaks, drop-offs, and chapters with verbatim transcript quotes and exact `&t=` links.
- **YouTube Search Demand (`get_search_autocomplete`):** Mines EN/VI autocomplete suggestions with intent classification (`question`, `comparison`, `tutorial`, `commercial`) and local supply cross-check.
- **Batch Comment Mining (`mine_comments_batch`):** Classifies comments across up to 15 videos into questions, objections, requests, and repeated 2-3 word N-grams in one call.
- **Velocity & Channel Benchmarking (`get_video_velocity`, `compare_channels`):** Computes VPH (`rising_breakout` vs `evergreen_winner`), discovers real YouTube co-watched competitors via `watch_next_feed`, compares duration buckets, and surfaces topic/formula gaps.
- **TF-IDF Topic Clustering & Quantitative Thumbnail Metrics (`cluster_niche_topics`, `analyze_thumbnails_metrics`):** Zero-dependency topic clustering with win/flop rates plus `sharp` brightness/contrast/saturation/dominant hex analysis.
- **On-Demand Niche Crawler + SQLite FTS5 Index:** Auto-crawls and caches channels, videos, sponsors, and daily snapshots in `~/.yt-research-local/cache.db` (override via `YT_RESEARCH_DB`).
- **Dual Outlier Scoring:** Computes both `averageViewsRatio` and `medianViewsRatio` (plus 90-day `recentMedianViews` and `zScore`) so a single mega-viral video never masks other breakouts.
- **Transcript & Spoken Sponsor Detection:** Uses Innertube `ANDROID` caption tracks (`json3`) with web fallback; extracts timed sponsor mentions (`&t=...s`) and reclassifies creator self-owned domains out of `sponsored`.
- **Visual Thumbnail Contact Sheets:** Downloads `mqdefault.jpg` thumbnails and stitches numbered 5-column PNG grids via `sharp` (with self-contained HTML fallback).
- **Language Detection & Filtering:** Automatically infers `primaryLanguage` from audio tracks or script/diacritics and supports `--lang` / `language` filters.
- **18 Agent Skills + 6 Agency Agents + 3 Playbooks:** Validated with 0 errors and 0 warnings (`npm run validate`).

## Architecture

```text
AI Client (Antigravity / Claude Code / Cursor / Codex)
        │  MCP stdio (JSON-RPC)
        ▼
yt-research-local MCP / CLI
        ├── YouTube Innertube (youtubei.js v18, rate-paced, ANDROID captions)
        ├── Analytics Engine (outliers, niche scores, formulas, sponsors, thumbnails)
        └── Local SQLite + FTS5 (~/.yt-research-local/cache.db + daily snapshots)
```

## Quickstart

Requirements: **Node.js >= 22.5** (built-in `node:sqlite`).

```bash
git clone https://github.com/xuanvinh1997/yt-research-local.git
cd yt-research-local
npm install
npm run build
npm test
npm run validate
```

### Install as an Antigravity Plugin (one command)

```bash
npm run install:agy
```

This installs all 18 skills, 6 agency agents, and the local stdio MCP server (`yt-research-local_youtube`) into `~/.gemini/config/plugins/yt-research-local/` using your detected Node binary path.

### Register in Claude Code / Cursor / Codex

```bash
# Claude Code
claude mcp add yt-research-local -- node /path/to/yt-research-local/dist/cli/index.js mcp
```

Or add to your client's MCP config:

```json
{
  "mcpServers": {
    "yt-research-local": {
      "command": "node",
      "args": ["/path/to/yt-research-local/dist/cli/index.js", "mcp"]
    }
  }
}
```

## MCP Tools (25 total, 0 credits)

| Category | Tools |
|---|---|
| **Live Reads** | `get_channel`, `get_channel_videos`, `get_channel_shorts`, `get_video`, `get_video_transcript`, `get_video_comments` |
| **Deep Insights (v0.2+)** | `get_video_heatmap`, `get_search_autocomplete` (`lang` + `gl`), `mine_comments_batch`, `get_video_velocity`, `compare_channels`, `analyze_thumbnails_metrics`, `cluster_niche_topics` |
| **Discovery & Search** | `crawl_niche`, `crawl_seed_list`, `search_channels` (`faceless`, `madeWithAi`, `language`), `search_related_channels`, `search_outliers`, `search_related_outliers` (`relatedChannelId`, `videoId`, or `title`) |
| **Strategy & Monetization** | `analyze_niche`, `search_sponsors`, `search_trending_formats` |
| **Visuals & Tracking** | `build_thumbnail_sheet`, `watchlist_run`, `get_index_stats` |

## CLI Examples

```bash
# Check local SQLite index stats
node dist/cli/index.js stats

# Inspect a channel with avg/median outlier ratios, language, and heuristic RPM band
node dist/cli/index.js channel @AlexHormozi --videos 30

# Inspect a video + first 45s hook transcript + top comments + sponsor links
node dist/cli/index.js video <VIDEO_ID> --hook --comments

# Crawl a niche concurrently into local SQLite
node dist/cli/index.js crawl "AI automation" --channels 15 --videos 30 --window year --lang en

# Search outliers ranked by views / channel average
node dist/cli/index.js outliers "AI automation" --min-ratio 1.8 --window year --lang en

# Score a niche (Market Size / Unsaturated / Profitable)
node dist/cli/index.js niche "AI automation" --channels 15 --lang en

# Find competitor channels similar to a seed channel
node dist/cli/index.js related @AlexHormozi --max 10

# Aggregate sponsors, affiliates, products, courses, newsletters, communities
node dist/cli/index.js sponsors "AI automation"

# Cluster winning title formulas
node dist/cli/index.js formulas "AI automation" --min-count 2

# Build a numbered thumbnail contact sheet (PNG + HTML fallback)
node dist/cli/index.js thumbnails <ID1> <ID2> <ID3>

# Track niches over time
node dist/cli/index.js watchlist add "ai-auto" "AI automation" --window month --channels 15
node dist/cli/index.js watchlist run

# v0.2.0 deep insight commands
node dist/cli/index.js heatmap <VIDEO_ID>
node dist/cli/index.js autocomplete "ai automation" --lang en
node dist/cli/index.js autocomplete "làm youtube" --lang vi
node dist/cli/index.js autocomplete "como funciona" --lang es --gl MX
node dist/cli/index.js autocomplete "como ganhar dinheiro" --lang pt --gl BR
node dist/cli/index.js seed-snowball --file examples/seeds-es.txt --depth 1 --max-snowball 20 --lang es

# Schedule daily background watchlist run (macOS launchd / prints cron on Linux)
npm run watchlist:schedule -- --install
npm run watchlist:schedule -- --status
node dist/cli/index.js comments-batch --channel @AlexHormozi --max 6
node dist/cli/index.js velocity --channel @AlexHormozi
node dist/cli/index.js compare @AlexHormozi --max 5
node dist/cli/index.js thumb-metrics --channel @AlexHormozi --max 16
node dist/cli/index.js clusters --channel @AlexHormozi
```

## Comparison vs Paid Data APIs

| Capability | Status in `yt-research-local` |
|---|---|
| Channels, videos, Shorts, outlier ratios & z-scores | Exact (real-time Innertube + SQLite) |
| Timed transcripts (hooks & spoken sponsors) & comments | Exact (`ANDROID` captions `json3` + web fallback) |
| Thumbnail contact sheets | Exact (`sharp` PNG + HTML fallback) |
| Sponsor, affiliate, product, course, newsletter detection | Extracted from About, descriptions & transcripts |
| Title formula clustering & click triggers | Computed locally over crawled outliers |
| Niche analyzer scores (`Market Size`, `Unsaturated`, `Profitable`) | Computed locally over crawled niche sample |
| RPM, monthly revenue & AdSense status | Heuristic estimates / public-page hint (clearly labelled) |
| Audience demographics (age, gender, income) | Not public on YouTube (inferred cautiously from content) |
| Historical momentum & terminated channels | Accumulates locally from day 1 via `watchlist_run` |

## Vietnamese Quickstart (Tóm tắt nhanh)

`yt-research-local` giúp chạy lại trọn bộ **18 Agent Skills nghiên cứu YouTube** mà **không cần nạp credit hay API key**. Sau khi clone và chạy `npm install && npm run build`:
- Cài thẳng vào **Antigravity**: `npm run install:agy`
- Chạy thử CLI: `node dist/cli/index.js channel @AlexHormozi --videos 20`
- Đổi vị trí lưu DB SQLite nếu muốn: đặt biến môi trường `YT_RESEARCH_DB=/duong/dan/cache.db`.

## License & Attribution

MIT © 2026 [xuanvinh1997](https://github.com/xuanvinh1997). Adapted workflows under `skills/`, `agents/`, and `playbooks/` originate from [TubeLabHQ/youtube-research-skills](https://github.com/TubeLabHQ/youtube-research-skills) (MIT).
