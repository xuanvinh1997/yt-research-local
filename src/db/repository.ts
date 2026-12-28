import type {
  AggregatedSponsor,
  ChannelDetections,
  ChannelQueryFilters,
  ChannelRecord,
  ChannelSnapshot,
  IndexStats,
  OutlierHit,
  OutlierQueryFilters,
  SponsorQueryFilters,
  SponsorRecord,
  VideoRecord,
  WatchlistConfig,
} from '../types.js';
import { emptyDetections } from '../types.js';
import type { LocalDatabase } from './database.js';
import { resolveRecencyDate, wildcardToRegExp } from '../analytics/stats.js';

type Row = Record<string, unknown>;

function safeJsonParse<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || !raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function toFtsQuery(input: string, mode: 'AND' | 'OR' = 'AND'): string {
  const tokens = input
    .trim()
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2);
  if (tokens.length === 0) return '';
  return tokens.map((t) => `"${t}"*`).join(` ${mode} `);
}

function boolToInt(val: boolean | null | undefined): number | null {
  if (val === null || val === undefined) return null;
  return val ? 1 : 0;
}

function intToBool(val: unknown): boolean | null {
  if (val === null || val === undefined) return null;
  return Number(val) === 1;
}

function numOrNull(val: unknown): number | null {
  if (val === null || val === undefined) return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

function strOrNull(val: unknown): string | null {
  return typeof val === 'string' && val.length > 0 ? val : null;
}

function mapChannelRow(row: Row): ChannelRecord {
  const detections = safeJsonParse<Partial<ChannelDetections>>(row.detections_json, {});
  return {
    channelId: String(row.channel_id),
    handle: strOrNull(row.handle),
    title: String(row.title),
    description: strOrNull(row.description),
    avatarUrl: strOrNull(row.avatar_url),
    subscribers: numOrNull(row.subscribers),
    totalViews: numOrNull(row.total_views),
    videoCount: numOrNull(row.video_count),
    joinedDate: strOrNull(row.joined_date),
    country: strOrNull(row.country),
    primaryLanguage: strOrNull(row.primary_language),
    links: safeJsonParse(row.links_json, []),
    averageViews: numOrNull(row.average_views),
    medianViews: numOrNull(row.median_views),
    recentMedianViews: numOrNull(row.recent_median_views),
    viewsToSubsRatio: numOrNull(row.views_to_subs_ratio),
    variationCoefficient: numOrNull(row.variation_coefficient),
    positiveOutliersCount: Number(row.positive_outliers_count ?? 0),
    adsenseDetected: intToBool(row.adsense_detected),
    monetizationChangedAt: strOrNull(row.monetization_changed_at),
    isTerminated: Number(row.is_terminated ?? 0) === 1,
    isFaceless: intToBool(row.is_faceless),
    madeWithAi: intToBool(row.made_with_ai),
    detections: {
      ...emptyDetections(),
      ...detections,
    },
    estimatedRpmLow: numOrNull(row.estimated_rpm_low),
    estimatedRpmHigh: numOrNull(row.estimated_rpm_high),
    estimatedMonthlyRevenueLow: numOrNull(row.estimated_monthly_revenue_low),
    estimatedMonthlyRevenueHigh: numOrNull(row.estimated_monthly_revenue_high),
    tags: safeJsonParse<string[]>(row.tags_json, []),
    firstSeenAt: String(row.first_seen_at),
    lastFetchedAt: String(row.last_fetched_at),
  };
}

function mapVideoRow(row: Row): VideoRecord {
  return {
    videoId: String(row.video_id),
    channelId: String(row.channel_id),
    title: String(row.title),
    description: strOrNull(row.description),
    publishedAt: strOrNull(row.published_at),
    publishedText: strOrNull(row.published_text),
    durationSeconds: numOrNull(row.duration_seconds),
    isShort: Number(row.is_short ?? 0) === 1,
    views: numOrNull(row.views),
    likes: numOrNull(row.likes),
    commentCount: numOrNull(row.comment_count),
    thumbnailUrl: String(row.thumbnail_url),
    defaultAudioLanguage: strOrNull(row.default_audio_language),
    tags: safeJsonParse<string[]>(row.tags_json, []),
    averageViewsRatio: numOrNull(row.average_views_ratio),
    medianViewsRatio: numOrNull(row.median_views_ratio),
    zScore: numOrNull(row.z_score),
    isOutlier: Number(row.is_outlier ?? 0) === 1,
    titleFormula: strOrNull(row.title_formula),
    lastFetchedAt: String(row.last_fetched_at),
  };
}

function channelUrlFrom(channelId: string, handle: string | null): string {
  if (handle) {
    const clean = handle.startsWith('@') ? handle : `@${handle}`;
    return `https://www.youtube.com/${clean}`;
  }
  return `https://www.youtube.com/channel/${channelId}`;
}

export class ResearchRepository {
  constructor(private readonly database: LocalDatabase) {}

  private get db() {
    return this.database.db;
  }

  public upsertChannel(ch: ChannelRecord): ChannelRecord {
    const existing = this.db
      .prepare('SELECT first_seen_at, adsense_detected, monetization_changed_at, detections_json FROM channels WHERE channel_id = ?')
      .get(ch.channelId) as Row | undefined;

    const firstSeenAt = existing ? String(existing.first_seen_at) : ch.firstSeenAt;
    let monetizationChangedAt = ch.monetizationChangedAt;
    if (existing) {
      const prevAdsense = intToBool(existing.adsense_detected);
      if (prevAdsense !== null && ch.adsenseDetected !== null && prevAdsense !== ch.adsenseDetected) {
        monetizationChangedAt = new Date().toISOString();
      } else if (!monetizationChangedAt) {
        monetizationChangedAt = strOrNull(existing.monetization_changed_at);
      }
    }

    const stmt = this.db.prepare(`
      INSERT INTO channels (
        channel_id, handle, title, description, avatar_url,
        subscribers, total_views, video_count, joined_date, country, primary_language,
        links_json, average_views, median_views, recent_median_views, views_to_subs_ratio,
        variation_coefficient, positive_outliers_count,
        adsense_detected, monetization_changed_at, is_terminated, is_faceless, made_with_ai,
        detections_json, estimated_rpm_low, estimated_rpm_high,
        estimated_monthly_revenue_low, estimated_monthly_revenue_high,
        tags_json, first_seen_at, last_fetched_at
      ) VALUES (
        ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?,
        ?, ?,
        ?, ?, ?, ?, ?,
        ?, ?, ?,
        ?, ?,
        ?, ?, ?
      )
      ON CONFLICT(channel_id) DO UPDATE SET
        handle = COALESCE(excluded.handle, channels.handle),
        title = excluded.title,
        description = COALESCE(excluded.description, channels.description),
        avatar_url = COALESCE(excluded.avatar_url, channels.avatar_url),
        subscribers = COALESCE(excluded.subscribers, channels.subscribers),
        total_views = COALESCE(excluded.total_views, channels.total_views),
        video_count = COALESCE(excluded.video_count, channels.video_count),
        joined_date = COALESCE(excluded.joined_date, channels.joined_date),
        country = COALESCE(excluded.country, channels.country),
        primary_language = COALESCE(excluded.primary_language, channels.primary_language),
        links_json = excluded.links_json,
        average_views = COALESCE(excluded.average_views, channels.average_views),
        median_views = COALESCE(excluded.median_views, channels.median_views),
        recent_median_views = COALESCE(excluded.recent_median_views, channels.recent_median_views),
        views_to_subs_ratio = COALESCE(excluded.views_to_subs_ratio, channels.views_to_subs_ratio),
        variation_coefficient = COALESCE(excluded.variation_coefficient, channels.variation_coefficient),
        positive_outliers_count = excluded.positive_outliers_count,
        adsense_detected = COALESCE(excluded.adsense_detected, channels.adsense_detected),
        monetization_changed_at = COALESCE(excluded.monetization_changed_at, channels.monetization_changed_at),
        is_terminated = excluded.is_terminated,
        is_faceless = COALESCE(excluded.is_faceless, channels.is_faceless),
        made_with_ai = COALESCE(excluded.made_with_ai, channels.made_with_ai),
        detections_json = excluded.detections_json,
        estimated_rpm_low = COALESCE(excluded.estimated_rpm_low, channels.estimated_rpm_low),
        estimated_rpm_high = COALESCE(excluded.estimated_rpm_high, channels.estimated_rpm_high),
        estimated_monthly_revenue_low = COALESCE(excluded.estimated_monthly_revenue_low, channels.estimated_monthly_revenue_low),
        estimated_monthly_revenue_high = COALESCE(excluded.estimated_monthly_revenue_high, channels.estimated_monthly_revenue_high),
        tags_json = excluded.tags_json,
        last_fetched_at = excluded.last_fetched_at
    `);

    stmt.run(
      ch.channelId,
      ch.handle,
      ch.title,
      ch.description,
      ch.avatarUrl,
      ch.subscribers,
      ch.totalViews,
      ch.videoCount,
      ch.joinedDate,
      ch.country,
      ch.primaryLanguage,
      JSON.stringify(ch.links),
      ch.averageViews,
      ch.medianViews,
      ch.recentMedianViews,
      ch.viewsToSubsRatio,
      ch.variationCoefficient,
      ch.positiveOutliersCount,
      boolToInt(ch.adsenseDetected),
      monetizationChangedAt,
      ch.isTerminated ? 1 : 0,
      boolToInt(ch.isFaceless),
      boolToInt(ch.madeWithAi),
      JSON.stringify(ch.detections),
      ch.estimatedRpmLow,
      ch.estimatedRpmHigh,
      ch.estimatedMonthlyRevenueLow,
      ch.estimatedMonthlyRevenueHigh,
      JSON.stringify(ch.tags),
      firstSeenAt,
      ch.lastFetchedAt,
    );

    // Sync channels_fts (including top video titles if already indexed)
    const topTitles = this.db
      .prepare('SELECT title FROM videos WHERE channel_id = ? AND is_short = 0 ORDER BY COALESCE(views, 0) DESC LIMIT 15')
      .all(ch.channelId) as Array<{ title?: string }>;
    const ftsTags = [ch.tags.join(' '), ...topTitles.map((t) => t.title ?? '')].filter(Boolean).join(' ');
    this.db.prepare('DELETE FROM channels_fts WHERE channel_id = ?').run(ch.channelId);
    this.db
      .prepare('INSERT INTO channels_fts (channel_id, handle, title, description, tags) VALUES (?, ?, ?, ?, ?)')
      .run(ch.channelId, ch.handle ?? '', ch.title, ch.description ?? '', ftsTags);

    return { ...ch, firstSeenAt, monetizationChangedAt };
  }

  public markChannelTerminated(channelId: string): void {
    const now = new Date().toISOString();
    this.db
      .prepare('UPDATE channels SET is_terminated = 1, last_fetched_at = ? WHERE channel_id = ?')
      .run(now, channelId);
    const ch = this.getChannelByIdOrHandle(channelId);
    if (ch) {
      this.recordSnapshot(ch);
    }
  }

  public upsertVideos(videos: VideoRecord[]): void {
    if (videos.length === 0) return;

    const upsertStmt = this.db.prepare(`
      INSERT INTO videos (
        video_id, channel_id, title, description, published_at, published_text,
        duration_seconds, is_short, views, likes, comment_count, thumbnail_url,
        default_audio_language, tags_json, average_views_ratio, median_views_ratio, z_score,
        is_outlier, title_formula, last_fetched_at
      ) VALUES (
        ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?,
        ?, ?, ?
      )
      ON CONFLICT(video_id) DO UPDATE SET
        title = excluded.title,
        description = COALESCE(excluded.description, videos.description),
        published_at = COALESCE(excluded.published_at, videos.published_at),
        published_text = COALESCE(excluded.published_text, videos.published_text),
        duration_seconds = COALESCE(excluded.duration_seconds, videos.duration_seconds),
        is_short = excluded.is_short,
        views = COALESCE(excluded.views, videos.views),
        likes = COALESCE(excluded.likes, videos.likes),
        comment_count = COALESCE(excluded.comment_count, videos.comment_count),
        thumbnail_url = excluded.thumbnail_url,
        default_audio_language = COALESCE(excluded.default_audio_language, videos.default_audio_language),
        tags_json = CASE WHEN excluded.tags_json != '[]' THEN excluded.tags_json ELSE videos.tags_json END,
        average_views_ratio = COALESCE(excluded.average_views_ratio, videos.average_views_ratio),
        median_views_ratio = COALESCE(excluded.median_views_ratio, videos.median_views_ratio),
        z_score = COALESCE(excluded.z_score, videos.z_score),
        is_outlier = excluded.is_outlier,
        title_formula = COALESCE(excluded.title_formula, videos.title_formula),
        last_fetched_at = excluded.last_fetched_at
    `);

    const delFts = this.db.prepare('DELETE FROM videos_fts WHERE video_id = ?');
    const insFts = this.db.prepare(
      'INSERT INTO videos_fts (video_id, title, description, tags) VALUES (?, ?, ?, ?)',
    );
    const affectedChannels = new Set<string>();

    this.database.transaction(() => {
      for (const v of videos) {
        affectedChannels.add(v.channelId);
        upsertStmt.run(
          v.videoId,
          v.channelId,
          v.title,
          v.description,
          v.publishedAt,
          v.publishedText,
          v.durationSeconds,
          v.isShort ? 1 : 0,
          v.views,
          v.likes,
          v.commentCount,
          v.thumbnailUrl,
          v.defaultAudioLanguage,
          JSON.stringify(v.tags),
          v.averageViewsRatio,
          v.medianViewsRatio,
          v.zScore,
          v.isOutlier ? 1 : 0,
          v.titleFormula,
          v.lastFetchedAt,
        );
        delFts.run(v.videoId);
        insFts.run(v.videoId, v.title, v.description ?? '', v.tags.join(' '));
      }

      // Refresh channels_fts so channel search also matches its top video titles
      const delChFts = this.db.prepare('DELETE FROM channels_fts WHERE channel_id = ?');
      const insChFts = this.db.prepare(
        'INSERT INTO channels_fts (channel_id, handle, title, description, tags) VALUES (?, ?, ?, ?, ?)',
      );
      const getCh = this.db.prepare(
        'SELECT handle, title, description, tags_json FROM channels WHERE channel_id = ?',
      );
      const getTopTitles = this.db.prepare(
        'SELECT title FROM videos WHERE channel_id = ? AND is_short = 0 ORDER BY COALESCE(views, 0) DESC LIMIT 15',
      );
      for (const cid of affectedChannels) {
        const row = getCh.get(cid) as Row | undefined;
        if (!row) continue;
        const baseTags = safeJsonParse<string[]>(row.tags_json, []).join(' ');
        const titles = (getTopTitles.all(cid) as Array<{ title?: string }>)
          .map((r) => r.title ?? '')
          .join(' ');
        delChFts.run(cid);
        insChFts.run(cid, String(row.handle ?? ''), String(row.title ?? ''), String(row.description ?? ''), `${baseTags} ${titles}`.trim());
      }
    });
  }

  public upsertSponsors(sponsors: SponsorRecord[]): void {
    if (sponsors.length === 0) return;

    const stmt = this.db.prepare(`
      INSERT INTO sponsors (
        channel_id, video_id, brand_name, domain, website, type,
        evidence_url, timestamp_sec, detected_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(channel_id, domain, type) DO UPDATE SET
        brand_name = excluded.brand_name,
        website = excluded.website,
        evidence_url = COALESCE(excluded.evidence_url, sponsors.evidence_url),
        timestamp_sec = COALESCE(excluded.timestamp_sec, sponsors.timestamp_sec),
        detected_at = excluded.detected_at
    `);

    this.database.transaction(() => {
      for (const s of sponsors) {
        stmt.run(
          s.channelId,
          s.videoId,
          s.brandName,
          s.domain,
          s.website,
          s.type,
          s.evidenceUrl,
          s.timestampSec,
          s.detectedAt,
        );
      }
    });
  }

  public recordSnapshot(ch: ChannelRecord, dateStr?: string): void {
    const snapshotDate = dateStr ?? new Date().toISOString().slice(0, 10);
    this.db
      .prepare(`
        INSERT INTO channel_snapshots (
          channel_id, snapshot_date, subscribers, median_views,
          average_views, adsense_detected, is_terminated
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(channel_id, snapshot_date) DO UPDATE SET
          subscribers = excluded.subscribers,
          median_views = excluded.median_views,
          average_views = excluded.average_views,
          adsense_detected = excluded.adsense_detected,
          is_terminated = excluded.is_terminated
      `)
      .run(
        ch.channelId,
        snapshotDate,
        ch.subscribers,
        ch.medianViews,
        ch.averageViews,
        boolToInt(ch.adsenseDetected),
        ch.isTerminated ? 1 : 0,
      );
  }

  public getSnapshotsForChannel(channelId: string): ChannelSnapshot[] {
    const rows = this.db
      .prepare('SELECT * FROM channel_snapshots WHERE channel_id = ? ORDER BY snapshot_date ASC')
      .all(channelId) as Row[];

    return rows.map((row) => ({
      id: Number(row.id),
      channelId: String(row.channel_id),
      snapshotDate: String(row.snapshot_date),
      subscribers: numOrNull(row.subscribers),
      medianViews: numOrNull(row.median_views),
      averageViews: numOrNull(row.average_views),
      adsenseDetected: intToBool(row.adsense_detected),
      isTerminated: Number(row.is_terminated ?? 0) === 1,
    }));
  }

  public getChannelByIdOrHandle(input: string): ChannelRecord | null {
    const trimmed = input.trim();
    if (!trimmed) return null;

    let row = this.db
      .prepare('SELECT * FROM channels WHERE channel_id = ?')
      .get(trimmed) as Row | undefined;

    if (!row) {
      const normalized = trimmed.replace(/^@/, '').toLowerCase();
      row = this.db
        .prepare("SELECT * FROM channels WHERE LOWER(REPLACE(COALESCE(handle, ''), '@', '')) = ?")
        .get(normalized) as Row | undefined;
    }

    return row ? mapChannelRow(row) : null;
  }

  public getChannelVideos(channelId: string, isShort = false, limit = 120): VideoRecord[] {
    const rows = this.db
      .prepare(`
        SELECT * FROM videos
        WHERE channel_id = ? AND is_short = ?
        ORDER BY COALESCE(published_at, '0000-00-00') DESC, last_fetched_at DESC
        LIMIT ?
      `)
      .all(channelId, isShort ? 1 : 0, limit) as Row[];

    return rows.map(mapVideoRow);
  }

  public getVideoById(videoId: string): VideoRecord | null {
    const row = this.db
      .prepare('SELECT * FROM videos WHERE video_id = ?')
      .get(videoId) as Row | undefined;
    return row ? mapVideoRow(row) : null;
  }

  public queryChannels(filters: ChannelQueryFilters = {}): ChannelRecord[] {
    const size = Math.min(Math.max(filters.size ?? 20, 1), 100);
    const offset = Math.max(filters.from ?? 0, 0);

    const runQuery = (ftsMode: 'AND' | 'OR'): ChannelRecord[] => {
      const conditions: string[] = [];
      const params: Array<string | number | null> = [];

      if (filters.query && filters.query.trim()) {
        const rawQuery = filters.query.trim();
        if (rawQuery.startsWith('@')) {
          const handleNorm = rawQuery.replace(/^@/, '').toLowerCase();
          conditions.push("(LOWER(REPLACE(COALESCE(c.handle, ''), '@', '')) = ? OR LOWER(c.title) LIKE ?)");
          params.push(handleNorm, `%${handleNorm}%`);
        } else {
          const fts = toFtsQuery(rawQuery, ftsMode);
          if (fts) {
            conditions.push(
              "(c.channel_id IN (SELECT channel_id FROM channels_fts WHERE channels_fts MATCH ?) OR c.channel_id IN (SELECT v.channel_id FROM videos v WHERE v.video_id IN (SELECT video_id FROM videos_fts WHERE videos_fts MATCH ?)) OR LOWER(c.title) LIKE ? OR LOWER(COALESCE(c.description, '')) LIKE ? OR LOWER(c.tags_json) LIKE ?)",
            );
            const like = `%${rawQuery.toLowerCase()}%`;
            params.push(fts, fts, like, like, like);
          } else {
            const like = `%${rawQuery.toLowerCase()}%`;
            conditions.push("(LOWER(c.title) LIKE ? OR LOWER(COALESCE(c.description, '')) LIKE ?)");
            params.push(like, like);
          }
        }
      }

      if (filters.language && filters.language.trim()) {
        const langPrefix = filters.language.trim().toLowerCase().split(/[-_]/)[0];
        conditions.push("LOWER(COALESCE(c.primary_language, '')) LIKE ?");
        params.push(`${langPrefix}%`);
      }

      const joinedFrom = resolveRecencyDate(filters.joinedDateFrom || filters.publishedAtFrom);
      if (joinedFrom && filters.joinedDateFrom) {
        conditions.push('(c.joined_date IS NOT NULL AND c.joined_date >= ?)');
        params.push(joinedFrom);
      }

      if (filters.subscribersFrom !== undefined) {
        conditions.push('c.subscribers >= ?');
        params.push(filters.subscribersFrom);
      }
      if (filters.subscribersTo !== undefined) {
        conditions.push('c.subscribers <= ?');
        params.push(filters.subscribersTo);
      }
      if (filters.averageViewsFrom !== undefined) {
        conditions.push('c.average_views >= ?');
        params.push(filters.averageViewsFrom);
      }
      if (filters.averageViewsTo !== undefined) {
        conditions.push('c.average_views <= ?');
        params.push(filters.averageViewsTo);
      }
      if (filters.medianViewsFrom !== undefined) {
        conditions.push('c.median_views >= ?');
        params.push(filters.medianViewsFrom);
      }
      if (filters.medianViewsTo !== undefined) {
        conditions.push('c.median_views <= ?');
        params.push(filters.medianViewsTo);
      }
      if (filters.avgViewsToSubscribersRatioFrom !== undefined) {
        conditions.push('c.views_to_subs_ratio >= ?');
        params.push(filters.avgViewsToSubscribersRatioFrom);
      }
      if (filters.avgViewsToSubscribersRatioTo !== undefined) {
        conditions.push('c.views_to_subs_ratio <= ?');
        params.push(filters.avgViewsToSubscribersRatioTo);
      }
      if (filters.revenueMonthlyEstimationFrom !== undefined) {
        conditions.push('c.estimated_monthly_revenue_low >= ?');
        params.push(filters.revenueMonthlyEstimationFrom);
      }
      if (filters.monetizationAdsense !== undefined) {
        conditions.push('c.adsense_detected = ?');
        params.push(filters.monetizationAdsense ? 1 : 0);
      }
      if (filters.monetizationChanged) {
        conditions.push('c.monetization_changed_at IS NOT NULL');
      }
      if (filters.terminated !== undefined) {
        conditions.push('c.is_terminated = ?');
        params.push(filters.terminated ? 1 : 0);
      }
      if (filters.faceless !== undefined) {
        conditions.push('c.is_faceless = ?');
        params.push(filters.faceless ? 1 : 0);
      }
      if (filters.madeWithAi !== undefined) {
        conditions.push('c.made_with_ai = ?');
        params.push(filters.madeWithAi ? 1 : 0);
      }

      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
      const orderMap: Record<string, string> = {
        foundAt: 'c.first_seen_at',
        subscribers: 'COALESCE(c.subscribers, 0)',
        medianViews: 'COALESCE(c.median_views, 0)',
        averageViews: 'COALESCE(c.average_views, 0)',
        viewsToSubs: 'COALESCE(c.views_to_subs_ratio, 0)',
      };
      const orderCol = orderMap[filters.sortBy ?? 'medianViews'] ?? 'COALESCE(c.median_views, 0)';
      const orderDir = filters.sortOrder === 'asc' ? 'ASC' : 'DESC';

      const rows = this.db
        .prepare(`SELECT c.* FROM channels c ${whereClause} ORDER BY ${orderCol} ${orderDir} LIMIT ? OFFSET ?`)
        .all(...params, size * 2, offset) as Row[];

      let results = rows.map(mapChannelRow);

      if (filters.excludeNiche && filters.excludeNiche.length > 0) {
        const excluded = filters.excludeNiche.map((k) => k.toLowerCase().trim()).filter(Boolean);
        results = results.filter((c) => {
          const hay = `${c.title} ${c.description ?? ''} ${c.tags.join(' ')}`.toLowerCase();
          return !excluded.some((kw) => hay.includes(kw));
        });
      }

      return results;
    };

    const strict = runQuery('AND');
    const isMultiWord = Boolean(
      filters.query && !filters.query.trim().startsWith('@') && filters.query.trim().split(/\s+/).length >= 2,
    );
    if (isMultiWord && strict.length < Math.min(5, size)) {
      const seen = new Set(strict.map((c) => c.channelId));
      const relaxed = runQuery('OR');
      for (const ch of relaxed) {
        if (seen.has(ch.channelId)) continue;
        seen.add(ch.channelId);
        strict.push(ch);
        if (strict.length >= size) break;
      }
    }

    return strict.slice(0, size);
  }

  public queryOutliers(filters: OutlierQueryFilters = {}): OutlierHit[] {
    const size = Math.min(Math.max(filters.size ?? 20, 1), 100);
    const offset = Math.max(filters.from ?? 0, 0);

    const runQuery = (ftsMode: 'AND' | 'OR'): OutlierHit[] => {
      const conditions: string[] = [];
      const params: Array<string | number | null> = [];

      if (filters.isShort !== undefined) {
        conditions.push('v.is_short = ?');
        params.push(filters.isShort ? 1 : 0);
      }

      if (filters.channelIds && filters.channelIds.length > 0) {
        const placeholders = filters.channelIds.map(() => '?').join(', ');
        conditions.push(`v.channel_id IN (${placeholders})`);
        params.push(...filters.channelIds);
      }

      if (filters.query && filters.query.trim()) {
        const rawQuery = filters.query.trim();
        const fts = toFtsQuery(rawQuery, ftsMode);
        const like = `%${rawQuery.toLowerCase()}%`;
        if (fts) {
          conditions.push(
            '(v.video_id IN (SELECT video_id FROM videos_fts WHERE videos_fts MATCH ?) OR LOWER(v.title) LIKE ? OR LOWER(c.title) LIKE ?)',
          );
          params.push(fts, like, like);
        } else {
          conditions.push('(LOWER(v.title) LIKE ? OR LOWER(c.title) LIKE ?)');
          params.push(like, like);
        }
      }

      if (filters.language && filters.language.trim()) {
        const langPrefix = filters.language.trim().toLowerCase().split(/[-_]/)[0];
        conditions.push(
          "(LOWER(COALESCE(v.default_audio_language, c.primary_language, '')) LIKE ?)",
        );
        params.push(`${langPrefix}%`);
      }

      const publishedFrom = resolveRecencyDate(filters.publishedAtFrom);
      if (publishedFrom) {
        conditions.push('(v.published_at IS NOT NULL AND v.published_at >= ?)');
        params.push(publishedFrom);
      }

      if (filters.averageViewsRatioFrom !== undefined) {
        conditions.push('v.average_views_ratio >= ?');
        params.push(filters.averageViewsRatioFrom);
      }
      if (filters.averageViewsRatioTo !== undefined) {
        conditions.push('v.average_views_ratio <= ?');
        params.push(filters.averageViewsRatioTo);
      }
      if (filters.viewCountFrom !== undefined) {
        conditions.push('v.views >= ?');
        params.push(filters.viewCountFrom);
      }
      if (filters.viewCountTo !== undefined) {
        conditions.push('v.views <= ?');
        params.push(filters.viewCountTo);
      }
      if (filters.subscribersFrom !== undefined) {
        conditions.push('c.subscribers >= ?');
        params.push(filters.subscribersFrom);
      }
      if (filters.subscribersTo !== undefined) {
        conditions.push('c.subscribers <= ?');
        params.push(filters.subscribersTo);
      }
      if (filters.durationFrom !== undefined) {
        conditions.push('v.duration_seconds >= ?');
        params.push(filters.durationFrom);
      }
      if (filters.durationTo !== undefined) {
        conditions.push('v.duration_seconds <= ?');
        params.push(filters.durationTo);
      }

      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
      const orderMap: Record<string, string> = {
        averageViewsRatio: 'COALESCE(v.average_views_ratio, 0)',
        views: 'COALESCE(v.views, 0)',
        publishedAt: "COALESCE(v.published_at, '0000-00-00')",
        zScore: 'COALESCE(v.z_score, 0)',
      };
      const orderCol = orderMap[filters.sortBy ?? 'averageViewsRatio'] ?? 'COALESCE(v.average_views_ratio, 0)';
      const orderDir = filters.sortOrder === 'asc' ? 'ASC' : 'DESC';

      const rows = this.db
        .prepare(`
          SELECT v.*,
                 c.handle AS c_handle,
                 c.title AS c_title,
                 c.subscribers AS c_subscribers,
                 c.average_views AS c_average_views,
                 c.median_views AS c_median_views,
                 c.adsense_detected AS c_adsense_detected
          FROM videos v
          JOIN channels c ON c.channel_id = v.channel_id
          ${whereClause}
          ORDER BY ${orderCol} ${orderDir}
          LIMIT ? OFFSET ?
        `)
        .all(...params, size * 3, offset) as Row[];

      let hits: OutlierHit[] = rows.map((row) => {
        const video = mapVideoRow(row);
        const handle = strOrNull(row.c_handle);
        return {
          ...video,
          channelHandle: handle,
          channelTitle: String(row.c_title),
          channelSubscribers: numOrNull(row.c_subscribers),
          channelAverageViews: numOrNull(row.c_average_views),
          channelMedianViews: numOrNull(row.c_median_views),
          channelAdsenseDetected: intToBool(row.c_adsense_detected),
          channelUrl: channelUrlFrom(video.channelId, handle),
          videoUrl: `https://www.youtube.com/watch?v=${video.videoId}`,
        };
      });

      if (filters.titlePattern && filters.titlePattern.trim()) {
        const regex = wildcardToRegExp(filters.titlePattern.trim());
        hits = hits.filter((h) => regex.test(h.title));
      }

      if (filters.excludeKeyword && filters.excludeKeyword.length > 0) {
        const excluded = filters.excludeKeyword.map((k) => k.toLowerCase().trim()).filter(Boolean);
        hits = hits.filter((h) => {
          const hay = `${h.title} ${h.channelTitle}`.toLowerCase();
          return !excluded.some((kw) => hay.includes(kw));
        });
      }

      return hits;
    };

    const strict = runQuery('AND');
    const isMultiWord = Boolean(filters.query && filters.query.trim().split(/\s+/).length >= 2);
    if (isMultiWord && strict.length < Math.min(5, size)) {
      const seen = new Set(strict.map((h) => h.videoId));
      const relaxed = runQuery('OR');
      for (const hit of relaxed) {
        if (seen.has(hit.videoId)) continue;
        seen.add(hit.videoId);
        strict.push(hit);
        if (strict.length >= size) break;
      }
    }

    return strict.slice(0, size);
  }

  public querySponsors(filters: SponsorQueryFilters = {}): AggregatedSponsor[] {
    const conditions: string[] = [];
    const params: Array<string | number | null> = [];

    if (filters.type) {
      conditions.push('s.type = ?');
      params.push(filters.type);
    }
    if (filters.subscribersFrom !== undefined) {
      conditions.push('c.subscribers >= ?');
      params.push(filters.subscribersFrom);
    }
    if (filters.subscribersTo !== undefined) {
      conditions.push('c.subscribers <= ?');
      params.push(filters.subscribersTo);
    }
    if (filters.query && filters.query.trim()) {
      const rawQuery = filters.query.trim();
      const fts = toFtsQuery(rawQuery);
      const like = `%${rawQuery.toLowerCase()}%`;
      if (fts) {
        conditions.push(
          '(c.channel_id IN (SELECT channel_id FROM channels_fts WHERE channels_fts MATCH ?) OR LOWER(c.title) LIKE ? OR LOWER(c.tags_json) LIKE ?)',
        );
        params.push(fts, like, like);
      } else {
        conditions.push('(LOWER(c.title) LIKE ? OR LOWER(c.tags_json) LIKE ?)');
        params.push(like, like);
      }
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = this.db
      .prepare(`
        SELECT s.*,
               c.handle AS c_handle,
               c.title AS c_title,
               c.subscribers AS c_subscribers
        FROM sponsors s
        JOIN channels c ON c.channel_id = s.channel_id
        ${whereClause}
        ORDER BY c.subscribers DESC
      `)
      .all(...params) as Row[];

    const grouped = new Map<string, AggregatedSponsor>();
    for (const row of rows) {
      const domain = String(row.domain);
      const type = String(row.type) as SponsorRecord['type'];
      const key = `${domain}::${type}`;
      let agg = grouped.get(key);
      if (!agg) {
        agg = {
          brandName: String(row.brand_name),
          domain,
          website: String(row.website),
          type,
          channelsCount: 0,
          examples: [],
        };
        grouped.set(key, agg);
      }
      agg.channelsCount++;
      if (agg.examples.length < 6) {
        agg.examples.push({
          channelId: String(row.channel_id),
          handle: strOrNull(row.c_handle),
          title: String(row.c_title),
          subscribers: numOrNull(row.c_subscribers),
          evidenceUrl: strOrNull(row.evidence_url),
          timestampSec: numOrNull(row.timestamp_sec),
        });
      }
    }

    const size = Math.min(Math.max(filters.size ?? 25, 1), 100);
    return [...grouped.values()]
      .sort((a, b) => b.channelsCount - a.channelsCount)
      .slice(0, size);
  }

  public getWatchlistConfig(name: string): WatchlistConfig | null {
    const row = this.db
      .prepare('SELECT * FROM watchlist_configs WHERE niche_name = ?')
      .get(name) as Row | undefined;
    if (!row) return null;
    const config = safeJsonParse<WatchlistConfig['search']>(row.config_json, { query: name });
    return {
      name: String(row.niche_name),
      search: config,
      lastRunAt: strOrNull(row.last_run_at),
    };
  }

  public listWatchlistConfigs(): WatchlistConfig[] {
    const rows = this.db
      .prepare('SELECT * FROM watchlist_configs ORDER BY niche_name ASC')
      .all() as Row[];
    return rows.map((row) => ({
      name: String(row.niche_name),
      search: safeJsonParse<WatchlistConfig['search']>(row.config_json, { query: String(row.niche_name) }),
      lastRunAt: strOrNull(row.last_run_at),
    }));
  }

  public saveWatchlistConfig(config: WatchlistConfig): void {
    this.db
      .prepare(`
        INSERT INTO watchlist_configs (niche_name, config_json, last_run_at)
        VALUES (?, ?, ?)
        ON CONFLICT(niche_name) DO UPDATE SET
          config_json = excluded.config_json,
          last_run_at = COALESCE(excluded.last_run_at, watchlist_configs.last_run_at)
      `)
      .run(config.name, JSON.stringify(config.search), config.lastRunAt ?? null);
  }

  public getIndexStats(): IndexStats {
    const count = (sql: string): number => {
      const row = this.db.prepare(sql).get() as Row | undefined;
      return Number(row?.cnt ?? 0);
    };
    const minSnap = this.db.prepare('SELECT MIN(snapshot_date) AS val FROM channel_snapshots').get() as Row | undefined;
    const maxFetch = this.db.prepare('SELECT MAX(last_fetched_at) AS val FROM channels').get() as Row | undefined;

    return {
      dbPath: this.database.path,
      channelsCount: count('SELECT COUNT(*) AS cnt FROM channels'),
      videosCount: count('SELECT COUNT(*) AS cnt FROM videos WHERE is_short = 0'),
      shortsCount: count('SELECT COUNT(*) AS cnt FROM videos WHERE is_short = 1'),
      outliersCount: count('SELECT COUNT(*) AS cnt FROM videos WHERE is_outlier = 1'),
      sponsorsCount: count('SELECT COUNT(*) AS cnt FROM sponsors'),
      snapshotsCount: count('SELECT COUNT(*) AS cnt FROM channel_snapshots'),
      watchlistCount: count('SELECT COUNT(*) AS cnt FROM watchlist_configs'),
      oldestSnapshot: strOrNull(minSnap?.val),
      newestFetch: strOrNull(maxFetch?.val),
    };
  }
}
