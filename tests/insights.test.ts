import { describe, expect, it } from 'vitest';
import { analyzeVideoHeatmap } from '../src/analytics/heatmap.js';
import { classifySearchIntent } from '../src/analytics/demand.js';
import { classifyCommentsAndExtractNgrams } from '../src/analytics/comments.js';
import { computeVideoVelocity } from '../src/analytics/velocity.js';
import {
  buildTfIdfVectors,
  clusterVideosByTopic,
  cosineSimilarity,
} from '../src/analytics/clustering.js';
import { computeDurationBuckets, computeUploadsPerWeek } from '../src/analytics/benchmark.js';
import type { OutlierHit, VideoRecord } from '../src/types.js';

function makeOutlier(id: string, title: string, views: number, ratio: number, daysAgo: number, channelId = 'UC1'): OutlierHit {
  return {
    videoId: id,
    channelId,
    channelHandle: `@${channelId}`,
    channelTitle: channelId,
    channelSubscribers: 50_000,
    channelAverageViews: 20_000,
    channelMedianViews: 15_000,
    channelAdsenseDetected: true,
    channelUrl: `https://www.youtube.com/channel/${channelId}`,
    videoUrl: `https://www.youtube.com/watch?v=${id}`,
    title,
    description: null,
    publishedAt: new Date(Date.now() - daysAgo * 86_400_000).toISOString(),
    publishedText: `${daysAgo} days ago`,
    durationSeconds: 720,
    isShort: false,
    views,
    likes: null,
    commentCount: null,
    thumbnailUrl: `https://i.ytimg.com/vi/${id}/mqdefault.jpg`,
    defaultAudioLanguage: 'en',
    tags: [],
    averageViewsRatio: ratio,
    medianViewsRatio: ratio,
    zScore: 1,
    isOutlier: ratio >= 1.5,
    titleFormula: null,
    lastFetchedAt: new Date().toISOString(),
  };
}

describe('v0.2.0 insight suite', () => {
  it('analyzes retention heatmap peaks, valleys, chapters, and aligns transcript quotes', () => {
    const markers = [
      { startMs: 0, durationMs: 10000, intensity: 0.4 },
      { startMs: 10000, durationMs: 10000, intensity: 0.5 },
      { startMs: 20000, durationMs: 10000, intensity: 0.9 }, // peak 1
      { startMs: 30000, durationMs: 10000, intensity: 0.3 },
      { startMs: 40000, durationMs: 10000, intensity: 0.1 }, // valley
      { startMs: 50000, durationMs: 10000, intensity: 0.25 },
      { startMs: 60000, durationMs: 10000, intensity: 0.95 }, // peak 2
      { startMs: 70000, durationMs: 10000, intensity: 0.35 },
      { startMs: 80000, durationMs: 10000, intensity: 0.2 },
    ];
    const chapters = [
      { title: 'Intro', startMs: 0 },
      { title: 'Secret Framework', startMs: 50000 },
    ];
    const transcript = [
      { startMs: 20000, durationMs: 4000, text: 'Here is the exact rule most beginners miss.' },
      { startMs: 60000, durationMs: 4000, text: 'Multiply your output using this checklist.' },
    ];

    const res = analyzeVideoHeatmap('abc12345678', markers, chapters, transcript, 90);
    expect(res.hasHeatmap).toBe(true);
    expect(res.chapters.length).toBe(2);
    expect(res.peaks.length).toBeGreaterThanOrEqual(2);
    expect(res.peaks.some((p) => p.timestampSec === 60 && p.chapterTitle === 'Secret Framework' && p.transcriptQuote?.includes('checklist'))).toBe(true);
    expect(res.valleys.some((v) => v.timestampSec === 40)).toBe(true);
    expect(res.hookHoldScore).not.toBeNull();
  });

  it('classifies English, Vietnamese, Spanish, and Portuguese search demand intents', () => {
    expect(classifySearchIntent('how to automate emails with n8n')).toBe('tutorial');
    expect(classifySearchIntent('n8n vs zapier')).toBe('comparison');
    expect(classifySearchIntent('best ai tools for agencies')).toBe('commercial');
    expect(classifySearchIntent('why do startups fail?')).toBe('question');
    expect(classifySearchIntent('làm youtube kiếm tiền')).toBe('commercial');
    expect(classifySearchIntent('cách làm youtube view ngoại')).toBe('tutorial');
    expect(classifySearchIntent('ai automation là gì')).toBe('question');
    expect(classifySearchIntent('cómo ganar dinero en youtube')).toBe('tutorial');
    expect(classifySearchIntent('finanzas personales qué es')).toBe('question');
    expect(classifySearchIntent('n8n comparativa zapier')).toBe('comparison');
    expect(classifySearchIntent('como ganhar dinheiro na internet')).toBe('commercial');
    expect(classifySearchIntent('o que é inteligência artificial')).toBe('question');
  });

  it('classifies batch comments, strips creator replies/spam, and extracts repeated N-grams', () => {
    const res = classifyCommentsAndExtractNgrams([
      {
        videoId: 'v1',
        videoTitle: 'AI Workflow',
        comments: [
          { id: '1', author: '@owner', authorHandle: '@owner', authorIsChannelOwner: true, text: 'Free link here!', likes: 500, publishedText: null, replyCount: 0 },
          { id: '2', author: '@spam', authorHandle: '@spam', authorIsChannelOwner: false, text: 'Message me on WhatsApp to earn $5000 daily', likes: 99, publishedText: null, replyCount: 0 },
          { id: '3', author: '@u1', authorHandle: '@u1', authorIsChannelOwner: false, text: 'How do you connect n8n automation with client email workflows?', likes: 120, publishedText: null, replyCount: 2 },
          { id: '4', author: '@u2', authorHandle: '@u2', authorIsChannelOwner: false, text: 'Can you make a video about n8n automation pricing for beginners?', likes: 80, publishedText: null, replyCount: 1 },
          { id: '5', author: '@u3', authorHandle: '@u3', authorIsChannelOwner: false, text: 'The biggest problem is client pricing stays confusing for me.', likes: 45, publishedText: null, replyCount: 0 },
        ],
      },
    ]);

    expect(res.creatorRepliesRemoved).toBe(1);
    expect(res.questions.length).toBe(1);
    expect(res.requests.length).toBe(1);
    expect(res.objections.length).toBe(1);
    expect(res.topPhrases.some((p) => p.phrase === 'n8n automation')).toBe(true);
  });

  it('computes VPH and separates rising breakouts from evergreen winners', () => {
    const now = Date.now();
    const hits = [
      makeOutlier('fast', 'New AI Breakout', 100_000, 3.0, 2),
      makeOutlier('old', 'Evergreen Guide', 200_000, 2.5, 180),
      makeOutlier('avg', 'Normal Upload', 15_000, 0.8, 30),
    ];
    const report = computeVideoVelocity(hits, now);
    expect(report.risingBreakouts.map((x) => x.videoId)).toContain('fast');
    expect(report.evergreenWinners.map((x) => x.videoId)).toContain('old');
    expect(report.topByVph[0].videoId).toBe('fast');
    expect(report.topByVph[0].vph).toBeGreaterThan(1500);
  });

  it('builds TF-IDF vectors and clusters videos by topic', () => {
    const vecs = buildTfIdfVectors(['claude code tutorial agents', 'claude code agents workflow', 'sourdough bread baking recipe']);
    expect(cosineSimilarity(vecs[0], vecs[1])).toBeGreaterThan(cosineSimilarity(vecs[0], vecs[2]));

    const hits = [
      makeOutlier('c1', 'Claude Code AI Agents Tutorial', 100_000, 3.2, 10, 'UC1'),
      makeOutlier('c2', 'Building AI Agents with Claude Code', 80_000, 2.4, 20, 'UC2'),
      makeOutlier('c3', 'My Morning Coffee Routine', 10_000, 0.5, 40, 'UC1'),
    ];
    const clustered = clusterVideosByTopic(hits, { similarityThreshold: 0.12 });
    expect(clustered.clustersCount).toBe(1);
    expect(clustered.clusters[0].videoCount).toBe(2);
    expect(clustered.clusters[0].status).toBe('winning');
    expect(clustered.clusters[0].winRatePct).toBe(100);
  });

  it('computes duration buckets and uploads per week', () => {
    const now = Date.now();
    const mkVid = (id: string, sec: number, views: number, ratio: number, daysAgo: number): VideoRecord => ({
      videoId: id,
      channelId: 'UC1',
      title: id,
      description: null,
      publishedAt: new Date(now - daysAgo * 86_400_000).toISOString(),
      publishedText: `${daysAgo}d ago`,
      durationSeconds: sec,
      isShort: false,
      views,
      likes: null,
      commentCount: null,
      thumbnailUrl: '',
      defaultAudioLanguage: 'en',
      tags: [],
      averageViewsRatio: ratio,
      medianViewsRatio: ratio,
      zScore: 0,
      isOutlier: ratio >= 1.5,
      titleFormula: null,
      lastFetchedAt: new Date(now).toISOString(),
    });

    const vids = [
      mkVid('a', 300, 10_000, 0.8, 7),
      mkVid('b', 720, 50_000, 2.5, 14),
      mkVid('c', 780, 40_000, 2.0, 21),
    ];
    const buckets = computeDurationBuckets(vids);
    const b815 = buckets.find((b) => b.bucket === '8-15m')!;
    expect(b815.count).toBe(2);
    expect(b815.avgRatio).toBe(2.25);
    expect(b815.outlierCount).toBe(2);
    expect(computeUploadsPerWeek(vids, now)).toBeCloseTo(3 / (90 / 7), 1);
  });
});
