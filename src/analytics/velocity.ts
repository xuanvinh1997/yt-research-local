import type { OutlierHit } from '../types.js';
import { median } from './stats.js';

export type VelocityCategory = 'rising_breakout' | 'evergreen_winner' | 'steady';

export interface VelocityItem {
  videoId: string;
  title: string;
  channelId: string;
  channelHandle: string | null;
  channelTitle: string;
  channelSubscribers: number | null;
  views: number;
  publishedAt: string;
  ageHours: number;
  ageDays: number;
  vph: number;
  velocityRatio: number;
  ageAdjustedScore: number;
  averageViewsRatio: number | null;
  medianViewsRatio: number | null;
  category: VelocityCategory;
  videoUrl: string;
}

export interface VideoVelocityReport {
  sampleSize: number;
  risingBreakouts: VelocityItem[];
  evergreenWinners: VelocityItem[];
  topByVph: VelocityItem[];
}

export function computeVideoVelocity(
  videos: OutlierHit[],
  referenceMs?: number,
): VideoVelocityReport {
  const preliminary: Array<{
    hit: OutlierHit;
    ageHours: number;
    vph: number;
  }> = [];

  for (const hit of videos) {
    if (!hit.views || hit.views < 1000 || !hit.publishedAt) continue;
    const pubMs = Date.parse(hit.publishedAt);
    if (!Number.isFinite(pubMs)) continue;

    // Anchor ageHours to snapshot's own lastFetchedAt when available to avoid decaying cached views
    const fetchedMs = hit.lastFetchedAt ? Date.parse(hit.lastFetchedAt) : NaN;
    const anchorMs = referenceMs ?? (Number.isFinite(fetchedMs) ? fetchedMs : Date.now());
    const ageHours = Math.max(1, (anchorMs - pubMs) / 3_600_000);
    const vph = Number((hit.views / ageHours).toFixed(1));
    preliminary.push({ hit, ageHours, vph });
  }

  if (preliminary.length === 0) {
    return { sampleSize: 0, risingBreakouts: [], evergreenWinners: [], topByVph: [] };
  }

  const byChannel = new Map<string, number[]>();
  for (const p of preliminary) {
    const arr = byChannel.get(p.hit.channelId) ?? [];
    arr.push(p.vph);
    byChannel.set(p.hit.channelId, arr);
  }
  const overallMedVph = median(preliminary.map((p) => p.vph));

  const items: VelocityItem[] = preliminary.map(({ hit, ageHours, vph }) => {
    const chVphs = byChannel.get(hit.channelId) ?? [];
    const baseline = chVphs.length >= 2 ? median(chVphs) : overallMedVph;
    const velocityRatio = baseline > 0 ? Number((vph / baseline).toFixed(2)) : 1;

    const avgRatio = hit.averageViewsRatio ?? 0;
    const medRatio = hit.medianViewsRatio ?? 0;

    // Smooth age-adjusted momentum score: VPH normalized by log10(ageHours + 2)
    const ageAdjustedScore = Number((vph * Math.log10(Math.min(ageHours, 2160) + 10) / 3).toFixed(1));

    let category: VelocityCategory = 'steady';
    if (ageHours <= 360 && (avgRatio >= 1.3 || medRatio >= 1.5)) {
      category = 'rising_breakout';
    } else if (ageHours >= 2160 && (avgRatio >= 1.5 || medRatio >= 2.0)) {
      category = 'evergreen_winner';
    }

    return {
      videoId: hit.videoId,
      title: hit.title,
      channelId: hit.channelId,
      channelHandle: hit.channelHandle,
      channelTitle: hit.channelTitle,
      channelSubscribers: hit.channelSubscribers,
      views: hit.views ?? 0,
      publishedAt: hit.publishedAt!,
      ageHours: Math.round(ageHours),
      ageDays: Number((ageHours / 24).toFixed(1)),
      vph,
      velocityRatio,
      ageAdjustedScore,
      averageViewsRatio: hit.averageViewsRatio,
      medianViewsRatio: hit.medianViewsRatio,
      category,
      videoUrl: hit.videoUrl,
    };
  });

  const risingBreakouts = items
    .filter((i) => i.category === 'rising_breakout')
    .sort((a, b) => b.ageAdjustedScore - a.ageAdjustedScore);

  const evergreenWinners = items
    .filter((i) => i.category === 'evergreen_winner')
    .sort((a, b) => (b.averageViewsRatio ?? 0) - (a.averageViewsRatio ?? 0));

  const topByVph = [...items].sort((a, b) => b.vph - a.vph).slice(0, 20);

  return {
    sampleSize: items.length,
    risingBreakouts,
    evergreenWinners,
    topByVph,
  };
}
