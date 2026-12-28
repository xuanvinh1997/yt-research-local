import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function getDefaultDbPath(): string {
  return process.env.YT_RESEARCH_DB || join(homedir(), '.yt-research-local', 'cache.db');
}

export class LocalDatabase {
  public readonly db: DatabaseSync;
  public readonly path: string;

  constructor(dbPath: string = getDefaultDbPath()) {
    this.path = dbPath;
    if (dbPath !== ':memory:') {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.configure();
    this.migrate();
  }

  private configure(): void {
    if (this.path !== ':memory:') {
      this.db.exec('PRAGMA journal_mode = WAL;');
    }
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS channels (
        channel_id TEXT PRIMARY KEY,
        handle TEXT,
        title TEXT NOT NULL,
        description TEXT,
        avatar_url TEXT,
        subscribers INTEGER,
        total_views INTEGER,
        video_count INTEGER,
        joined_date TEXT,
        country TEXT,
        primary_language TEXT,
        links_json TEXT NOT NULL DEFAULT '[]',
        average_views REAL,
        median_views REAL,
        recent_median_views REAL,
        views_to_subs_ratio REAL,
        variation_coefficient REAL,
        positive_outliers_count INTEGER NOT NULL DEFAULT 0,
        adsense_detected INTEGER,
        monetization_changed_at TEXT,
        is_terminated INTEGER NOT NULL DEFAULT 0,
        is_faceless INTEGER,
        made_with_ai INTEGER,
        detections_json TEXT NOT NULL DEFAULT '{}',
        estimated_rpm_low REAL,
        estimated_rpm_high REAL,
        estimated_monthly_revenue_low REAL,
        estimated_monthly_revenue_high REAL,
        tags_json TEXT NOT NULL DEFAULT '[]',
        first_seen_at TEXT NOT NULL,
        last_fetched_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_channels_handle ON channels(handle);
      CREATE INDEX IF NOT EXISTS idx_channels_subs ON channels(subscribers);
      CREATE INDEX IF NOT EXISTS idx_channels_median ON channels(median_views);
      CREATE INDEX IF NOT EXISTS idx_channels_first_seen ON channels(first_seen_at);

      CREATE TABLE IF NOT EXISTS videos (
        video_id TEXT PRIMARY KEY,
        channel_id TEXT NOT NULL,
        title TEXT NOT NULL,
        description TEXT,
        published_at TEXT,
        published_text TEXT,
        duration_seconds INTEGER,
        is_short INTEGER NOT NULL DEFAULT 0,
        views INTEGER,
        likes INTEGER,
        comment_count INTEGER,
        thumbnail_url TEXT NOT NULL,
        default_audio_language TEXT,
        tags_json TEXT NOT NULL DEFAULT '[]',
        average_views_ratio REAL,
        median_views_ratio REAL,
        z_score REAL,
        is_outlier INTEGER NOT NULL DEFAULT 0,
        title_formula TEXT,
        last_fetched_at TEXT NOT NULL,
        FOREIGN KEY (channel_id) REFERENCES channels(channel_id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_videos_channel ON videos(channel_id);
      CREATE INDEX IF NOT EXISTS idx_videos_ratio ON videos(average_views_ratio);
      CREATE INDEX IF NOT EXISTS idx_videos_published ON videos(published_at);
      CREATE INDEX IF NOT EXISTS idx_videos_short ON videos(is_short);
      CREATE INDEX IF NOT EXISTS idx_videos_outlier ON videos(is_outlier);

      CREATE TABLE IF NOT EXISTS sponsors (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        channel_id TEXT NOT NULL,
        video_id TEXT,
        brand_name TEXT NOT NULL,
        domain TEXT NOT NULL,
        website TEXT NOT NULL,
        type TEXT NOT NULL,
        evidence_url TEXT,
        timestamp_sec INTEGER,
        detected_at TEXT NOT NULL,
        UNIQUE(channel_id, domain, type),
        FOREIGN KEY (channel_id) REFERENCES channels(channel_id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_sponsors_domain ON sponsors(domain);
      CREATE INDEX IF NOT EXISTS idx_sponsors_type ON sponsors(type);

      CREATE TABLE IF NOT EXISTS channel_snapshots (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        channel_id TEXT NOT NULL,
        snapshot_date TEXT NOT NULL,
        subscribers INTEGER,
        median_views REAL,
        average_views REAL,
        adsense_detected INTEGER,
        is_terminated INTEGER NOT NULL DEFAULT 0,
        UNIQUE(channel_id, snapshot_date),
        FOREIGN KEY (channel_id) REFERENCES channels(channel_id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_snapshots_channel_date ON channel_snapshots(channel_id, snapshot_date);

      CREATE TABLE IF NOT EXISTS watchlist_configs (
        niche_name TEXT PRIMARY KEY,
        config_json TEXT NOT NULL,
        last_run_at TEXT
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS videos_fts USING fts5(
        video_id UNINDEXED,
        title,
        description,
        tags
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS channels_fts USING fts5(
        channel_id UNINDEXED,
        handle,
        title,
        description,
        tags
      );
    `);

    // Safe additive migrations for existing local SQLite caches
    this.ensureColumn('channels', 'primary_language', 'TEXT');
    this.ensureColumn('channels', 'recent_median_views', 'REAL');
    this.ensureColumn('channels', 'is_faceless', 'INTEGER');
    this.ensureColumn('channels', 'made_with_ai', 'INTEGER');
    this.ensureColumn('videos', 'median_views_ratio', 'REAL');
  }

  private ensureColumn(table: string, column: string, definition: string): void {
    const cols = this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name?: string }>;
    if (cols.some((c) => c.name === column)) return;
    this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition};`);
  }

  public transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN;');
    try {
      const result = fn();
      this.db.exec('COMMIT;');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK;');
      throw error;
    }
  }

  public close(): void {
    this.db.close();
  }
}
