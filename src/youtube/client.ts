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
    }).catch((err) => {
      // Clear poisoned singleton so subsequent calls can retry initialization
      innertubePromise = null;
      throw err;
    });
  }
  return innertubePromise;
}

// Concurrency limiter + race-free synchronous spacing pacer + retry outside slot with jitter + timeout
const MAX_CONCURRENCY = 3;
const MIN_SPACING_MS = 160;
const DEFAULT_TIMEOUT_MS = 20_000;
let activeCount = 0;
let nextSlotTime = 0;
const waitQueue: Array<() => void> = [];

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isTransientError(error: unknown): boolean {
  if (!error) return false;
  const status = (error as { status?: number; status_code?: number }).status ??
    (error as { status?: number; status_code?: number }).status_code;
  if (typeof status === 'number' && [408, 429, 500, 502, 503, 504].includes(status)) {
    return true;
  }
  const msg = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  return /\b(408|429|500|502|503|504)\b|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|UND_ERR_CONNECT_TIMEOUT|AbortError|TimeoutError|fetch failed/i.test(
    msg,
  );
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return promise;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`TimeoutError: request exceeded ${timeoutMs}ms`));
    }, timeoutMs);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

async function acquireSlot(): Promise<void> {
  if (activeCount >= MAX_CONCURRENCY) {
    await new Promise<void>((resolve) => waitQueue.push(resolve));
  }
  activeCount++;
  // Reserve next slot timestamp synchronously before awaiting so concurrent callers never collide
  const now = Date.now();
  const scheduled = Math.max(now, nextSlotTime);
  nextSlotTime = scheduled + MIN_SPACING_MS;
  const delay = scheduled - now;
  if (delay > 0) await sleep(delay);
}

function releaseSlot(): void {
  activeCount = Math.max(0, activeCount - 1);
  const next = waitQueue.shift();
  if (next) next();
}

export async function runPaced<T>(
  fn: () => Promise<T>,
  retries = 2,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    await acquireSlot();
    try {
      return await withTimeout(fn(), timeoutMs);
    } catch (error) {
      lastError = error;
      if (!isTransientError(error) || attempt === retries) {
        throw error;
      }
    } finally {
      releaseSlot();
    }
    // Backoff with jitter happens outside the slot so other requests aren't stalled
    const base = 500 * 2 ** attempt;
    const jitter = Math.floor(Math.random() * 250);
    await sleep(base + jitter);
  }
  throw lastError;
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
  const raw = String(input).trim().replace(/\u00A0/g, ' ');
  if (/^no\s+views?$/i.test(raw)) return 0;

  // Match number with optional unit (K/M/B/T/mil)
  const match = raw.match(/(\d[\d.,\s]*)\s*(K|M|B|T|mil)?\b/i);
  if (!match) return null;

  let numStr = match[1].replace(/\s+/g, '');
  const unit = (match[2] || '').toUpperCase();

  if (unit) {
    // With unit suffix (e.g. "1,2K" or "1.2K"), treat comma as decimal separator
    numStr = numStr.replace(/,/g, '.');
  } else if (/^\d{1,3}(?:\.\d{3})+$/.test(numStr)) {
    // European thousands separator (e.g. "1.234.567")
    numStr = numStr.replace(/\./g, '');
  } else if (/^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(numStr)) {
    // US thousands separator (e.g. "1,234,567" or "1,234.5")
    numStr = numStr.replace(/,/g, '');
  } else if (/^\d+,\d{1,2}$/.test(numStr)) {
    // Decimal comma without unit (e.g. "12,5")
    numStr = numStr.replace(',', '.');
  } else {
    numStr = numStr.replace(/,/g, '');
  }

  const value = parseFloat(numStr);
  if (!Number.isFinite(value)) return null;
  const multiplier =
    unit === 'K' || unit === 'MIL'
      ? 1e3
      : unit === 'M'
        ? 1e6
        : unit === 'B'
          ? 1e9
          : unit === 'T'
            ? 1e12
            : 1;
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
  if (Array.isArray(node)) {
    return node.map((item) => textOf(item)).join('');
  }
  if (typeof node === 'object') {
    const obj = node as Record<string, unknown>;
    if (typeof obj.text === 'string') return obj.text;
    if (typeof obj.simpleText === 'string') return obj.simpleText;
    if (Array.isArray(obj.runs)) {
      return obj.runs.map((r) => textOf(r)).join('');
    }
    if (typeof obj.toString === 'function' && obj.toString !== Object.prototype.toString) {
      const s = String(obj.toString());
      if (s && s !== '[object Object]') return s;
    }
  }
  return '';
}

function isAllowedYouTubeUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    const host = parsed.hostname.toLowerCase();
    return host === 'youtube.com' || host.endsWith('.youtube.com') || host === 'youtu.be';
  } catch {
    return false;
  }
}

export async function resolveChannelId(yt: Innertube, input: string): Promise<string> {
  const trimmed = input.trim();
  if (/^UC[\w-]{22}$/.test(trimmed)) return trimmed;

  const directMatch = trimmed.match(/youtube\.com\/channel\/(UC[\w-]{22})/i);
  if (directMatch) return directMatch[1];

  let urlToResolve: string | null = null;
  if (/^https?:\/\//i.test(trimmed)) {
    if (!isAllowedYouTubeUrl(trimmed)) {
      throw new Error(`Unsupported non-YouTube URL for channel resolution: "${trimmed}"`);
    }
    urlToResolve = trimmed;
  } else if (trimmed.startsWith('@')) {
    urlToResolve = `https://www.youtube.com/${trimmed}`;
  } else {
    urlToResolve = `https://www.youtube.com/@${trimmed}`;
  }

  try {
    const resolved = await runPaced(() => yt.resolveURL(urlToResolve!));
    const browseId = (resolved as { payload?: { browseId?: string } })?.payload?.browseId;
    if (browseId && /^UC[\w-]{22}$/.test(browseId)) return browseId;
  } catch {
    // Fall through to exact search fallback
  }

  const targetNorm = trimmed.replace(/^@/, '').toLowerCase();
  const searchRes = await runPaced(() => yt.search(trimmed, { type: 'channel' }));
  const channels = ((searchRes as unknown as { channels?: Array<Record<string, unknown>> })?.channels ?? []);
  for (const ch of channels) {
    const candidateId = ch?.id;
    if (typeof candidateId !== 'string' || !/^UC[\w-]{22}$/.test(candidateId)) continue;
    const author = (ch.author ?? {}) as Record<string, unknown>;
    const title = (textOf(author.name) || textOf(ch.title)).trim().toLowerCase();
    const url = typeof author.url === 'string' ? author.url.toLowerCase() : '';
    const handle = (url.match(/\/@([a-z0-9._-]+)/)?.[1] ?? '').toLowerCase();
    if (handle === targetNorm || title === targetNorm) {
      return candidateId;
    }
  }

  throw new Error(`Could not resolve YouTube channel ID for "${input}"`);
}
