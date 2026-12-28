import { describe, expect, it } from 'vitest';
import {
  computeNicheAnalyzerScores,
  computeVideoOutlierStats,
  detectContentFormatSignals,
  detectPrimaryLanguage,
  estimateRpmAndRevenue,
  mean,
  median,
  resolveRecencyDate,
  stdDev,
  variationCoefficient,
} from '../src/analytics/stats.js';
import type { VideoRecord } from '../src/types.js';

function makeVideo(id: string, views: number | null, daysAgo = 7): VideoRecord {
  return {
    videoId: id,
    channelId: 'UC1234567890123456789012',
    title: `Video ${id}`,
    description: null,
    publishedAt: new Date(Date.now() - daysAgo * 86_400_000).toISOString(),
    publishedText: `${daysAgo} days ago`,
    durationSeconds: 600,
    isShort: false,
    views,
    likes: null,
    commentCount: null,
    thumbnailUrl: `https://i.ytimg.com/vi/${id}/mqdefault.jpg`,
    defaultAudioLanguage: null,
    tags: [],
    averageViewsRatio: null,
    medianViewsRatio: null,
    zScore: null,
    isOutlier: false,
    titleFormula: null,
    lastFetchedAt: new Date().toISOString(),
  };
}

describe('stats analytics', () => {
  it('computes mean, median, stdDev, and CV accurately', () => {
    expect(mean([10, 20, 30])).toBe(20);
    expect(median([10, 20, 30, 40])).toBe(25);
    expect(median([5, 100, 10])).toBe(10);
    expect(stdDev([10, 10, 10])).toBe(0);
    expect(variationCoefficient([10, 10, 10])).toBe(0);
    expect(variationCoefficient([100])).toBeNull();
  });

  it('computes dual outlier ratios (avg + median) and recentMedianViews resilient to viral skew', () => {
    const videos = [
      makeVideo('v1', 10_000, 10),
      makeVideo('v2', 10_000, 20),
      makeVideo('v3', 10_000, 30),
      makeVideo('v4', 25_000, 40), // 2.5x median -> outlier even when mega-viral skews average!
      makeVideo('v5', 200_000, 200), // older mega-viral video raises average to 51,000
      makeVideo('v6', null, 5),
    ];
    const res = computeVideoOutlierStats(videos);
    expect(res.medianViews).toBe(10_000);
    expect(res.recentMedianViews).toBe(10_000);
    expect(res.positiveOutliersCount).toBe(2);

    const v4 = res.videos.find((v) => v.videoId === 'v4')!;
    expect(v4.medianViewsRatio).toBe(2.5);
    expect(v4.averageViewsRatio).toBeLessThan(1.5);
    expect(v4.isOutlier).toBe(true);

    const v6 = res.videos.find((v) => v.videoId === 'v6')!;
    expect(v6.averageViewsRatio).toBeNull();
    expect(v6.medianViewsRatio).toBeNull();
    expect(v6.isOutlier).toBe(false);
  });

  it('detects primary language accurately without misclassifying Spanish or Portuguese as Vietnamese', () => {
    expect(detectPrimaryLanguage(['Hello World'], ['vi-VN', 'vi', 'en'])).toBe('vi');
    expect(detectPrimaryLanguage(['Hướng dẫn làm YouTube bằng AI cho người mới bắt đầu'])).toBe('vi');
    expect(detectPrimaryLanguage(['Cómo funciona la electricidad: guía práctica'])).toBe('es');
    expect(detectPrimaryLanguage(['Finanzas personales para principiantes: cómo invertir dinero'])).toBe('es');
    expect(detectPrimaryLanguage(['Como funciona a eletricidade: você não sabia disso'])).toBe('pt');
    expect(detectPrimaryLanguage(['A história do dinheiro: entenda os negócios'], [], 'Brazil')).toBe('pt');
    expect(detectPrimaryLanguage(['Kaya Ba ng ASUS ExpertBook ang AI Automation?'])).toBe('tl');
    expect(detectPrimaryLanguage(['日本語のテスト動画です'])).toBe('ja');
    expect(detectPrimaryLanguage(['How to Build AI Agents in 2027'])).toBe('en');
  });

  it('scores Spanish finance/business RPM bucket and detects faceless / AI format signals', () => {
    const esFin = estimateRpmAndRevenue(
      { title: 'Finanzas Personales', description: 'Cómo invertir dinero en bolsa y negocios', country: 'Spain', medianViews: 40_000, averageViews: 50_000 },
      [{ title: 'Guía de impuestos e inversiones', publishedAt: new Date().toISOString(), isShort: false }],
    );
    expect(esFin.bucketLabel).toBe('finance/business');
    expect(esFin.rpmLow).toBeGreaterThan(4);

    const flags = detectContentFormatSignals(
      { title: 'Historia Explicada', description: 'Documental animado creado con IA y ElevenLabs' },
      [makeVideo('f1', 10000), makeVideo('f2', 10000)],
    );
    expect(flags.madeWithAi).toBe(true);
    expect(flags.isFaceless).toBe(true);
  });

  it('computes TubeLab-compatible Niche Analyzer scores and excludes extreme/tiny channels', () => {
    const res = computeNicheAnalyzerScores([
      { channelId: 'tiny', handle: '@tiny', title: 'Tiny', subscribers: 500, averageViews: 5000, maxVideoViews: 10000, estimatedRpmLow: 5 },
      { channelId: 'c1', handle: '@c1', title: 'C1', subscribers: 10_000, averageViews: 10_000, maxVideoViews: 500_000, estimatedRpmLow: 7 },
      { channelId: 'c2', handle: '@c2', title: 'C2', subscribers: 20_000, averageViews: 20_000, maxVideoViews: 1_000_000, estimatedRpmLow: 7 },
      { channelId: 'c3', handle: '@c3', title: 'C3', subscribers: 50_000, averageViews: 50_000, maxVideoViews: 1_500_000, estimatedRpmLow: 7 },
      { channelId: 'c4', handle: '@c4', title: 'C4', subscribers: 100_000, averageViews: 110_000, maxVideoViews: 1_000_000, estimatedRpmLow: 7 },
      { channelId: 'wild', handle: '@wild', title: 'Wild Outlier', subscribers: 2_000, averageViews: 200_000, maxVideoViews: 2_000_000, estimatedRpmLow: 7 },
    ]);

    expect(res.scoredCount).toBe(4);
    expect(res.excludedChannels.map((c) => c.channelId)).toContain('tiny');
    expect(res.excludedChannels.map((c) => c.channelId)).toContain('wild');
    expect(res.marketSize.score).toBe(100);
    expect(res.marketSize.band).toBe('strong');
    expect(res.profitable.score).toBe(100);
    expect(res.unsaturated.score).toBeGreaterThanOrEqual(90);
  });

  it('estimates higher RPM for finance/US than gaming/non-tier1', () => {
    const fin = estimateRpmAndRevenue(
      { title: 'Finance Investing SaaS', description: 'Startup accounting', country: 'United States', medianViews: 50_000, averageViews: 60_000 },
      [{ title: 'How to invest in stocks', publishedAt: new Date().toISOString(), isShort: false }],
    );
    const gaming = estimateRpmAndRevenue(
      { title: 'Minecraft Memes', description: 'Funny clips', country: 'India', medianViews: 50_000, averageViews: 60_000 },
      [{ title: 'Minecraft prank', publishedAt: new Date().toISOString(), isShort: false }],
    );
    expect(fin.rpmLow).toBeGreaterThan(gaming.rpmHigh);
    expect(fin.monthlyRevenueLow).toBeGreaterThan(gaming.monthlyRevenueHigh);
  });

  it('resolves recency tokens to valid ISO dates', () => {
    const month = resolveRecencyDate('month');
    const year = resolveRecencyDate('year');
    expect(month).not.toBeNull();
    expect(year).not.toBeNull();
    expect(Date.parse(month!) > Date.parse(year!)).toBe(true);
    expect(resolveRecencyDate('invalid-token')).toBeNull();
  });
});
