import { describe, expect, it } from 'vitest';
import {
  extractSponsorsFromText,
  extractSpokenSponsorsFromTranscript,
} from '../src/analytics/sponsors.js';

describe('sponsor & monetization link detection', () => {
  it('classifies links and reclassifies creator own domains from sponsored to product', () => {
    const description = `
      This video is sponsored by Notion — try it free: https://www.notion.so/partner?utm_source=youtube
      Get started at my company: https://link.acquisition.com/index?utm_source=youtube
      Join my free newsletter: https://alex.beehiiv.com/subscribe
      Join our community: https://www.skool.com/ai-builders
      My course & bootcamp: https://courses.kajabi.com/ai-mastery
      Gear I use: https://amzn.to/3abc123
      Book a consulting call: https://calendly.com/creator/30min
      Follow me on X: https://x.com/someone
    `;

    const hits = extractSponsorsFromText(description, 'UC123', 'vid12345678', {
      ownDomains: ['https://www.acquisition.com'],
      channelHandle: '@AlexHormozi',
      channelTitle: 'Alex Hormozi',
    });
    const byDomain = new Map(hits.map((h) => [h.domain, h.type]));

    expect(byDomain.get('notion.so')).toBe('sponsored');
    expect(byDomain.get('link.acquisition.com')).toBe('product');
    expect(byDomain.get('alex.beehiiv.com')).toBe('newsletter');
    expect(byDomain.get('skool.com')).toBe('community');
    expect(byDomain.get('courses.kajabi.com')).toBe('course');
    expect(byDomain.get('amzn.to')).toBe('affiliate');
    expect(byDomain.get('calendly.com')).toBe('services');
    expect(byDomain.has('x.com')).toBe(false);
  });

  it('extracts spoken sponsors with accurate event timestamps', () => {
    const events = [
      { startMs: 12000, durationMs: 3000, text: 'Before we dive in, this video is' },
      { startMs: 15000, durationMs: 3000, text: 'sponsored by Squarespace. Build your site fast.' },
      { startMs: 90000, durationMs: 3000, text: 'Thanks again to Hostinger for sponsoring this episode.' },
    ];

    const spoken = extractSpokenSponsorsFromTranscript(events, 'UC123', 'abcDEF12345');
    expect(spoken.length).toBe(2);
    expect(spoken[0].brandName).toBe('Squarespace');
    expect(spoken[0].timestampSec).toBe(12);
    expect(spoken[0].evidenceUrl).toContain('t=12s');
    expect(spoken[1].brandName).toBe('Hostinger');
    expect(spoken[1].timestampSec).toBe(90);
  });
});
