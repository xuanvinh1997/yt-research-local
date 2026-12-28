import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { ResearchRepository } from '../db/repository.js';
import { parseVideoId } from '../youtube/client.js';
import { fetchChannelWithVideos } from '../youtube/fetchers.js';
import { mean } from './stats.js';

export interface ContactSheetResult {
  sheetPath: string;
  htmlPath: string | null;
  renderedCount: number;
  failedIds: string[];
  method: 'sharp-png' | 'html-fallback';
  entries: Array<{ index: number; videoId: string; thumbnailUrl: string }>;
}

const THUMB_W = 320;
const THUMB_H = 180;
const COLS = 5;
const GAP = 8;
const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function assertAllowedOutputPath(outputPath: string, allowedRoots?: string[]): string {
  const abs = resolve(outputPath);
  if (!allowedRoots || allowedRoots.length === 0) return abs;
  const ok = allowedRoots.some((root) => {
    const absRoot = resolve(root);
    return abs === absRoot || abs.startsWith(`${absRoot}/`);
  });
  if (!ok) {
    throw new Error(`Output path is outside allowed roots: ${outputPath}`);
  }
  return abs;
}

function normalizeValidVideoId(raw: string): string | null {
  const id = parseVideoId(raw);
  return VIDEO_ID_RE.test(id) ? id : null;
}

async function fetchThumbnailBuffer(videoId: string): Promise<Buffer | null> {
  if (!VIDEO_ID_RE.test(videoId)) return null;
  const url = `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`;
  try {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(8000),
      headers: { 'User-Agent': 'Mozilla/5.0' },
    });
    if (!res.ok) return null;
    const arrayBuf = await res.arrayBuffer();
    if (arrayBuf.byteLength < 500) return null;
    return Buffer.from(arrayBuf);
  } catch {
    return null;
  }
}

async function fetchBatchWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;

  async function worker() {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await fn(items[idx]);
    }
  }

  const workers = Array.from({ length: Math.min(limit, items.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

function makeBadgeSvg(num: number): Buffer {
  const label = `#${num}`;
  const width = label.length >= 3 ? 52 : 42;
  const svg = `<svg width="${width}" height="28" xmlns="http://www.w3.org/2000/svg">
    <rect x="0" y="0" width="${width}" height="28" rx="6" fill="rgba(0,0,0,0.82)"/>
    <text x="${width / 2}" y="19" text-anchor="middle" font-family="Arial,Helvetica,sans-serif" font-size="15" font-weight="bold" fill="#ffffff">${label}</text>
  </svg>`;
  return Buffer.from(svg);
}

function buildHtmlSheet(
  entries: Array<{ index: number; videoId: string; thumbnailUrl: string }>,
  htmlPath: string,
): void {
  const cards = entries
    .map((e) => {
      const safeId = escapeHtml(e.videoId);
      const safeUrl = escapeHtml(e.thumbnailUrl);
      return `<a class="card" href="https://www.youtube.com/watch?v=${safeId}" target="_blank" rel="noopener noreferrer">
      <span class="badge">#${e.index}</span>
      <img src="${safeUrl}" alt="${safeId}" loading="lazy" />
      <span class="id">${safeId}</span>
    </a>`;
    })
    .join('\n');

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Thumbnail Contact Sheet (${entries.length})</title>
<style>
  body { font-family: system-ui, -apple-system, sans-serif; background: #111; color: #eee; margin: 16px; }
  h1 { font-size: 18px; margin: 0 0 12px; }
  .grid { display: grid; grid-template-columns: repeat(5, 1fr); gap: 10px; }
  .card { position: relative; display: block; text-decoration: none; color: #ccc; background: #1c1c1c; border-radius: 8px; overflow: hidden; }
  .card img { width: 100%; display: block; aspect-ratio: 16 / 9; object-fit: cover; }
  .badge { position: absolute; top: 6px; left: 6px; background: rgba(0,0,0,0.82); color: #fff; font-weight: 700; font-size: 13px; padding: 2px 7px; border-radius: 5px; }
  .id { display: block; font-size: 11px; padding: 4px 8px; font-family: monospace; }
</style>
</head>
<body>
<h1>Thumbnail Contact Sheet (${entries.length} videos)</h1>
<div class="grid">
${cards}
</div>
</body>
</html>`;

  mkdirSync(dirname(htmlPath), { recursive: true });
  writeFileSync(htmlPath, html, 'utf8');
}

export async function buildThumbnailContactSheet(
  videoIds: string[],
  outputPath?: string,
  options: { cols?: number; allowedRoots?: string[] } = {},
): Promise<ContactSheetResult> {
  const uniqueIds: string[] = [];
  const failedIds: string[] = [];
  const seen = new Set<string>();
  for (const raw of videoIds) {
    const valid = normalizeValidVideoId(raw);
    if (!valid) {
      if (raw.trim()) failedIds.push(raw.trim().slice(0, 32));
      continue;
    }
    if (seen.has(valid)) continue;
    seen.add(valid);
    uniqueIds.push(valid);
    if (uniqueIds.length >= 60) break;
  }

  const cols = options.cols ?? COLS;
  const rawTarget =
    outputPath || join(homedir(), '.yt-research-local', 'sheets', `sheet-${Date.now()}.png`);
  const checkedTarget = assertAllowedOutputPath(rawTarget, options.allowedRoots);
  const targetPng = /\.png$/i.test(checkedTarget) ? checkedTarget : `${checkedTarget}.png`;
  const targetHtml = targetPng.replace(/\.png$/i, '.html');
  mkdirSync(dirname(targetPng), { recursive: true });

  const buffers = await fetchBatchWithConcurrency(uniqueIds, 5, (id) => fetchThumbnailBuffer(id));
  const loaded: Array<{ index: number; videoId: string; buffer: Buffer; thumbnailUrl: string }> = [];

  uniqueIds.forEach((id, i) => {
    const buf = buffers[i];
    if (!buf) {
      failedIds.push(id);
      return;
    }
    loaded.push({
      index: loaded.length + 1,
      videoId: id,
      buffer: buf,
      thumbnailUrl: `https://i.ytimg.com/vi/${id}/mqdefault.jpg`,
    });
  });

  const entries = loaded.map(({ index, videoId, thumbnailUrl }) => ({ index, videoId, thumbnailUrl }));
  buildHtmlSheet(entries, targetHtml);

  if (loaded.length === 0) {
    return {
      sheetPath: targetHtml,
      htmlPath: targetHtml,
      renderedCount: 0,
      failedIds,
      method: 'html-fallback',
      entries,
    };
  }

  try {
    const sharpMod = await import('sharp');
    const sharp = sharpMod.default;
    const rows = Math.ceil(loaded.length / cols);
    const canvasW = cols * THUMB_W + (cols + 1) * GAP;
    const canvasH = rows * THUMB_H + (rows + 1) * GAP;

    const composites: Array<{ input: Buffer; left: number; top: number }> = [];
    for (let i = 0; i < loaded.length; i++) {
      const col = i % cols;
      const row = Math.floor(i / cols);
      const left = GAP + col * (THUMB_W + GAP);
      const top = GAP + row * (THUMB_H + GAP);

      const resized = await sharp(loaded[i].buffer)
        .resize(THUMB_W, THUMB_H, { fit: 'cover' })
        .toBuffer();

      composites.push({ input: resized, left, top });
      composites.push({ input: makeBadgeSvg(loaded[i].index), left: left + 6, top: top + 6 });
    }

    await sharp({
      create: {
        width: canvasW,
        height: canvasH,
        channels: 4,
        background: { r: 17, g: 17, b: 17, alpha: 1 },
      },
    })
      .composite(composites)
      .png()
      .toFile(targetPng);

    return {
      sheetPath: targetPng,
      htmlPath: targetHtml,
      renderedCount: loaded.length,
      failedIds,
      method: 'sharp-png',
      entries,
    };
  } catch {
    return {
      sheetPath: targetHtml,
      htmlPath: targetHtml,
      renderedCount: loaded.length,
      failedIds,
      method: 'html-fallback',
      entries,
    };
  }
}

export interface ThumbnailMetricItem {
  videoId: string;
  title: string;
  averageViewsRatio: number | null;
  medianViewsRatio: number | null;
  isOutlier: boolean;
  brightness: number;
  contrast: number;
  saturation: number;
  dominantHex: string;
  tone: 'dark' | 'mid' | 'bright';
}

export interface ThumbnailMetricsReport {
  analyzedCount: number;
  failedIds: string[];
  outlierAvg: {
    count: number;
    brightness: number | null;
    contrast: number | null;
    saturation: number | null;
    darkSharePct: number | null;
  };
  baselineAvg: {
    count: number;
    brightness: number | null;
    contrast: number | null;
    saturation: number | null;
    darkSharePct: number | null;
  };
  deltas: {
    brightnessDiff: number | null;
    contrastDiff: number | null;
    saturationDiff: number | null;
  };
  topDominantColors: Array<{ hex: string; count: number }>;
  items: ThumbnailMetricItem[];
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return `#${clamp(r)}${clamp(g)}${clamp(b)}`;
}

function srgbToLinear(channel255: number): number {
  const s = channel255 / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

export function computePerPixelImageMetrics(raw: Buffer, channels: number): {
  brightness: number;
  contrast: number;
  saturation: number;
} {
  const pixelCount = Math.floor(raw.length / channels);
  if (pixelCount <= 0) {
    return { brightness: 0, contrast: 0, saturation: 0 };
  }

  let lumSum = 0;
  let lumSqSum = 0;
  let satSum = 0;

  for (let i = 0; i < raw.length - (channels - 1); i += channels) {
    const r = raw[i];
    const g = raw[i + 1];
    const b = raw[i + 2];

    // Linearized BT.709 luminance mapped to perceived 0..255 scale
    const linY = 0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b);
    const luma = Math.sqrt(Math.max(0, linY)) * 255;
    lumSum += luma;
    lumSqSum += luma * luma;

    // True per-pixel HSV saturation (avoids complementary neon colors cancelling in global RGB mean)
    const maxC = Math.max(r, g, b);
    const minC = Math.min(r, g, b);
    satSum += maxC > 0 ? (maxC - minC) / maxC : 0;
  }

  const meanLum = lumSum / pixelCount;
  const variance = Math.max(0, lumSqSum / pixelCount - meanLum * meanLum);
  const rmsContrast = Math.sqrt(variance);
  const meanSatPct = (satSum / pixelCount) * 100;

  return {
    brightness: Number(meanLum.toFixed(1)),
    contrast: Number(rmsContrast.toFixed(1)),
    saturation: Number(meanSatPct.toFixed(1)),
  };
}

export async function analyzeThumbnailMetrics(
  repo: ResearchRepository,
  input: { videoIds?: string[]; query?: string; channel?: string; maxVideos?: number },
): Promise<ThumbnailMetricsReport> {
  const maxVideos = Math.min(Math.max(input.maxVideos ?? 20, 1), 40);
  const targets: Array<{
    videoId: string;
    title: string;
    averageViewsRatio: number | null;
    medianViewsRatio: number | null;
    isOutlier: boolean;
  }> = [];

  if (input.videoIds && input.videoIds.length > 0) {
    for (const rawId of input.videoIds.slice(0, maxVideos)) {
      const id = normalizeValidVideoId(rawId);
      if (!id) continue;
      const existing = repo.getVideoById(id);
      targets.push({
        videoId: id,
        title: existing?.title ?? id,
        averageViewsRatio: existing?.averageViewsRatio ?? null,
        medianViewsRatio: existing?.medianViewsRatio ?? null,
        isOutlier: existing?.isOutlier ?? false,
      });
    }
  } else if (input.channel) {
    const res = await fetchChannelWithVideos(repo, input.channel, { maxVideos: Math.max(maxVideos, 25) });
    const sorted = [...res.videos].sort((a, b) => (b.averageViewsRatio ?? 0) - (a.averageViewsRatio ?? 0));
    const half = Math.ceil(maxVideos / 2);
    const chosen = [...sorted.slice(0, half), ...sorted.slice(-Math.floor(maxVideos / 2))];
    const seen = new Set<string>();
    for (const v of chosen) {
      if (seen.has(v.videoId)) continue;
      seen.add(v.videoId);
      targets.push({
        videoId: v.videoId,
        title: v.title,
        averageViewsRatio: v.averageViewsRatio,
        medianViewsRatio: v.medianViewsRatio,
        isOutlier: v.isOutlier,
      });
    }
  } else {
    const hits = repo.queryOutliers({ query: input.query, size: maxVideos });
    for (const h of hits) {
      targets.push({
        videoId: h.videoId,
        title: h.title,
        averageViewsRatio: h.averageViewsRatio,
        medianViewsRatio: h.medianViewsRatio,
        isOutlier: h.isOutlier,
      });
    }
  }

  const buffers = await fetchBatchWithConcurrency(targets, 5, (t) => fetchThumbnailBuffer(t.videoId));
  const sharpMod = await import('sharp');
  const sharp = sharpMod.default;

  const items: ThumbnailMetricItem[] = [];
  const failedIds: string[] = [];
  const colorCounts = new Map<string, number>();

  for (let i = 0; i < targets.length; i++) {
    const t = targets[i];
    const buf = buffers[i];
    if (!buf) {
      failedIds.push(t.videoId);
      continue;
    }
    try {
      const [stats, rawRes] = await Promise.all([
        sharp(buf).stats(),
        sharp(buf).resize(160, 90, { fit: 'cover' }).removeAlpha().raw().toBuffer({ resolveWithObject: true }),
      ]);
      const metrics = computePerPixelImageMetrics(rawRes.data, rawRes.info.channels);
      const dominantHex = rgbToHex(stats.dominant.r, stats.dominant.g, stats.dominant.b);
      const tone: ThumbnailMetricItem['tone'] =
        metrics.brightness < 95 ? 'dark' : metrics.brightness <= 160 ? 'mid' : 'bright';

      colorCounts.set(dominantHex, (colorCounts.get(dominantHex) ?? 0) + 1);
      items.push({
        videoId: t.videoId,
        title: t.title,
        averageViewsRatio: t.averageViewsRatio,
        medianViewsRatio: t.medianViewsRatio,
        isOutlier: t.isOutlier,
        brightness: metrics.brightness,
        contrast: metrics.contrast,
        saturation: metrics.saturation,
        dominantHex,
        tone,
      });
    } catch {
      failedIds.push(t.videoId);
    }
  }

  const summarize = (group: ThumbnailMetricItem[]) => {
    if (group.length === 0) {
      return { count: 0, brightness: null, contrast: null, saturation: null, darkSharePct: null };
    }
    return {
      count: group.length,
      brightness: Number(mean(group.map((g) => g.brightness)).toFixed(1)),
      contrast: Number(mean(group.map((g) => g.contrast)).toFixed(1)),
      saturation: Number(mean(group.map((g) => g.saturation)).toFixed(1)),
      darkSharePct: Math.round((group.filter((g) => g.tone === 'dark').length / group.length) * 100),
    };
  };

  const outliers = items.filter(
    (it) => it.isOutlier || (it.averageViewsRatio !== null && it.averageViewsRatio >= 1.5) || (it.medianViewsRatio !== null && it.medianViewsRatio >= 2.0),
  );
  // Exclude items with null averageViewsRatio so unindexed videoIds do not pollute baselineAvg
  const baseline = items.filter(
    (it) => !outliers.includes(it) && it.averageViewsRatio !== null && it.averageViewsRatio < 1.1,
  );

  const outlierAvg = summarize(outliers);
  const baselineAvg = summarize(baseline);

  const diff = (a: number | null, b: number | null) =>
    a !== null && b !== null ? Number((a - b).toFixed(1)) : null;

  const topDominantColors = [...colorCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([hex, count]) => ({ hex, count }));

  return {
    analyzedCount: items.length,
    failedIds,
    outlierAvg,
    baselineAvg,
    deltas: {
      brightnessDiff: diff(outlierAvg.brightness, baselineAvg.brightness),
      contrastDiff: diff(outlierAvg.contrast, baselineAvg.contrast),
      saturationDiff: diff(outlierAvg.saturation, baselineAvg.saturation),
    },
    topDominantColors,
    items,
  };
}
