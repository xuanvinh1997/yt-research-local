import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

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

async function fetchThumbnailBuffer(videoId: string): Promise<Buffer | null> {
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
    .map(
      (e) => `<a class="card" href="https://www.youtube.com/watch?v=${e.videoId}" target="_blank">
      <span class="badge">#${e.index}</span>
      <img src="${e.thumbnailUrl}" alt="${e.videoId}" loading="lazy" />
      <span class="id">${e.videoId}</span>
    </a>`,
    )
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
  options: { cols?: number } = {},
): Promise<ContactSheetResult> {
  const uniqueIds = [...new Set(videoIds.map((id) => id.trim()).filter(Boolean))].slice(0, 60);
  const cols = options.cols ?? COLS;
  const targetPng =
    outputPath || join(homedir(), '.yt-research-local', 'sheets', `sheet-${Date.now()}.png`);
  const targetHtml = targetPng.replace(/\.png$/i, '.html');
  mkdirSync(dirname(targetPng), { recursive: true });

  const buffers = await fetchBatchWithConcurrency(uniqueIds, 5, (id) => fetchThumbnailBuffer(id));

  const failedIds: string[] = [];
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
