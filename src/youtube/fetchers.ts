import type {
  ChannelRecord,
  CommentItem,
  CommentsFetchResult,
  ExternalLink,
  SponsorRecord,
  TranscriptEvent,
  VideoRecord,
} from '../types.js';
import type { ResearchRepository } from '../db/repository.js';
import {
  extractTopTagsFromTitles,
  computeVideoOutlierStats,
  detectContentFormatSignals,
  detectPrimaryLanguage,
  estimateRpmAndRevenue,
  resolveRecencyDate,
} from '../analytics/stats.js';
import { extractTitleFormula } from '../analytics/formulas.js';
import {
  extractSponsorsFromText,
  extractSpokenSponsorsFromTranscript,
  groupDetections,
} from '../analytics/sponsors.js';
import {
  getInnertube,
  parseCount,
  parseDuration,
  parseRelativeDate,
  parseVideoId,
  resolveChannelId,
  runPaced,
  textOf,
} from './client.js';

const CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
const VIDEO_INFO_TTL_MS = 60 * 1000; // 60s singleflight cache for video info calls

const videoInfoCache = new Map<string, { expiresAt: number; promise: Promise<unknown> }>();

async function cachedVideoCall<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const now = Date.now();
  const existing = videoInfoCache.get(key);
  if (existing && existing.expiresAt > now) {
    return existing.promise as Promise<T>;
  }
  const promise = fn().catch((err) => {
    videoInfoCache.delete(key);
    throw err;
  });
  videoInfoCache.set(key, { expiresAt: now + VIDEO_INFO_TTL_MS, promise });
  if (videoInfoCache.size > 100) {
    for (const [k, v] of videoInfoCache.entries()) {
      if (v.expiresAt <= now) videoInfoCache.delete(k);
    }
  }
  return promise;
}

async function getBasicInfoCached(yt: Awaited<ReturnType<typeof getInnertube>>, videoId: string, client?: 'ANDROID') {
  const key = `basic:${videoId}:${client ?? 'WEB'}`;
  return cachedVideoCall(key, () =>
    runPaced(() => (client ? yt.getBasicInfo(videoId, { client }) : yt.getBasicInfo(videoId))),
  );
}

async function getFullInfoCached(yt: Awaited<ReturnType<typeof getInnertube>>, videoId: string) {
  const key = `full:${videoId}`;
  return cachedVideoCall(key, () => runPaced(() => yt.getInfo(videoId)));
}

function extractHandle(metadata: Record<string, unknown>, channelId: string): string | null {
  const vanityUrl = typeof metadata.vanity_channel_url === 'string' ? metadata.vanity_channel_url : '';
  const matchVanity = vanityUrl.match(/\/(@[A-Za-z0-9._-]+)/);
  if (matchVanity) return matchVanity[1];

  const externalId = typeof metadata.external_id === 'string' ? metadata.external_id : channelId;
  if (typeof metadata.title === 'string' && metadata.title.startsWith('@')) return metadata.title;
  void externalId;
  return null;
}

function extractThumbnails(node: Record<string, unknown>): string | null {
  const thumbs = node.thumbnails ?? node.thumbnail ?? node.avatar;
  if (Array.isArray(thumbs) && thumbs.length > 0) {
    const first = thumbs[0] as Record<string, unknown>;
    if (typeof first?.url === 'string') return first.url;
  }
  if (thumbs && typeof thumbs === 'object') {
    const obj = thumbs as Record<string, unknown>;
    if (Array.isArray(obj.image) && obj.image.length > 0) {
      const first = obj.image[0] as Record<string, unknown>;
      if (typeof first?.url === 'string') return first.url;
    }
    if (Array.isArray(obj.sources) && obj.sources.length > 0) {
      const first = obj.sources[0] as Record<string, unknown>;
      if (typeof first?.url === 'string') return first.url;
    }
  }
  return null;
}

function extractLockupDuration(node: Record<string, unknown>): number | null {
  const contentImage = node.content_image as Record<string, unknown> | undefined;
  const overlays = Array.isArray(contentImage?.overlays)
    ? (contentImage.overlays as Array<Record<string, unknown>>)
    : [];
  for (const overlay of overlays) {
    const badges = Array.isArray(overlay.badges)
      ? (overlay.badges as Array<Record<string, unknown>>)
      : [];
    for (const badge of badges) {
      const txt = textOf(badge.text);
      const parsed = parseDuration(txt);
      if (parsed !== null && parsed > 0) return parsed;
    }
    const text = textOf(overlay.text);
    const parsedDirect = parseDuration(text);
    if (parsedDirect !== null && parsedDirect > 0) return parsedDirect;
  }
  return null;
}

function parseChannelVideoNode(
  node: Record<string, unknown>,
  channelId: string,
  isShort: boolean,
  nowIso: string,
): VideoRecord | null {
  const nodeType = typeof node.type === 'string' ? node.type : '';

  // YouTube LockupView shape (youtubei.js v18 channel.getVideos())
  if (nodeType === 'LockupView' || (typeof node.content_id === 'string' && node.metadata)) {
    const videoId = typeof node.content_id === 'string' ? node.content_id : '';
    if (!videoId || videoId.length !== 11) return null;

    const meta = (node.metadata ?? {}) as Record<string, unknown>;
    const title = textOf(meta.title);
    if (!title) return null;

    let rawViews = '';
    let publishedText: string | null = null;
    const innerMeta = (meta.metadata ?? {}) as Record<string, unknown>;
    const rows = Array.isArray(innerMeta.metadata_rows)
      ? (innerMeta.metadata_rows as Array<Record<string, unknown>>)
      : [];
    for (const row of rows) {
      const parts = Array.isArray(row.metadata_parts)
        ? (row.metadata_parts as Array<Record<string, unknown>>)
        : [];
      for (const part of parts) {
        const txt = textOf(part.text).trim();
        if (!txt) continue;
        if (/view|watching/i.test(txt) && !rawViews) rawViews = txt;
        else if (/ago|streamed|premiered/i.test(txt) && !publishedText) publishedText = txt;
      }
    }

    const views = parseCount(rawViews);
    const publishedAt = parseRelativeDate(publishedText);
    const durationSeconds = extractLockupDuration(node);

    return {
      videoId,
      channelId,
      title,
      description: null,
      publishedAt,
      publishedText,
      durationSeconds,
      isShort,
      views,
      likes: null,
      commentCount: null,
      thumbnailUrl: `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`,
      defaultAudioLanguage: null,
      tags: [],
      averageViewsRatio: null,
      medianViewsRatio: null,
      zScore: null,
      isOutlier: false,
      titleFormula: extractTitleFormula(title),
      lastFetchedAt: nowIso,
    };
  }

  // ShortsLockupView shape (youtubei.js v18 channel.getShorts())
  const overlayMeta = (node.overlay_metadata ?? {}) as Record<string, unknown>;
  const entityId = typeof node.entity_id === 'string' ? node.entity_id : '';
  const videoId =
    typeof node.id === 'string'
      ? node.id
      : typeof node.video_id === 'string'
        ? node.video_id
        : typeof (node.on_tap_endpoint as Record<string, unknown> | undefined)?.payload === 'object'
          ? String(
              ((node.on_tap_endpoint as Record<string, unknown>).payload as Record<string, unknown>)
                ?.videoId ?? '',
            )
          : entityId.replace(/^shorts-shelf-item-/, '');

  if (!videoId || videoId.length !== 11) return null;

  const title =
    textOf(node.title) ||
    textOf(overlayMeta.primary_text) ||
    (typeof node.accessibility_text === 'string' ? node.accessibility_text.split(',')[0].trim() : '');
  if (!title) return null;

  const rawViews =
    textOf(node.view_count) ||
    textOf(node.short_view_count) ||
    textOf(overlayMeta.secondary_text) ||
    '';
  const views = parseCount(rawViews);

  const publishedText = textOf(node.published) || null;
  const publishedAt = parseRelativeDate(publishedText);

  const durationObj = node.duration as Record<string, unknown> | undefined;
  const durationSeconds =
    typeof durationObj?.seconds === 'number'
      ? Math.round(durationObj.seconds)
      : parseDuration(textOf(node.length_text) || textOf(durationObj?.text));

  const thumbnailUrl = `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`;

  return {
    videoId,
    channelId,
    title,
    description: null,
    publishedAt,
    publishedText,
    durationSeconds,
    isShort,
    views,
    likes: null,
    commentCount: null,
    thumbnailUrl,
    defaultAudioLanguage: null,
    tags: [],
    averageViewsRatio: null,
    medianViewsRatio: null,
    zScore: null,
    isOutlier: false,
    titleFormula: extractTitleFormula(title),
    lastFetchedAt: nowIso,
  };
}

const BROWSER_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36';

export async function checkAdsenseHint(
  channelId: string,
  recentVideoIds: string[] = [],
): Promise<boolean | null> {
  // Step A: Channel page HTML flags (routed through runPaced)
  try {
    const html = await runPaced(async () => {
      const res = await fetch(`https://www.youtube.com/channel/${channelId}`, {
        signal: AbortSignal.timeout(5000),
        headers: {
          'User-Agent': BROWSER_UA,
          'Accept-Language': 'en-US,en;q=0.9',
        },
      });
      if (!res.ok) return '';
      return await res.text();
    }, 1, 8000);
    if (html) {
      if (/"key":"is_monetization_enabled","value":"true"/i.test(html) || /"key":"yt_ad","value":"1"/i.test(html)) {
        return true;
      }
      if (/"key":"is_monetization_enabled","value":"false"/i.test(html)) {
        return false;
      }
    }
  } catch {
    // Fall through to watch-page fallback
  }

  // Step B: Watch-page playerResponse.adPlacements / yt_ad fallback on up to 2 newest videos
  // NOTE: YouTube's "Right to Monetize" ToS can serve ads on non-YPP channels too — treat as a hint only.
  let validWatchPages = 0;
  let explicitFalseCount = 0;
  for (const vid of recentVideoIds.slice(0, 2)) {
    if (!vid || vid.length !== 11) continue;
    try {
      const html = await runPaced(async () => {
        const res = await fetch(`https://www.youtube.com/watch?v=${vid}`, {
          signal: AbortSignal.timeout(6000),
          headers: {
            'User-Agent': BROWSER_UA,
            'Accept-Language': 'en-US,en;q=0.9',
          },
        });
        if (!res.ok) return '';
        return await res.text();
      }, 1, 9000);
      if (!html || !html.includes('ytInitialPlayerResponse')) continue;
      validWatchPages++;

      if (
        html.includes('"adPlacements":[{') ||
        html.includes('"playerAds":[{') ||
        /"key":"yt_ad","value":"1"/i.test(html)
      ) {
        return true;
      }
      if (
        /"key":"yt_ad","value":"0"/i.test(html) ||
        /"key":"is_monetization_enabled","value":"false"/i.test(html)
      ) {
        explicitFalseCount++;
      }
    } catch {
      // Skip transient watch-page failure
    }
  }

  if (validWatchPages > 0 && explicitFalseCount === validWatchPages) {
    return false;
  }
  return null;
}

export interface FetchChannelOptions {
  maxVideos?: number;
  forceRefresh?: boolean;
  cacheTtlMs?: number;
  skipAdsenseCheck?: boolean;
  persist?: boolean;
}

export interface FetchChannelResult {
  channel: ChannelRecord;
  videos: VideoRecord[];
  source: 'cache' | 'live';
  terminated?: boolean;
}

export async function fetchChannelWithVideos(
  repo: ResearchRepository,
  input: string,
  options: FetchChannelOptions = {},
): Promise<FetchChannelResult> {
  const maxVideos = Math.min(Math.max(options.maxVideos ?? 120, 5), 120);
  const ttlMs = options.cacheTtlMs ?? CACHE_TTL_MS;
  const shouldPersist = options.persist ?? true;

  if (!options.forceRefresh) {
    const cached = repo.getChannelByIdOrHandle(input);
    if (cached && !cached.isTerminated && !cached.isStub) {
      const age = Date.now() - Date.parse(cached.lastFetchedAt);
      if (Number.isFinite(age) && age < ttlMs) {
        const cachedVideos = repo.getChannelVideos(cached.channelId, false, maxVideos);
        const hasEnough =
          cachedVideos.length >= maxVideos ||
          (cached.videoCount !== null && cached.videoCount > 0 && cachedVideos.length >= Math.min(cached.videoCount, maxVideos));
        if (cachedVideos.length > 0 && hasEnough) {
          return { channel: cached, videos: cachedVideos, source: 'cache' };
        }
      }
    }
  }

  const yt = await getInnertube();
  const channelId = await resolveChannelId(yt, input);

  let channelObj: Awaited<ReturnType<typeof yt.getChannel>>;
  try {
    channelObj = await runPaced(() => yt.getChannel(channelId));
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (/terminated|removed|does not exist|not found|404/i.test(msg)) {
      const existing = repo.getChannelByIdOrHandle(channelId);
      if (existing) {
        repo.markChannelTerminated(channelId);
        return {
          channel: { ...existing, isTerminated: true },
          videos: repo.getChannelVideos(channelId, false, maxVideos),
          source: 'live',
          terminated: true,
        };
      }
    }
    throw error;
  }

  const nowIso = new Date().toISOString();
  const meta = (channelObj.metadata ?? {}) as Record<string, unknown>;
  const header = (channelObj.header ?? {}) as unknown as Record<string, unknown>;

  let aboutDescription: string | null = typeof meta.description === 'string' ? meta.description : null;
  let country: string | null = null;
  let joinedDate: string | null = null;
  let subscribers: number | null = parseCount(textOf(header.subscribers));
  let totalViews: number | null = null;
  let videoCount: number | null = parseCount(textOf(header.videos_count));
  const links: ExternalLink[] = [];

  // Fallback header metadata rows (newer Innertube PageHeaderView format)
  const contentMeta = (header.content as Record<string, unknown> | undefined)?.metadata as
    | Record<string, unknown>
    | undefined;
  const metaRows = Array.isArray(contentMeta?.metadata_rows) ? contentMeta.metadata_rows : [];
  let handle: string | null = extractHandle(meta, channelId);
  for (const row of metaRows) {
    const parts = Array.isArray((row as Record<string, unknown>).metadata_parts)
      ? ((row as Record<string, unknown>).metadata_parts as Array<Record<string, unknown>>)
      : [];
    for (const part of parts) {
      const txt = textOf(part.text);
      if (!handle && txt.startsWith('@')) handle = txt.split(/\s/)[0];
      if (!subscribers && /subscriber/i.test(txt)) subscribers = parseCount(txt);
      if (!videoCount && /video/i.test(txt)) videoCount = parseCount(txt);
    }
  }

  try {
    const about = await runPaced(() => channelObj.getAbout());
    const aboutMeta = ((about as unknown as Record<string, unknown>)?.metadata ?? {}) as Record<string, unknown>;
    if (typeof aboutMeta.description === 'string' && aboutMeta.description.trim()) {
      aboutDescription = aboutMeta.description.trim();
    }
    if (typeof aboutMeta.country === 'string' && aboutMeta.country.trim()) {
      country = aboutMeta.country.trim();
    }
    const joinedText = textOf(aboutMeta.joined_date);
    if (joinedText) {
      joinedDate = parseRelativeDate(joinedText) ?? joinedText;
    }
    if (!subscribers) {
      subscribers = parseCount(aboutMeta.subscriber_count);
    }
    if (!totalViews) {
      totalViews = parseCount(aboutMeta.view_count);
    }
    if (!videoCount) {
      videoCount = parseCount(aboutMeta.video_count);
    }
    if (Array.isArray(aboutMeta.links)) {
      for (const l of aboutMeta.links) {
        const rec = l as Record<string, unknown>;
        const title = textOf(rec.title);
        const url =
          (typeof rec.url === 'string' ? rec.url : null) ??
          ((rec.navigation_endpoint as Record<string, unknown> | undefined)?.payload as Record<string, unknown> | undefined)?.url;
        if (typeof url === 'string' && url.startsWith('http')) {
          links.push({ title: title || url, url });
        }
      }
    }
  } catch {
    // About tab is optional
  }

  // Fetch videos tab + continuations
  const rawVideos: VideoRecord[] = [];
  const seenIds = new Set<string>();
  try {
    let feed: { videos?: unknown[]; has_continuation?: boolean; getContinuation: () => Promise<unknown> } =
      (await runPaced(() => channelObj.getVideos())) as unknown as {
        videos?: unknown[];
        has_continuation?: boolean;
        getContinuation: () => Promise<unknown>;
      };
    for (let page = 0; page < 4 && rawVideos.length < maxVideos; page++) {
      const items = (feed.videos ?? []) as Array<Record<string, unknown>>;
      for (const item of items) {
        if (rawVideos.length >= maxVideos) break;
        const parsed = parseChannelVideoNode(item, channelId, false, nowIso);
        if (parsed && !seenIds.has(parsed.videoId)) {
          seenIds.add(parsed.videoId);
          rawVideos.push(parsed);
        }
      }
      if (rawVideos.length >= maxVideos || !feed.has_continuation) break;
      try {
        feed = (await runPaced(() => feed.getContinuation())) as unknown as typeof feed;
      } catch {
        break;
      }
    }
  } catch {
    // Some channels have no long-form videos tab
  }

  const outlierStats = computeVideoOutlierStats(rawVideos);
  const viewsToSubsRatio =
    subscribers && subscribers > 0 && outlierStats.averageViews > 0
      ? Number((outlierStats.averageViews / subscribers).toFixed(3))
      : null;

  const title =
    typeof meta.title === 'string' && meta.title.trim()
      ? meta.title.trim()
      : textOf(header.title) || handle || channelId;

  const avatarUrl =
    extractThumbnails(meta) ??
    extractThumbnails(header) ??
    null;

  const tags = extractTopTagsFromTitles(outlierStats.videos.map((v) => v.title), 15);
  const primaryLanguage = detectPrimaryLanguage(
    outlierStats.videos.map((v) => v.title),
    outlierStats.videos.map((v) => v.defaultAudioLanguage),
    country,
  );
  const ownDomains = links.map((l) => l.url);
  const linkText = links.map((l) => `${l.title} ${l.url}`).join('\n');
  const sponsorDetections = extractSponsorsFromText(
    `${aboutDescription ?? ''}\n${linkText}`,
    channelId,
    undefined,
    { ownDomains, channelHandle: handle, channelTitle: title },
  );
  const detections = groupDetections(sponsorDetections);

  const rpmEst = estimateRpmAndRevenue(
    {
      title,
      description: aboutDescription,
      country,
      medianViews: outlierStats.medianViews,
      averageViews: outlierStats.averageViews,
    },
    outlierStats.videos,
  );

  const recentVideoIds = outlierStats.videos.slice(0, 2).map((v) => v.videoId);
  const adsenseDetected = options.skipAdsenseCheck
    ? null
    : await checkAdsenseHint(channelId, recentVideoIds);

  const formatSignals = detectContentFormatSignals(
    { title, description: aboutDescription },
    outlierStats.videos,
  );

  const channelRecord: ChannelRecord = {
    channelId,
    handle,
    title,
    description: aboutDescription,
    avatarUrl,
    subscribers,
    totalViews,
    videoCount: videoCount ?? (rawVideos.length > 0 ? rawVideos.length : null),
    joinedDate,
    country,
    primaryLanguage,
    links,
    averageViews: rawVideos.length > 0 ? outlierStats.averageViews : null,
    medianViews: rawVideos.length > 0 ? outlierStats.medianViews : null,
    recentMedianViews: rawVideos.length > 0 ? outlierStats.recentMedianViews : null,
    viewsToSubsRatio,
    variationCoefficient: outlierStats.variationCoefficient,
    positiveOutliersCount: outlierStats.positiveOutliersCount,
    adsenseDetected,
    monetizationChangedAt: null,
    isTerminated: false,
    isStub: false,
    isFaceless: formatSignals.isFaceless,
    madeWithAi: formatSignals.madeWithAi,
    detections,
    estimatedRpmLow: rpmEst.rpmLow,
    estimatedRpmHigh: rpmEst.rpmHigh,
    estimatedMonthlyRevenueLow: rpmEst.monthlyRevenueLow,
    estimatedMonthlyRevenueHigh: rpmEst.monthlyRevenueHigh,
    tags,
    firstSeenAt: nowIso,
    lastFetchedAt: nowIso,
  };

  if (!shouldPersist) {
    return {
      channel: channelRecord,
      videos: outlierStats.videos,
      source: 'live',
    };
  }

  const savedChannel = repo.upsertChannel(channelRecord);
  repo.upsertVideos(outlierStats.videos);

  const sponsorRecords: SponsorRecord[] = sponsorDetections.map((s) => ({
    channelId,
    videoId: s.videoId ?? null,
    brandName: s.brandName,
    domain: s.domain,
    website: s.website,
    type: s.type,
    evidenceUrl: s.evidenceUrl ?? null,
    timestampSec: s.timestampSec ?? null,
    detectedAt: nowIso,
  }));
  repo.upsertSponsors(sponsorRecords);
  repo.recordSnapshot(savedChannel);

  return {
    channel: savedChannel,
    videos: outlierStats.videos,
    source: 'live',
  };
}

export async function fetchChannelShorts(
  repo: ResearchRepository,
  input: string,
  limit = 40,
): Promise<{ channelId: string; shorts: VideoRecord[]; averageViews: number; medianViews: number }> {
  const yt = await getInnertube();
  const channelId = await resolveChannelId(yt, input);
  const channelObj = await runPaced(() => yt.getChannel(channelId));
  const nowIso = new Date().toISOString();

  // Ensure channel row exists for FK
  if (!repo.getChannelByIdOrHandle(channelId)) {
    await fetchChannelWithVideos(repo, channelId, { maxVideos: 15, skipAdsenseCheck: true });
  }

  const rawShorts: VideoRecord[] = [];
  const seen = new Set<string>();
  try {
    let feed: { videos?: unknown[]; has_continuation?: boolean; getContinuation: () => Promise<unknown> } =
      (await runPaced(() => channelObj.getShorts())) as unknown as {
        videos?: unknown[];
        has_continuation?: boolean;
        getContinuation: () => Promise<unknown>;
      };
    for (let page = 0; page < 2 && rawShorts.length < limit; page++) {
      const items = (feed.videos ?? []) as Array<Record<string, unknown>>;
      for (const item of items) {
        if (rawShorts.length >= limit) break;
        const parsed = parseChannelVideoNode(item, channelId, true, nowIso);
        if (parsed && !seen.has(parsed.videoId)) {
          seen.add(parsed.videoId);
          rawShorts.push(parsed);
        }
      }
      if (rawShorts.length >= limit || !feed.has_continuation) break;
      try {
        feed = (await runPaced(() => feed.getContinuation())) as unknown as typeof feed;
      } catch {
        break;
      }
    }
  } catch {
    // No shorts tab
  }

  const stats = computeVideoOutlierStats(rawShorts);
  repo.upsertVideos(stats.videos);
  return {
    channelId,
    shorts: stats.videos,
    averageViews: stats.averageViews,
    medianViews: stats.medianViews,
  };
}

export async function fetchVideoDetails(
  repo: ResearchRepository,
  input: string,
): Promise<{
  video: VideoRecord;
  sponsorsDetected: SponsorRecord[];
  channelUrl: string;
  videoUrl: string;
}> {
  const videoId = parseVideoId(input);
  const yt = await getInnertube();
  const info = await getBasicInfoCached(yt, videoId);
  const basic = (info.basic_info ?? {}) as Record<string, unknown>;
  const nowIso = new Date().toISOString();

  const channelId = String(basic.channel_id ?? '');
  const title = String(basic.title ?? '');
  const description = typeof basic.short_description === 'string' ? basic.short_description : null;
  let views = typeof basic.view_count === 'number' ? basic.view_count : parseCount(basic.view_count);
  let likes = typeof basic.like_count === 'number' ? basic.like_count : parseCount(basic.like_count);
  const durationSeconds =
    typeof basic.duration === 'number' ? Math.round(basic.duration) : null;
  const isShort = Boolean(basic.is_live === false && durationSeconds !== null && durationSeconds <= 61);
  const tags = Array.isArray(basic.keywords) ? basic.keywords.map(String) : [];
  let defaultAudioLanguage =
    typeof (info as unknown as { captions?: { caption_tracks?: Array<{ language_code?: string }> } }).captions?.caption_tracks?.[0]?.language_code === 'string'
      ? (info as unknown as { captions: { caption_tracks: Array<{ language_code: string }> } }).captions.caption_tracks[0].language_code
      : null;

  // Enrich missing likes / audio language via ANDROID client (reliable without player JS)
  if (likes === null || defaultAudioLanguage === null) {
    try {
      const androidInfo = await getBasicInfoCached(yt, videoId, 'ANDROID');
      const aBasic = (androidInfo.basic_info ?? {}) as Record<string, unknown>;
      if (likes === null) {
        const aLikes = typeof aBasic.like_count === 'number' ? aBasic.like_count : parseCount(aBasic.like_count);
        if (aLikes !== null) likes = aLikes;
      }
      if (views === null) {
        const aViews = typeof aBasic.view_count === 'number' ? aBasic.view_count : parseCount(aBasic.view_count);
        if (aViews !== null) views = aViews;
      }
      if (defaultAudioLanguage === null) {
        const tracks = (androidInfo as unknown as { captions?: { caption_tracks?: Array<{ language_code?: string }> } }).captions?.caption_tracks ?? [];
        if (typeof tracks[0]?.language_code === 'string') {
          defaultAudioLanguage = tracks[0].language_code;
        }
      }
    } catch {
      // Optional enrichment
    }
  }

  // Exact integer like count from web getInfo() primary_info button accessibility text
  if (likes === null) {
    try {
      const fullInfo = await getFullInfoCached(yt, videoId);
      const buttons = (
        fullInfo as unknown as {
          primary_info?: {
            menu?: {
              top_level_buttons?: Array<{
                like_button?: {
                  toggle_button?: {
                    default_button?: {
                      title?: string;
                      accessibility_text?: string;
                    };
                  };
                };
              }>;
            };
          };
        }
      )?.primary_info?.menu?.top_level_buttons;
      const likeBtn = buttons?.[0]?.like_button?.toggle_button?.default_button;
      const a11y = likeBtn?.accessibility_text;
      if (typeof a11y === 'string') {
        const exactMatch = a11y.match(/([\d,]+)\s+other/i) ?? a11y.match(/([\d,]+)/);
        if (exactMatch) {
          const parsed = Number(exactMatch[1].replace(/,/g, ''));
          if (Number.isFinite(parsed) && parsed >= 0) likes = parsed;
        }
      }
      if (likes === null && likeBtn?.title) {
        likes = parseCount(likeBtn.title);
      }
    } catch {
      // Optional exact likes enrichment
    }
  }

  // Try extracting exact publish date from player microformat if present
  const microformat = (info as unknown as { page?: Array<Record<string, unknown>> }).page?.[0]
    ?.microformat as Record<string, unknown> | undefined;
  const rawPubDate =
    (typeof basic.start_timestamp === 'object' && basic.start_timestamp instanceof Date
      ? basic.start_timestamp.toISOString()
      : null) ??
    (typeof microformat?.publish_date === 'string' ? microformat.publish_date : null) ??
    (typeof microformat?.upload_date === 'string' ? microformat.upload_date : null);

  const publishedAt = rawPubDate ? parseRelativeDate(rawPubDate) ?? rawPubDate : null;
  const existingVideo = repo.getVideoById(videoId);

  const video: VideoRecord = {
    videoId,
    channelId: channelId || existingVideo?.channelId || '',
    title: title || existingVideo?.title || videoId,
    description,
    publishedAt: publishedAt ?? existingVideo?.publishedAt ?? null,
    publishedText: existingVideo?.publishedText ?? null,
    durationSeconds: durationSeconds ?? existingVideo?.durationSeconds ?? null,
    isShort: existingVideo?.isShort ?? isShort,
    views: views ?? existingVideo?.views ?? null,
    likes: likes ?? existingVideo?.likes ?? null,
    commentCount: existingVideo?.commentCount ?? null,
    thumbnailUrl: `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`,
    defaultAudioLanguage: defaultAudioLanguage ?? existingVideo?.defaultAudioLanguage ?? null,
    tags,
    averageViewsRatio: existingVideo?.averageViewsRatio ?? null,
    medianViewsRatio: existingVideo?.medianViewsRatio ?? null,
    zScore: existingVideo?.zScore ?? null,
    isOutlier: existingVideo?.isOutlier ?? false,
    titleFormula: extractTitleFormula(title || existingVideo?.title || videoId),
    lastFetchedAt: nowIso,
  };

  if (video.channelId) {
    // Ensure FK channel row exists
    if (!repo.getChannelByIdOrHandle(video.channelId)) {
      repo.upsertChannel({
        channelId: video.channelId,
        handle: null,
        title: String(basic.author ?? video.channelId),
        description: null,
        avatarUrl: null,
        subscribers: null,
        totalViews: null,
        videoCount: null,
        joinedDate: null,
        country: null,
        primaryLanguage: detectPrimaryLanguage([title], [defaultAudioLanguage], null),
        links: [],
        averageViews: null,
        medianViews: null,
        recentMedianViews: null,
        viewsToSubsRatio: null,
        variationCoefficient: null,
        positiveOutliersCount: 0,
        adsenseDetected: null,
        monetizationChangedAt: null,
        isTerminated: false,
        isStub: true,
        detections: groupDetections([]),
        estimatedRpmLow: null,
        estimatedRpmHigh: null,
        estimatedMonthlyRevenueLow: null,
        estimatedMonthlyRevenueHigh: null,
        tags: [],
        firstSeenAt: nowIso,
        lastFetchedAt: nowIso,
      });
    }
    repo.upsertVideos([video]);
  }

  const ownerChannel = video.channelId ? repo.getChannelByIdOrHandle(video.channelId) : null;
  const detected = extractSponsorsFromText(description ?? '', video.channelId, videoId, {
    ownDomains: ownerChannel?.links.map((l) => l.url) ?? [],
    channelHandle: ownerChannel?.handle ?? null,
    channelTitle: ownerChannel?.title ?? String(basic.author ?? ''),
  });
  const sponsorRecords: SponsorRecord[] = detected.map((s) => ({
    channelId: video.channelId,
    videoId,
    brandName: s.brandName,
    domain: s.domain,
    website: s.website,
    type: s.type,
    evidenceUrl: s.evidenceUrl ?? `https://www.youtube.com/watch?v=${videoId}`,
    timestampSec: s.timestampSec ?? null,
    detectedAt: nowIso,
  }));

  if (video.channelId && sponsorRecords.length > 0) {
    repo.upsertSponsors(sponsorRecords);
  }

  return {
    video,
    sponsorsDetected: sponsorRecords,
    channelUrl: video.channelId ? `https://www.youtube.com/channel/${video.channelId}` : '',
    videoUrl: `https://www.youtube.com/watch?v=${videoId}`,
  };
}

export async function fetchVideoTranscript(
  input: string,
  options: { maxSeconds?: number; maxChars?: number } = {},
): Promise<{
  videoId: string;
  language: string | null;
  text: string;
  events: TranscriptEvent[];
  spokenSponsors: Array<{ brandName: string; timestampSec: number; url: string }>;
  truncated: boolean;
}> {
  const videoId = parseVideoId(input);
  const yt = await getInnertube();
  let events: TranscriptEvent[] = [];
  let language: string | null = null;

  // Helper to fetch timed json3 captions from caption_tracks array
  async function loadFromCaptionTracks(infoObj: unknown): Promise<boolean> {
    const tracks = (
      infoObj as {
        captions?: {
          caption_tracks?: Array<{
            base_url?: string;
            language_code?: string;
            kind?: string;
          }>;
        };
      }
    )?.captions?.caption_tracks ?? [];

    const preferred =
      tracks.find((t) => t.language_code?.startsWith('en') && t.kind !== 'asr') ??
      tracks.find((t) => t.language_code?.startsWith('en')) ??
      tracks.find((t) => t.kind !== 'asr') ??
      tracks[0];

    if (!preferred?.base_url) return false;
    language = preferred.language_code ?? null;
    const json3Url = preferred.base_url.includes('fmt=')
      ? preferred.base_url.replace(/fmt=[^&]+/, 'fmt=json3')
      : `${preferred.base_url}&fmt=json3`;

    try {
      const data = await runPaced(async () => {
        const res = await fetch(json3Url, {
          signal: AbortSignal.timeout(10000),
          headers: { 'User-Agent': 'Mozilla/5.0' },
        });
        if (!res.ok) return null;
        return (await res.json()) as {
          events?: Array<{
            tStartMs?: number;
            dDurationMs?: number;
            segs?: Array<{ utf8?: string }>;
          }>;
        };
      }, 1, 12000);
      if (!data) return false;
      for (const ev of data.events ?? []) {
        const text = (ev.segs ?? [])
          .map((s) => s.utf8 ?? '')
          .join('')
          .replace(/\s+/g, ' ')
          .trim();
        if (!text) continue;
        events.push({
          startMs: Number(ev.tStartMs ?? 0),
          durationMs: Number(ev.dDurationMs ?? 0),
          text,
        });
      }
      return events.length > 0;
    } catch {
      return false;
    }
  }

  // Primary: ANDROID client caption tracks (most reliable without player JS)
  try {
    const androidInfo = await getBasicInfoCached(yt, videoId, 'ANDROID');
    await loadFromCaptionTracks(androidInfo);
  } catch {
    // Fall through to web getInfo
  }

  // Fallback: default web getInfo().getTranscript() or web caption_tracks
  if (events.length === 0) {
    try {
      const info = await getFullInfoCached(yt, videoId);
      try {
        const tr = await runPaced(() => info.getTranscript());
        const segments =
          (
            tr as unknown as {
              transcript?: {
                content?: {
                  body?: {
                    initial_segments?: Array<{
                      start_ms?: string | number;
                      end_ms?: string | number;
                      snippet?: unknown;
                    }>;
                  };
                };
              };
            }
          )?.transcript?.content?.body?.initial_segments ?? [];

        for (const seg of segments) {
          const startMs = Number(seg.start_ms ?? 0);
          const endMs = Number(seg.end_ms ?? startMs);
          const text = textOf(seg.snippet).replace(/\s+/g, ' ').trim();
          if (!text) continue;
          events.push({
            startMs: Number.isFinite(startMs) ? startMs : 0,
            durationMs: Number.isFinite(endMs - startMs) ? Math.max(0, endMs - startMs) : 0,
            text,
          });
        }
      } catch {
        // Try web caption tracks
      }
      if (events.length === 0) {
        await loadFromCaptionTracks(info);
      }
    } catch {
      // Return empty transcript gracefully
    }
  }

  const spoken = extractSpokenSponsorsFromTranscript(events, '', videoId).map((s) => ({
    brandName: s.brandName,
    timestampSec: s.timestampSec ?? 0,
    url: s.evidenceUrl ?? `https://www.youtube.com/watch?v=${videoId}&t=${s.timestampSec ?? 0}s`,
  }));

  let truncated = false;
  if (options.maxSeconds !== undefined && options.maxSeconds > 0) {
    const cutoffMs = options.maxSeconds * 1000;
    const before = events.length;
    events = events.filter((e) => e.startMs <= cutoffMs);
    if (events.length < before) truncated = true;
  }

  let text = events.map((e) => e.text).join(' ').replace(/\s+/g, ' ').trim();
  const maxChars = options.maxChars ?? 60_000;
  if (text.length > maxChars) {
    text = `${text.slice(0, maxChars)}... [truncated]`;
    truncated = true;
  }

  return { videoId, language, text, events, spokenSponsors: spoken, truncated };
}

export async function fetchVideoComments(
  input: string,
  limit = 100,
): Promise<CommentsFetchResult> {
  const videoId = parseVideoId(input);
  const yt = await getInnertube();

  const comments: CommentItem[] = [];
  const seen = new Set<string>();

  try {
    let thread = await runPaced(() => yt.getComments(videoId, 'TOP_COMMENTS'));
    for (let page = 0; page < 5 && comments.length < limit; page++) {
      const contents = ((thread.contents ?? []) as unknown) as Array<Record<string, unknown>>;
      for (const item of contents) {
        if (comments.length >= limit) break;
        const c = (item.comment ?? item) as Record<string, unknown>;
        const text = textOf(c.content).trim();
        if (!text) continue;

        const authorObj = (c.author ?? {}) as Record<string, unknown>;
        const author = String(authorObj.name ?? 'Unknown');
        const authorHandle =
          typeof authorObj.url === 'string'
            ? (authorObj.url.match(/\/(@[A-Za-z0-9._-]+)/)?.[1] ?? null)
            : null;
        const isOwner = Boolean(authorObj.is_channel_owner || authorObj.is_creator);

        const dedupeKey = `${author}::${text}`;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);

        const likes = parseCount(c.vote_count ?? textOf(c.like_count)) ?? 0;
        const replyCount = parseCount(c.reply_count) ?? 0;
        const publishedText = textOf(c.published_time) || null;
        const id = String(c.comment_id ?? `${videoId}-${comments.length}`);

        comments.push({
          id,
          author,
          authorHandle,
          authorIsChannelOwner: isOwner,
          text,
          likes,
          publishedText,
          replyCount,
        });
      }

      if (comments.length >= limit || !thread.has_continuation) break;
      try {
        thread = await runPaced(() => thread.getContinuation());
      } catch {
        break;
      }
    }
    return { videoId, comments, disabled: false };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (/disabled|no comments|turned off|not found|unavailable/i.test(msg)) {
      return { videoId, comments: [], disabled: true };
    }
    return { videoId, comments: [], disabled: false, error: msg };
  }
}

export interface SearchVideoHit {
  videoId: string;
  channelId: string;
  channelTitle: string;
  channelHandle: string | null;
  title: string;
  views: number | null;
  publishedText: string | null;
  publishedAt: string | null;
  durationSeconds: number | null;
  thumbnailUrl: string;
}

export async function searchYouTubeVideos(
  query: string,
  options: { uploadDate?: string; pages?: number; sortBy?: 'relevance' | 'view_count' | 'upload_date' } = {},
): Promise<SearchVideoHit[]> {
  const yt = await getInnertube();
  const pages = Math.min(Math.max(options.pages ?? 2, 1), 4);

  let uploadDateFilter: 'hour' | 'today' | 'week' | 'month' | 'year' | undefined;
  if (options.uploadDate) {
    const tok = options.uploadDate.toLowerCase();
    if (tok === 'week') uploadDateFilter = 'week';
    else if (tok === 'month') uploadDateFilter = 'month';
    else if (tok === 'trimester' || tok === 'semester' || tok === 'year') uploadDateFilter = 'year';
  }

  const cutoffIso = resolveRecencyDate(options.uploadDate);
  const searchFilters: Record<string, unknown> = { type: 'video' };
  if (uploadDateFilter) searchFilters.upload_date = uploadDateFilter;
  if (options.sortBy) searchFilters.sort_by = options.sortBy;

  let searchRes = await runPaced(() => yt.search(query, searchFilters as Parameters<typeof yt.search>[1]));
  const hits: SearchVideoHit[] = [];
  const seen = new Set<string>();

  for (let p = 0; p < pages; p++) {
    const videos = ((searchRes as unknown as { videos?: Array<Record<string, unknown>> }).videos ?? []);
    for (const v of videos) {
      const videoId =
        typeof v.id === 'string'
          ? v.id
          : typeof v.video_id === 'string'
            ? v.video_id
            : '';
      if (!videoId || videoId.length !== 11 || seen.has(videoId)) continue;
      seen.add(videoId);

      const authorObj = (v.author ?? {}) as Record<string, unknown>;
      const channelId = typeof authorObj.id === 'string' ? authorObj.id : '';
      if (!channelId) continue;

      const publishedText = textOf(v.published) || null;
      const publishedAt = parseRelativeDate(publishedText);
      if (cutoffIso && publishedAt && publishedAt < cutoffIso) continue;

      const durationObj = v.duration as Record<string, unknown> | undefined;
      const durationSeconds =
        typeof durationObj?.seconds === 'number'
          ? Math.round(durationObj.seconds)
          : parseDuration(textOf(v.length_text) || textOf(durationObj?.text));

      const authorUrl =
        typeof authorObj.url === 'string'
          ? authorObj.url
          : typeof ((authorObj.endpoint as Record<string, unknown> | undefined)?.payload as Record<string, unknown> | undefined)?.canonicalBaseUrl === 'string'
            ? String(((authorObj.endpoint as Record<string, unknown>).payload as Record<string, unknown>).canonicalBaseUrl)
            : '';

      hits.push({
        videoId,
        channelId,
        channelTitle: String(authorObj.name ?? channelId),
        channelHandle: authorUrl.match(/\/(@[A-Za-z0-9._-]+)/)?.[1] ?? null,
        title: textOf(v.title),
        views: parseCount(textOf(v.view_count) || textOf(v.short_view_count)),
        publishedText,
        publishedAt,
        durationSeconds,
        thumbnailUrl: `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`,
      });
    }

    if (p + 1 >= pages || !searchRes.has_continuation) break;
    try {
      searchRes = await runPaced(() => searchRes.getContinuation());
    } catch {
      break;
    }
  }

  return hits;
}

export interface SearchChannelHit {
  channelId: string;
  title: string;
  handle: string | null;
  subscribers: number | null;
}

export async function searchYouTubeChannels(
  query: string,
  limit = 20,
): Promise<SearchChannelHit[]> {
  const yt = await getInnertube();
  const res = await runPaced(() => yt.search(query, { type: 'channel' }));
  const channels = ((res as unknown as { channels?: Array<Record<string, unknown>> }).channels ?? []);
  const hits: SearchChannelHit[] = [];
  const seen = new Set<string>();

  for (const ch of channels) {
    const channelId = typeof ch.id === 'string' ? ch.id : '';
    if (!channelId || !/^UC[\w-]{22}$/.test(channelId) || seen.has(channelId)) continue;
    seen.add(channelId);

    const authorObj = (ch.author ?? {}) as Record<string, unknown>;
    const title = textOf(authorObj.name) || textOf(ch.title) || channelId;
    const url = typeof authorObj.url === 'string' ? authorObj.url : '';
    const handle = url.match(/\/(@[A-Za-z0-9._-]+)/)?.[1] ?? null;
    const subscribers = parseCount(textOf(ch.subscriber_count));

    hits.push({ channelId, title, handle, subscribers });
    if (hits.length >= limit) break;
  }

  return hits;
}

export interface RawHeatMarker {
  startMs: number;
  durationMs: number;
  intensity: number;
}

export interface RawChapter {
  title: string;
  startMs: number;
}

export async function fetchVideoHeatmapAndChapters(input: string): Promise<{
  videoId: string;
  title: string;
  durationSeconds: number | null;
  heatMarkers: RawHeatMarker[];
  chapters: RawChapter[];
}> {
  const videoId = parseVideoId(input);
  const yt = await getInnertube();
  const info = await getFullInfoCached(yt, videoId);

  const basic = (info.basic_info ?? {}) as Record<string, unknown>;
  const title = typeof basic.title === 'string' ? basic.title : videoId;
  const durationSeconds =
    typeof basic.duration === 'number' ? Math.round(basic.duration) : null;

  const heatMarkers: RawHeatMarker[] = [];
  try {
    const rawMarkers = (
      info as unknown as {
        heat_map?: {
          heat_markers?: Array<{
            time_range_start_millis?: number;
            marker_duration_millis?: number;
            heat_marker_intensity_score_normalized?: number;
          }>;
        };
      }
    )?.heat_map?.heat_markers;
    if (Array.isArray(rawMarkers)) {
      for (const m of rawMarkers) {
        const startMs = Number(m.time_range_start_millis ?? 0);
        const durationMs = Number(m.marker_duration_millis ?? 0);
        const intensity = Number(m.heat_marker_intensity_score_normalized ?? 0);
        if (Number.isFinite(startMs) && Number.isFinite(intensity)) {
          heatMarkers.push({
            startMs,
            durationMs: Number.isFinite(durationMs) ? durationMs : 0,
            intensity: Math.max(0, Math.min(1, intensity)),
          });
        }
      }
    }
  } catch {
    // Some videos do not expose heat_map
  }

  const chapters: RawChapter[] = [];
  try {
    const markersMap = (
      info as unknown as {
        player_overlays?: {
          decorated_player_bar?: {
            player_bar?: {
              markers_map?: Array<{
                value?: {
                  chapters?: Array<{
                    title?: unknown;
                    time_range_start_millis?: number;
                  }>;
                };
              }>;
            };
          };
        };
      }
    )?.player_overlays?.decorated_player_bar?.player_bar?.markers_map;

    if (Array.isArray(markersMap)) {
      for (const entry of markersMap) {
        // NOTE: Do NOT call entry.key() — it throws ParsingError on some youtubei.js v18 nodes.
        const rawChapters = entry?.value?.chapters;
        if (!Array.isArray(rawChapters)) continue;
        for (const ch of rawChapters) {
          const chTitle = textOf(ch.title).trim();
          const startMs = Number(ch.time_range_start_millis ?? 0);
          if (chTitle && Number.isFinite(startMs)) {
            chapters.push({ title: chTitle, startMs });
          }
        }
      }
    }
  } catch {
    // Chapters are optional
  }

  chapters.sort((a, b) => a.startMs - b.startMs);

  return { videoId, title, durationSeconds, heatMarkers, chapters };
}

export interface WatchNextNeighbour {
  videoId: string;
  channelId: string;
  title: string;
}

export async function fetchWatchNextChannelIds(input: string): Promise<WatchNextNeighbour[]> {
  const videoId = parseVideoId(input);
  const yt = await getInnertube();
  const info = await getFullInfoCached(yt, videoId);
  const feed = (info as unknown as { watch_next_feed?: Array<Record<string, unknown>> })?.watch_next_feed;
  if (!Array.isArray(feed)) return [];

  const extractChannelIdFromItem = (item: Record<string, unknown>): string => {
    const directAuthor = item.author as Record<string, unknown> | undefined;
    if (typeof directAuthor?.id === 'string' && /^UC[\w-]{22}$/.test(directAuthor.id)) {
      return directAuthor.id;
    }
    const endpoint = directAuthor?.endpoint as Record<string, unknown> | undefined;
    const epPayload = endpoint?.payload as Record<string, unknown> | undefined;
    if (typeof epPayload?.browseId === 'string' && /^UC[\w-]{22}$/.test(epPayload.browseId)) {
      return epPayload.browseId;
    }
    const meta = item.metadata as Record<string, unknown> | undefined;
    const imgEndpoint = (meta?.image as Record<string, unknown> | undefined)?.endpoint as Record<string, unknown> | undefined;
    const imgPayload = imgEndpoint?.payload as Record<string, unknown> | undefined;
    if (typeof imgPayload?.browseId === 'string' && /^UC[\w-]{22}$/.test(imgPayload.browseId)) {
      return imgPayload.browseId;
    }
    const rows = ((meta?.metadata as Record<string, unknown> | undefined)?.metadata_rows as Array<Record<string, unknown>> | undefined) ?? [];
    for (const row of rows) {
      const parts = (row.metadata_parts as Array<Record<string, unknown>> | undefined) ?? [];
      for (const part of parts) {
        const textObj = part.text as Record<string, unknown> | undefined;
        const pEp = (textObj?.endpoint as Record<string, unknown> | undefined)?.payload as Record<string, unknown> | undefined;
        if (typeof pEp?.browseId === 'string' && /^UC[\w-]{22}$/.test(pEp.browseId)) {
          return pEp.browseId;
        }
      }
    }
    // Safe targeted fallback (bounded)
    const serialized = JSON.stringify(item);
    const match = serialized.match(/"browseId":"(UC[\w-]{22})"/);
    return match?.[1] ?? '';
  };

  const results: WatchNextNeighbour[] = [];
  const seenVideos = new Set<string>();
  for (const item of feed.slice(0, 25)) {
    try {
      const vid =
        typeof item.content_id === 'string'
          ? item.content_id
          : typeof item.id === 'string'
            ? item.id
            : '';
      if (!vid || vid.length !== 11 || seenVideos.has(vid)) continue;

      const channelId = extractChannelIdFromItem(item);
      if (!channelId) continue;

      const meta = (item.metadata ?? {}) as Record<string, unknown>;
      const title = textOf(meta.title) || textOf(item.title) || vid;
      seenVideos.add(vid);
      results.push({ videoId: vid, channelId, title });
    } catch {
      // Skip malformed recommendation items
    }
  }

  return results;
}
