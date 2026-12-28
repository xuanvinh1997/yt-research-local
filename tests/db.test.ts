import { describe, expect, it } from 'vitest';
import { LocalDatabase } from '../src/db/database.js';
import { ResearchRepository } from '../src/db/repository.js';
import { emptyDetections, type ChannelRecord, type VideoRecord } from '../src/types.js';

function makeChannel(
  id: string,
  handle: string,
  adsense: boolean | null = true,
  primaryLanguage = 'en',
  description = 'Business creator',
): ChannelRecord {
  const now = new Date().toISOString();
  return {
    channelId: id,
    handle,
    title: `Channel ${handle}`,
    description,
    avatarUrl: null,
    subscribers: 25_000,
    totalViews: 1_000_000,
    videoCount: 40,
    joinedDate: '2024-01-15T00:00:00.000Z',
    country: 'United States',
    primaryLanguage,
    links: [],
    averageViews: 15_000,
    medianViews: 12_000,
    recentMedianViews: 11_000,
    viewsToSubsRatio: 0.6,
    variationCoefficient: 0.8,
    positiveOutliersCount: 2,
    adsenseDetected: adsense,
    monetizationChangedAt: null,
    isTerminated: false,
    detections: emptyDetections(),
    estimatedRpmLow: 5,
    estimatedRpmHigh: 14,
    estimatedMonthlyRevenueLow: 600,
    estimatedMonthlyRevenueHigh: 1680,
    tags: [],
    firstSeenAt: now,
    lastFetchedAt: now,
  };
}

function makeVideo(
  id: string,
  channelId: string,
  title: string,
  views: number,
  ratio: number,
  audioLang = 'en',
): VideoRecord {
  return {
    videoId: id,
    channelId,
    title,
    description: 'Learn workflow tools',
    publishedAt: new Date().toISOString(),
    publishedText: '1 week ago',
    durationSeconds: 600,
    isShort: false,
    views,
    likes: 1000,
    commentCount: 120,
    thumbnailUrl: `https://i.ytimg.com/vi/${id}/mqdefault.jpg`,
    defaultAudioLanguage: audioLang,
    tags: ['ai', 'automation'],
    averageViewsRatio: ratio,
    medianViewsRatio: ratio,
    zScore: 2.1,
    isOutlier: ratio >= 1.5,
    titleFormula: 'Why [Topic] Failed',
    lastFetchedAt: new Date().toISOString(),
  };
}

describe('SQLite repository + FTS5 + language filter', () => {
  it('upserts channels, detects AdSense flips, matches channels by video titles, filters language, and aggregates sponsors', () => {
    const db = new LocalDatabase(':memory:');
    const repo = new ResearchRepository(db);

    const ch1 = repo.upsertChannel(makeChannel('UC0000000000000000000001', '@alpha', true, 'en'));
    expect(ch1.monetizationChangedAt).toBeNull();

    // Flip AdSense true -> false -> should record monetizationChangedAt automatically
    const ch1Updated = repo.upsertChannel(makeChannel('UC0000000000000000000001', '@alpha', false, 'en'));
    expect(ch1Updated.monetizationChangedAt).not.toBeNull();

    const ch2 = makeChannel('UC0000000000000000000002', '@beta', true, 'vi', 'Hướng dẫn công nghệ');
    ch2.isFaceless = true;
    ch2.madeWithAi = true;
    repo.upsertChannel(ch2);
    repo.upsertVideos([
      makeVideo('vid00000001', 'UC0000000000000000000001', 'Why AI Automation Failed for Most Agencies', 60_000, 4.0, 'en'),
      makeVideo('vid00000002', 'UC0000000000000000000002', 'Tự động hóa AI Automation cho người mới', 30_000, 2.0, 'vi'),
    ]);

    const facelessHits = repo.queryChannels({ faceless: true, madeWithAi: true });
    expect(facelessHits.length).toBe(1);
    expect(facelessHits[0].channelId).toBe('UC0000000000000000000002');

    // Channel search should find @alpha via its video titles even though bio has no "AI automation"
    const chHits = repo.queryChannels({ query: 'AI automation', language: 'en' });
    expect(chHits.length).toBe(1);
    expect(chHits[0].channelId).toBe('UC0000000000000000000001');

    const viHits = repo.queryOutliers({ query: 'AI automation', language: 'vi' });
    expect(viHits.length).toBe(1);
    expect(viHits[0].videoId).toBe('vid00000002');

    const wildcardHits = repo.queryOutliers({ titlePattern: 'Why * Agencies' });
    expect(wildcardHits.length).toBe(1);
    expect(wildcardHits[0].videoId).toBe('vid00000001');

    const changed = repo.queryChannels({ monetizationChanged: true });
    expect(changed.length).toBe(1);
    expect(changed[0].channelId).toBe('UC0000000000000000000001');

    repo.upsertSponsors([
      {
        channelId: 'UC0000000000000000000001',
        videoId: 'vid00000001',
        brandName: 'Notion',
        domain: 'notion.so',
        website: 'https://notion.so',
        type: 'sponsored',
        evidenceUrl: 'https://www.youtube.com/watch?v=vid00000001',
        timestampSec: null,
        detectedAt: new Date().toISOString(),
      },
      {
        channelId: 'UC0000000000000000000002',
        videoId: 'vid00000002',
        brandName: 'Notion',
        domain: 'notion.so',
        website: 'https://notion.so',
        type: 'sponsored',
        evidenceUrl: 'https://www.youtube.com/watch?v=vid00000002',
        timestampSec: null,
        detectedAt: new Date().toISOString(),
      },
    ]);

    const brands = repo.querySponsors({ query: 'automation', type: 'sponsored' });
    expect(brands.length).toBe(1);
    expect(brands[0].brandName).toBe('Notion');
    expect(brands[0].channelsCount).toBe(2);

    const stats = repo.getIndexStats();
    expect(stats.channelsCount).toBe(2);
    expect(stats.videosCount).toBe(2);
    expect(stats.outliersCount).toBe(2);
    expect(stats.sponsorsCount).toBe(2);

    db.close();
  });
});
