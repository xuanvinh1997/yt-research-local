import { Innertube, Log } from 'youtubei.js';

// CRITICAL: Keep stdout clean for MCP stdio JSON-RPC transport.
Log.setLevel(Log.Level.NONE);

let innertubePromise: Promise<Innertube> | null = null;

export async function getInnertube(): Promise<Innertube> {
  if (!innertubePromise) {
    innertubePromise = Innertube.create({
      lang: 'en',
      location: 'US',
      retrieve_player: false,
      generate_session_locally: true,
    });
  }
  return innertubePromise;
}

// Simple concurrency limiter + minimum spacing pacer + retries for Innertube calls
const MAX_CONCURRENCY = 3;
const MIN_SPACING_MS = 150;
let activeCount = 0;
let lastStartTime = 0;
const waitQueue: Array<() => void> = [];

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function acquireSlot(): Promise<void> {
  if (activeCount >= MAX_CONCURRENCY) {
    await new Promise<void>((resolve) => waitQueue.push(resolve));
  }
  activeCount++;
  const now = Date.now();
  const wait = Math.max(0, MIN_SPACING_MS - (now - lastStartTime));
  if (wait > 0) await sleep(wait);
  lastStartTime = Date.now();
}

function releaseSlot(): void {
  activeCount--;
  const next = waitQueue.shift();
  if (next) next();
}

export async function runPaced<T>(fn: () => Promise<T>, retries = 2): Promise<T> {
  await acquireSlot();
  try {
    let lastError: unknown;
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        return await fn();
      } catch (error) {
        lastError = error;
        const msg = error instanceof Error ? error.message : String(error);
        const isTransient = /429|500|502|503|504|ECONNRESET|ETIMEDOUT|fetch failed/i.test(msg);
        if (!isTransient || attempt === retries) {
          throw error;
        }
        await sleep(500 * 2 ** attempt);
      }
    }
    throw lastError;
  } finally {
    releaseSlot();
  }
}

export function parseVideoId(input: string): string {
  const trimmed = input.trim();
  if (/^[A-Za-z0-9_-]{11}$/.test(trimmed)) return trimmed;

  const patterns = [
    /[?&]v=([A-Za-z0-9_-]{11})/,
    /youtu\.be\/([A-Za-z0-9_-]{11})/,
    /youtube\.com\/shorts\/([A-Za-z0-9_-]{11})/,
    /youtube\.com\/embed\/([A-Za-z0-9_-]{11})/,
    /youtube\.com\/live\/([A-Za-z0-9_-]{11})/,
  ];
  for (const p of patterns) {
    const m = trimmed.match(p);
    if (m) return m[1];
  }
  return trimmed;
}

export function parseCount(input: unknown): number | null {
  if (typeof input === 'number' && Number.isFinite(input)) return Math.round(input);
  if (!input) return null;
  const text = String(input).trim().replace(/,/g, '');
  if (/^no\s+views?$/i.test(text)) return 0;

  const match = text.match(/(\d+(?:\.\d+)?)\s*([KMBT])?/i);
  if (!match) return null;
  const value = parseFloat(match[1]);
  if (!Number.isFinite(value)) return null;
  const unit = (match[2] || '').toUpperCase();
  const multiplier =
    unit === 'K' ? 1e3 : unit === 'M' ? 1e6 : unit === 'B' ? 1e9 : unit === 'T' ? 1e12 : 1;
  return Math.round(value * multiplier);
}

export function parseDuration(input: unknown): number | null {
  if (typeof input === 'number' && Number.isFinite(input)) return Math.round(input);
  if (!input) return null;
  const text = String(input).trim();
  if (!text) return null;

  const parts = text.split(':').map((p) => Number(p.trim()));
  if (parts.some((p) => !Number.isFinite(p) || p < 0)) return null;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 1) return parts[0];
  return null;
}

export function parseRelativeDate(input: unknown, nowMs: number = Date.now()): string | null {
  if (!input) return null;
  const text = String(input)
    .trim()
    .replace(/^(streamed|premiered|published|joined)\s+/i, '');
  if (!text) return null;

  // Exact date like "Nov 12, 2025" or ISO
  const relMatch = text.match(/(\d+)\s+(second|minute|hour|day|week|month|year)s?\s+ago/i);
  if (relMatch) {
    const qty = Number(relMatch[1]);
    const unit = relMatch[2].toLowerCase();
    const msMap: Record<string, number> = {
      second: 1000,
      minute: 60 * 1000,
      hour: 60 * 60 * 1000,
      day: 24 * 60 * 60 * 1000,
      week: 7 * 24 * 60 * 60 * 1000,
      month: 30.44 * 24 * 60 * 60 * 1000,
      year: 365.25 * 24 * 60 * 60 * 1000,
    };
    const delta = qty * (msMap[unit] ?? 0);
    return new Date(nowMs - delta).toISOString();
  }

  const parsed = Date.parse(text);
  if (Number.isFinite(parsed)) return new Date(parsed).toISOString();
  return null;
}

export function textOf(node: unknown): string {
  if (!node) return '';
  if (typeof node === 'string') return node;
  if (typeof node === 'object') {
    const obj = node as Record<string, unknown>;
    if (typeof obj.text === 'string') return obj.text;
    if (typeof obj.simpleText === 'string') return obj.simpleText;
    if (typeof obj.toString === 'function' && obj.toString !== Object.prototype.toString) {
      const s = String(obj.toString());
      if (s && s !== '[object Object]') return s;
    }
    if (Array.isArray(obj.runs)) {
      return obj.runs.map((r) => textOf(r)).join('');
    }
  }
  return '';
}

export async function resolveChannelId(yt: Innertube, input: string): Promise<string> {
  const trimmed = input.trim();
  if (/^UC[\w-]{22}$/.test(trimmed)) return trimmed;

  // Handle full URLs containing /channel/UC...
  const directMatch = trimmed.match(/youtube\.com\/channel\/(UC[\w-]{22})/);
  if (directMatch) return directMatch[1];

  let urlToResolve: string;
  if (/^https?:\/\//i.test(trimmed)) {
    urlToResolve = trimmed;
  } else if (trimmed.startsWith('@')) {
    urlToResolve = `https://www.youtube.com/${trimmed}`;
  } else {
    urlToResolve = `https://www.youtube.com/@${trimmed}`;
  }

  try {
    const resolved = await runPaced(() => yt.resolveURL(urlToResolve));
    const browseId = (resolved as { payload?: { browseId?: string } })?.payload?.browseId;
    if (browseId && /^UC[\w-]{22}$/.test(browseId)) return browseId;
  } catch {
    // Fall through to search fallback
  }

  const searchRes = await runPaced(() => yt.search(trimmed, { type: 'channel' }));
  const channels = ((searchRes as unknown as { channels?: Array<Record<string, unknown>> })?.channels ?? []);
  const first = channels[0];
  const candidateId = first?.id;
  if (typeof candidateId === 'string' && /^UC[\w-]{22}$/.test(candidateId)) {
    return candidateId;
  }

  throw new Error(`Could not resolve YouTube channel ID for "${input}"`);
}
