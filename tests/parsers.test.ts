import { describe, expect, it } from 'vitest';
import {
  parseCount,
  parseDuration,
  parseRelativeDate,
  parseVideoId,
} from '../src/youtube/client.js';

describe('youtube parsers', () => {
  it('parses video IDs from URL formats and bare IDs', () => {
    expect(parseVideoId('pwZJcLZc3_Y')).toBe('pwZJcLZc3_Y');
    expect(parseVideoId('https://www.youtube.com/watch?v=pwZJcLZc3_Y&t=42s')).toBe('pwZJcLZc3_Y');
    expect(parseVideoId('https://youtu.be/pwZJcLZc3_Y?si=abc')).toBe('pwZJcLZc3_Y');
    expect(parseVideoId('https://www.youtube.com/shorts/pwZJcLZc3_Y')).toBe('pwZJcLZc3_Y');
    expect(parseVideoId('https://www.youtube.com/embed/pwZJcLZc3_Y')).toBe('pwZJcLZc3_Y');
  });

  it('parses human view/subscriber counts', () => {
    expect(parseCount('1.2M views')).toBe(1_200_000);
    expect(parseCount('45.3K')).toBe(45_300);
    expect(parseCount('12,345 views')).toBe(12_345);
    expect(parseCount('No views')).toBe(0);
    expect(parseCount('2.5B')).toBe(2_500_000_000);
    expect(parseCount(null)).toBeNull();
  });

  it('parses durations into seconds', () => {
    expect(parseDuration('1:02:03')).toBe(3723);
    expect(parseDuration('12:34')).toBe(754);
    expect(parseDuration('0:45')).toBe(45);
    expect(parseDuration(120)).toBe(120);
    expect(parseDuration('')).toBeNull();
  });

  it('parses relative and absolute publish dates', () => {
    const fixedNow = Date.parse('2026-12-27T00:00:00.000Z');
    const twoDaysAgo = parseRelativeDate('2 days ago', fixedNow);
    expect(twoDaysAgo).toBe('2026-12-25T00:00:00.000Z');
    const streamed = parseRelativeDate('Streamed 1 week ago', fixedNow);
    expect(streamed).toBe('2026-12-20T00:00:00.000Z');
    expect(parseRelativeDate('Nov 12, 2025 UTC', fixedNow)).toBe('2025-11-12T00:00:00.000Z');
  });
});
