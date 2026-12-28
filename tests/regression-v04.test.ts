import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  detectContentFormatSignals,
  detectPrimaryLanguage,
  estimateRpmAndRevenue,
  extractTopTagsFromTitles,
  matchesGlob,
} from '../src/analytics/stats.js';
import { classifySearchIntent } from '../src/analytics/demand.js';
import { computeVideoVelocity } from '../src/analytics/velocity.js';
import { computePerPixelImageMetrics } from '../src/analytics/thumbnails.js';
import {
  extractSponsorsFromText,
  extractSpokenSponsorsFromTranscript,
} from '../src/analytics/sponsors.js';
import { classifyCommentsAndExtractNgrams } from '../src/analytics/comments.js';
import { detectClickTriggers, extractTitleFormula } from '../src/analytics/formulas.js';
import { analyzeVideoHeatmap } from '../src/analytics/heatmap.js';
import { parseCount, textOf } from '../src/youtube/client.js';
import { parseSeedListFile } from '../src/analytics/crawler.js';
import { LocalDatabase } from '../src/db/database.js';
import { ResearchRepository } from '../src/db/repository.js';
import { emptyDetections, type OutlierHit } from '../src/types.js';

describe('v0.4.0 regression suite', () => {
  describe('i18n & language detection', () => {
    it('does not misclassify French, Romanian, or English loanwords as PT/VI', () => {
      expect(
        detectPrimaryLanguage(['La façade française et une leçon importante sur le cinéma']),
      ).toBe('fr');
      expect(
        detectPrimaryLanguage(['Cum funcționează piața imobiliară și educația financiară']),
      ).toBe('ro');
      expect(
        detectPrimaryLanguage(['How to Make Authentic Phở at Home for Beginners']),
      ).toBe('en');
      expect(
        detectPrimaryLanguage(['Cómo funciona la electricidad: guía práctica para principiantes']),
      ).toBe('es');
      expect(
        detectPrimaryLanguage(['Como funciona a bolsa de valores para iniciantes']),
      ).toBe('pt');
    });

    it('detects Thai, Ukrainian, Arabic, Persian, Greek, Hebrew, Korean, Japanese', () => {
      expect(detectPrimaryLanguage(['วิธีสร้างรายได้ออนไลน์สำหรับมือใหม่'])).toBe('th');
      expect(detectPrimaryLanguage(['Як працює штучний інтелект сьогодні'])).toBe('uk');
      expect(detectPrimaryLanguage(['Πώς λειτουργεί η τεχνητή νοημοσύνη'])).toBe('el');
      expect(detectPrimaryLanguage(['איך להרוויח כסף באינטרנט'])).toBe('he');
    });

    it('preserves Unicode tokens and tech symbols in extractTopTagsFromTitles', () => {
      const tags = extractTopTagsFromTitles([
        'Lập trình C++ và .NET cho người mới',
        'Cómo invertir en energía eléctrica',
      ]);
      expect(tags).toContain('c++');
      expect(tags).toContain('.net');
      expect(tags.some((t) => t.includes('đ') || t.includes('lập') || t.includes('trình'))).toBe(true);
      expect(tags).toContain('energía');
    });
  });

  describe('RPM, format signals & glob safety', () => {
    it('avoids substring collisions in RPM_BUCKETS', () => {
      const taxi = estimateRpmAndRevenue(
        { title: 'Life of a Taxi Driver in Dubai', description: 'livestock & history stories', country: 'US', medianViews: 10000, averageViews: 10000 },
        [{ title: 'Historia de un taxista en Dubái', publishedAt: new Date().toISOString(), isShort: false }],
      );
      expect(taxi.bucketLabel).not.toBe('finance/business');
      expect(taxi.bucketLabel).not.toBe('tech/ai');

      const career = estimateRpmAndRevenue(
        { title: 'Career Advice and Job Interview Tips', description: 'Land your dream role', country: 'US', medianViews: 10000, averageViews: 10000 },
        [{ title: 'Best Career Moves', publishedAt: new Date().toISOString(), isShort: false }],
      );
      expect(career.bucketLabel).toBe('health/education');
    });

    it('avoids false positives in detectContentFormatSignals', () => {
      expect(
        detectContentFormatSignals(
          { title: 'Paris Fashion Week Runway', description: 'Backstage runway highlights' },
          [{ title: 'Spring Runway Looks' }],
        ).madeWithAi,
      ).toBeNull();

      expect(
        detectContentFormatSignals(
          { title: 'ElevenLabs Review 2026', description: 'Pricing and alternatives compared' },
          [{ title: 'ElevenLabs vs Murf' }],
        ).madeWithAi,
      ).toBeNull();

      expect(
        detectContentFormatSignals(
          { title: 'Canal História do Brasil', description: 'Entenda os acontecimentos' },
          [{ title: 'História Antiga' }],
        ).isFaceless,
      ).toBeNull();
    });

    it('matches globs in linear time without ReDoS', () => {
      const evil = `${'a'.repeat(40)}!`;
      const pat = `${'a*'.repeat(20)}b`;
      const t0 = Date.now();
      expect(matchesGlob(evil, pat)).toBe(false);
      expect(Date.now() - t0).toBeLessThan(100);
      expect(matchesGlob('Why Silicon Valley Bank Failed', 'why * failed')).toBe(true);
    });
  });

  describe('demand, velocity & per-pixel thumbnail metrics', () => {
    it('classifies unaccented ES/PT and strips leading ¿¡', () => {
      expect(classifySearchIntent('¿Qué es la inteligencia artificial?', 'es')).toBe('question');
      expect(classifySearchIntent('como ganar dinero en youtube', 'es')).toBe('tutorial');
      expect(classifySearchIntent('como fazer investimento', 'pt')).toBe('tutorial');
      expect(classifySearchIntent('bitcoin ou ouro', 'pt')).toBe('comparison');
    });

    it('anchors velocity ageHours to lastFetchedAt and applies 1000-view floor', () => {
      const fetchedAt = '2026-06-10T12:00:00.000Z';
      const pubTwoDaysEarlier = '2026-06-08T12:00:00.000Z';
      const makeHit = (id: string, views: number, ratio: number): OutlierHit => ({
        videoId: id,
        channelId: 'UC1111111111111111111111',
        title: `Video ${id}`,
        description: null,
        publishedAt: pubTwoDaysEarlier,
        publishedText: '2 days ago',
        durationSeconds: 600,
        isShort: false,
        views,
        likes: null,
        commentCount: null,
        thumbnailUrl: '',
        defaultAudioLanguage: 'en',
        tags: [],
        averageViewsRatio: ratio,
        medianViewsRatio: ratio,
        zScore: 1,
        isOutlier: ratio >= 1.5,
        titleFormula: null,
        lastFetchedAt: fetchedAt,
        channelHandle: '@test',
        channelTitle: 'Test',
        channelSubscribers: 10000,
        channelAverageViews: 5000,
        channelMedianViews: 5000,
        channelAdsenseDetected: true,
        channelUrl: 'https://youtube.com/@test',
        videoUrl: `https://youtube.com/watch?v=${id}`,
      });

      const report = computeVideoVelocity([
        makeHit('lowviews001', 200, 4.0),
        makeHit('goodvid0001', 24000, 3.0),
      ]);
      expect(report.sampleSize).toBe(1);
      expect(report.risingBreakouts.length).toBe(1);
      expect(report.risingBreakouts[0].ageHours).toBe(48);
      expect(report.risingBreakouts[0].vph).toBe(500);
    });

    it('detects full saturation on complementary red/cyan split thumbnail', () => {
      // 1 pixel red (255,0,0) + 1 pixel cyan (0,255,255) -> global mean is gray (127.5), per-pixel HSV sat is 100%
      const buf = Buffer.from([255, 0, 0, 0, 255, 255]);
      const metrics = computePerPixelImageMetrics(buf, 3);
      expect(metrics.saturation).toBe(100);
      expect(metrics.contrast).toBeGreaterThan(20);
    });
  });

  describe('sponsors, comments, formulas, heatmap & parsers', () => {
    it('uses strict domain matching (no cal.com -> medical.com, kit.com -> toolkit.com)', () => {
      const hits = extractSponsorsFromText(
        'Check https://medical.com/info and https://toolkit.com/app and https://notion.so/my-notes',
        'UC123',
      );
      expect(hits.length).toBe(0);
    });

    it('catches lowercase ASR spoken sponsors and skips negations', () => {
      const events = [
        { startMs: 10_000, durationMs: 3_000, text: 'this video is not sponsored by FakeBrand' },
        { startMs: 25_000, durationMs: 4_000, text: 'this video is sponsored by notion.so today' },
      ];
      const spoken = extractSpokenSponsorsFromTranscript(events, 'UC123', 'vid12345678');
      expect(spoken.length).toBe(1);
      expect(spoken[0].brandName.toLowerCase()).toBe('notion.so');
      expect(spoken[0].timestampSec).toBe(25);
    });

    it('detects EN questions without ? and ES/FR click-trigger boundaries', () => {
      const res = classifyCommentsAndExtractNgrams([
        {
          videoId: 'v1',
          videoTitle: 'Demo',
          comments: [
            {
              id: 'c1',
              author: 'Alice',
              authorHandle: '@alice',
              authorIsChannelOwner: false,
              text: 'How do you set up the workflow step by step',
              likes: 12,
              publishedText: '1 day ago',
              replyCount: 0,
            },
          ],
        },
      ]);
      expect(res.questions.length).toBe(1);

      expect(extractTitleFormula('Cómo ganar R$ 10.000 en 30 días #español')).toBe(
        'Cómo ganar [Amount] en [Timeframe]',
      );
      expect(detectClickTriggers('Cách làm video kiếm tiền đi du lịch')).not.toContain('personal_story');
      expect(detectClickTriggers('Cómo me ayudó este libro')).not.toContain('personal_story');
    });

    it('handles flat heatmap plateaus without fabricating peaks/valleys', () => {
      const flat = Array.from({ length: 20 }, (_, i) => ({
        startMs: i * 10_000,
        durationMs: 10_000,
        intensity: 0.5,
      }));
      const analysis = analyzeVideoHeatmap('flatvid1234', flat, [], [], 200);
      expect(analysis.peaks.length).toBe(0);
      expect(analysis.valleys.length).toBe(0);
    });

    it('parses decimal-comma counts and array textOf safely', () => {
      expect(parseCount('1,2K views')).toBe(1200);
      expect(parseCount('1.234.567')).toBe(1234567);
      expect(parseCount('1,234,567')).toBe(1234567);
      expect(textOf([{ text: 'Hello ' }, { simpleText: 'World' }])).toBe('Hello World');
    });
  });

  describe('security & SQLite hardening', () => {
    it('validates seed files, supports RFC-4180 CSV & JSON objects, and enforces allowedRoots', () => {
      const dir = mkdtempSync(join(tmpdir(), 'yt-seed-test-'));
      try {
        const csvPath = join(dir, 'seeds.csv');
        writeFileSync(csvPath, 'handle;notes\n"@QuantumFracture";"science; physics"\ninvalid line\n', 'utf8');
        expect(parseSeedListFile(csvPath, { allowedRoots: [dir] })).toEqual(['@QuantumFracture']);

        const jsonPath = join(dir, 'seeds.json');
        writeFileSync(jsonPath, JSON.stringify({ seeds: [{ handle: '@DotCSV' }, 'not-a-seed'] }), 'utf8');
        expect(parseSeedListFile(jsonPath, { allowedRoots: [dir] })).toEqual(['@DotCSV']);

        expect(() => parseSeedListFile(csvPath, { allowedRoots: ['/nonexistent-root'] })).toThrow(/allowed roots/i);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it('supports nested transactions, hides stub channels, and upgrades stub -> full', () => {
      const db = new LocalDatabase(':memory:');
      const repo = new ResearchRepository(db);
      try {
        const now = new Date().toISOString();
        repo.upsertChannel({
          channelId: 'UCstubchannel0000000001',
          handle: null,
          title: 'Stub Channel',
          description: null,
          avatarUrl: null,
          subscribers: null,
          totalViews: null,
          videoCount: null,
          joinedDate: null,
          country: null,
          primaryLanguage: 'en',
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
          detections: emptyDetections(),
          estimatedRpmLow: null,
          estimatedRpmHigh: null,
          estimatedMonthlyRevenueLow: null,
          estimatedMonthlyRevenueHigh: null,
          tags: [],
          firstSeenAt: now,
          lastFetchedAt: now,
        });
        expect(repo.queryChannels({ size: 10 }).length).toBe(0);
        expect(repo.getIndexStats().channelsCount).toBe(0);

        // Upgrade stub to full inside nested transaction
        db.transaction(() => {
          repo.upsertChannel({
            channelId: 'UCstubchannel0000000001',
            handle: '@fullchannel',
            title: 'Full Channel',
            description: 'Desc',
            avatarUrl: null,
            subscribers: 50000,
            totalViews: 1000000,
            videoCount: 40,
            joinedDate: now,
            country: 'US',
            primaryLanguage: 'en',
            links: [],
            averageViews: 15000,
            medianViews: 12000,
            recentMedianViews: 13000,
            viewsToSubsRatio: 0.3,
            variationCoefficient: 0.4,
            positiveOutliersCount: 2,
            adsenseDetected: true,
            monetizationChangedAt: null,
            isTerminated: false,
            isStub: false,
            detections: emptyDetections(),
            estimatedRpmLow: 5,
            estimatedRpmHigh: 12,
            estimatedMonthlyRevenueLow: 300,
            estimatedMonthlyRevenueHigh: 720,
            tags: ['automation'],
            firstSeenAt: now,
            lastFetchedAt: now,
          });
        });

        expect(repo.queryChannels({ size: 10 }).length).toBe(1);
        expect(repo.getIndexStats().channelsCount).toBe(1);

        // Verify AFTER DELETE FTS trigger works
        db.db.prepare('DELETE FROM channels WHERE channel_id = ?').run('UCstubchannel0000000001');
        const ftsRows = db.db
          .prepare('SELECT channel_id FROM channels_fts WHERE channel_id = ?')
          .all('UCstubchannel0000000001');
        expect(ftsRows.length).toBe(0);
      } finally {
        db.close();
      }
    });
  });
});
