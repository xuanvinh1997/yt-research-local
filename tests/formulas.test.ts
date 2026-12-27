import { describe, expect, it } from 'vitest';
import {
  aggregateTitleFormulas,
  detectClickTriggers,
  extractTitleFormula,
  matchesWildcardPattern,
} from '../src/analytics/formulas.js';
import type { OutlierHit } from '../src/types.js';

function makeHit(id: string, title: string, ratio: number): OutlierHit {
  return {
    videoId: id,
    channelId: 'UC1',
    channelHandle: '@test',
    channelTitle: 'Test',
    channelSubscribers: 10000,
    channelAverageViews: 10000,
    channelMedianViews: 9000,
    channelAdsenseDetected: true,
    channelUrl: 'https://www.youtube.com/@test',
    videoUrl: `https://www.youtube.com/watch?v=${id}`,
    title,
    description: null,
    publishedAt: new Date().toISOString(),
    publishedText: '2 weeks ago',
    durationSeconds: 600,
    isShort: false,
    views: Math.round(10000 * ratio),
    likes: null,
    commentCount: null,
    thumbnailUrl: `https://i.ytimg.com/vi/${id}/mqdefault.jpg`,
    defaultAudioLanguage: 'en',
    tags: [],
    averageViewsRatio: ratio,
    medianViewsRatio: ratio,
    zScore: 2,
    isOutlier: ratio >= 1.5,
    titleFormula: extractTitleFormula(title),
    lastFetchedAt: new Date().toISOString(),
  };
}

describe('title formulas', () => {
  it('normalizes titles into reusable bracketed templates', () => {
    expect(extractTitleFormula('How I Made $10,000 in 30 Days')).toBe('How I [Result] in [Timeframe]');
    expect(extractTitleFormula('Why Blockbuster Failed')).toBe('Why [Topic] Failed');
    expect(extractTitleFormula('Every AI Tool Explained')).toBe('Every [Thing] Explained');
    expect(extractTitleFormula('33 Life-Changing Ways to Use Claude in 2027')).toBe('[Number] Ways to [Action]');
    expect(extractTitleFormula('15 Mind Blowing Ways to Use Claude in 2027')).toBe('[Number] Ways to [Action]');
    expect(extractTitleFormula('OpenAI Just Changed How We Work Forever')).toBe('[Entity] Just Changed [Topic]');
  });

  it('detects click triggers', () => {
    const triggers = detectClickTriggers('How I Made $10M in 30 Days Using OpenAI (Avoid This Mistake)');
    expect(triggers).toContain('curiosity_gap');
    expect(triggers).toContain('dollar_amount');
    expect(triggers).toContain('timeframe');
    expect(triggers).toContain('authority_anchor');
    expect(triggers).toContain('negativity_warning');
  });

  it('matches wildcard patterns case-insensitively', () => {
    expect(matchesWildcardPattern('Why Every Startup Failed', 'Why * Failed')).toBe(true);
    expect(matchesWildcardPattern('How to Cook Pasta', 'Why * Failed')).toBe(false);
  });

  it('aggregates formulas across variations and ranks by average outlier ratio', () => {
    const hits = [
      makeHit('v1', 'Why Blockbuster Failed', 4.0),
      makeHit('v2', 'Why Kodak Failed', 2.0),
      makeHit('v3', '33 Life-Changing Ways to Use Claude in 2027', 7.0),
      makeHit('v4', '15 Mind Blowing Ways to Use Claude in 2027', 3.0),
    ];
    const aggregated = aggregateTitleFormulas(hits, { minCount: 2 });
    expect(aggregated.length).toBe(2);
    expect(aggregated[0].framework).toBe('[Number] Ways to [Action]');
    expect(aggregated[0].avgRatio).toBe(5);
    expect(aggregated[0].docCount).toBe(2);
    expect(aggregated[1].framework).toBe('Why [Topic] Failed');
    expect(aggregated[1].pattern).toBe('Why * Failed');
  });
});
