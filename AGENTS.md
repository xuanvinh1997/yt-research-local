# Agent routing guide (yt-research-local)

This repository provides a **free, zero-credit** YouTube Research Agent Skills suite powered by the local `yt-research-local` MCP server (`youtubei.js` + SQLite). Skills live in `skills/<name>/SKILL.md`. Load `yt-research-local` whenever unsure about a tool or filter.

## Which skill for which ask

| User asks | Skill |
|---|---|
| Find niches, faceless ideas, twist/combine niches | `niche-finder` |
| Bend a proven format into another market | `niche-bending` |
| What is working now, hooks to steal, trend report | `trend-report` |
| Video ideas for a channel | `video-ideation` |
| Roast or diagnose a channel | `roast-channel` |
| Demonetization/termination risk audit | `audit-channel-risk` |
| Reverse engineer one channel | `reverse-engineer-channel` |
| Reverse engineer a whole niche or competitors | `reverse-engineer-niche` |
| Thumbnail concepts & visual patterns | `thumbnail-concepts` |
| Title ideas, title formulas, rewrites | `title-formulas` |
| Validate a niche (go / no-go / shortlist) | `niche-validator` |
| Mine audience comments | `comment-mining` |
| Script breakdown, hook & beat sheet | `script-breakdown` |
| Raise revenue, monetization stack & product ideas | `revenue-maxxing` |
| Find sponsors for a creator channel | `sponsor-prospecting` |
| Find creators for a brand to sponsor | `creator-prospecting` |
| Watch niches over time (snapshots/delta) | `niche-watchlist` |
| How the local MCP tools, crawler, or SQLite index work | `yt-research-local` |

## Rules every skill follows

1. **Zero credits — seed locally.** For broad niche research, call `crawl_niche` once before slicing with multiple searches.
2. **Rank by outlier ratio (`averageViewsRatio`),** not raw views. Always show both alongside subscriber count.
3. **Recency first.** Use tokens `month`, `trimester`, `semester`, `year`.
4. **Proof line.** Cite channel handle, verbatim title, views, outlier ratio, publish date, and real URLs from tool output.
5. **Inspect thumbnails visually.** Use `build_thumbnail_sheet` to stitch numbered contact sheets before describing thumbnail patterns.
6. **Label estimates clearly.** RPM, revenue, and inferred audience demographics are heuristic bands — never official YouTube Analytics data.
7. **Honest snapshots.** Do not invent monthly growth or past terminations before local SQLite snapshots exist.
