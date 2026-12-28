import type { TranscriptEvent } from '../types.js';
import {
  fetchVideoHeatmapAndChapters,
  fetchVideoTranscript,
  type RawChapter,
  type RawHeatMarker,
} from '../youtube/fetchers.js';
import { mean } from './stats.js';

export interface HeatPeak {
  timestampSec: number;
  url: string;
  intensity: number;
  chapterTitle: string | null;
  transcriptQuote: string | null;
}

export interface ChapterHeatSummary {
  title: string;
  startSec: number;
  endSec: number | null;
  avgIntensity: number | null;
  peakIntensity: number | null;
}

export interface VideoHeatmapAnalysis {
  videoId: string;
  title?: string;
  durationSeconds: number | null;
  hasHeatmap: boolean;
  overallMeanHeat: number | null;
  hookHoldScore: number | null;
  peaks: HeatPeak[];
  valleys: HeatPeak[];
  chapters: ChapterHeatSummary[];
  markerCount: number;
}

function findChapterForMs(ms: number, chapters: RawChapter[]): string | null {
  if (chapters.length === 0) return null;
  let current: string | null = chapters[0].title;
  for (const ch of chapters) {
    if (ch.startMs <= ms) current = ch.title;
    else break;
  }
  return current;
}

function extractTranscriptQuote(
  startMs: number,
  durationMs: number,
  events: TranscriptEvent[],
): string | null {
  if (events.length === 0) return null;
  const winStart = Math.max(0, startMs - 5_000);
  const winEnd = startMs + Math.max(durationMs, 10_000) + 5_000;
  const snippet = events
    .filter((e) => e.startMs >= winStart && e.startMs <= winEnd)
    .map((e) => e.text)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!snippet) return null;
  return snippet.length > 260 ? `${snippet.slice(0, 260)}...` : snippet;
}

function selectSpacedExtrema(
  candidates: RawHeatMarker[],
  limit: number,
  minSpacingMs: number,
  exclude: RawHeatMarker[] = [],
): RawHeatMarker[] {
  const picked: RawHeatMarker[] = [];
  for (const item of candidates) {
    if (picked.length >= limit) break;
    const tooClose = picked.some((p) => Math.abs(p.startMs - item.startMs) < minSpacingMs);
    const overlapsExcluded = exclude.some((ex) => Math.abs(ex.startMs - item.startMs) < minSpacingMs);
    if (!tooClose && !overlapsExcluded) picked.push(item);
  }
  return picked.sort((a, b) => a.startMs - b.startMs);
}

function smoothIntensities(markers: RawHeatMarker[]): number[] {
  if (markers.length < 3) return markers.map((m) => m.intensity);
  return markers.map((m, i) => {
    if (i === 0) return (m.intensity * 2 + markers[1].intensity) / 3;
    if (i === markers.length - 1) return (markers[i - 1].intensity + m.intensity * 2) / 3;
    return (markers[i - 1].intensity + m.intensity * 2 + markers[i + 1].intensity) / 4;
  });
}

function localProminence(smoothed: number[], index: number, direction: 'max' | 'min'): number {
  const val = smoothed[index];
  const radius = Math.min(8, Math.max(3, Math.floor(smoothed.length * 0.08)));
  const start = Math.max(0, index - radius);
  const end = Math.min(smoothed.length - 1, index + radius);
  let leftRef = val;
  let rightRef = val;
  for (let i = start; i < index; i++) {
    leftRef = direction === 'max' ? Math.min(leftRef, smoothed[i]) : Math.max(leftRef, smoothed[i]);
  }
  for (let i = index + 1; i <= end; i++) {
    rightRef = direction === 'max' ? Math.min(rightRef, smoothed[i]) : Math.max(rightRef, smoothed[i]);
  }
  if (direction === 'max') {
    return val - Math.max(leftRef, rightRef);
  }
  return Math.min(leftRef, rightRef) - val;
}

export function analyzeVideoHeatmap(
  videoId: string,
  heatMarkers: RawHeatMarker[],
  chapters: RawChapter[],
  transcriptEvents: TranscriptEvent[] = [],
  durationSeconds: number | null = null,
): VideoHeatmapAnalysis {
  const sortedMarkers = [...heatMarkers].sort((a, b) => a.startMs - b.startMs);
  const sortedChapters = [...chapters].sort((a, b) => a.startMs - b.startMs);

  const chapterSummaries: ChapterHeatSummary[] = sortedChapters.map((ch, idx) => {
    const nextStartMs = sortedChapters[idx + 1]?.startMs ?? (durationSeconds ? durationSeconds * 1000 : Infinity);
    const inRange = sortedMarkers.filter((m) => m.startMs >= ch.startMs && m.startMs < nextStartMs);
    const intensities = inRange.map((m) => m.intensity);
    return {
      title: ch.title,
      startSec: Math.round(ch.startMs / 1000),
      endSec: Number.isFinite(nextStartMs) ? Math.round(nextStartMs / 1000) : null,
      avgIntensity: intensities.length > 0 ? Number(mean(intensities).toFixed(3)) : null,
      peakIntensity: intensities.length > 0 ? Number(Math.max(...intensities).toFixed(3)) : null,
    };
  });

  if (sortedMarkers.length === 0) {
    return {
      videoId,
      durationSeconds,
      hasHeatmap: false,
      overallMeanHeat: null,
      hookHoldScore: null,
      peaks: [],
      valleys: [],
      chapters: chapterSummaries,
      markerCount: 0,
    };
  }

  const overallMean = mean(sortedMarkers.map((m) => m.intensity));
  const hookMarkers = sortedMarkers.filter((m) => m.startMs < 30_000);
  const hookHoldScore =
    hookMarkers.length > 0 && overallMean > 0
      ? Number((mean(hookMarkers.map((m) => m.intensity)) / overallMean).toFixed(2))
      : null;

  const totalEndMs =
    durationSeconds !== null
      ? durationSeconds * 1000
      : (sortedMarkers[sortedMarkers.length - 1]?.startMs ?? 0) +
        (sortedMarkers[sortedMarkers.length - 1]?.durationMs ?? 0);

  // Duration-proportional spacing prevents clustering on long videos
  const minSpacingMs = Math.max(15_000, Math.min(90_000, Math.round(totalEndMs * 0.06)));
  const smoothed = smoothIntensities(sortedMarkers);

  // Strict local maxima on 3-bin smoothed curve with prominence >= 0.08
  const peakCandidates: RawHeatMarker[] = [];
  for (let i = 0; i < sortedMarkers.length; i++) {
    const cur = sortedMarkers[i];
    const sCur = smoothed[i];
    const sPrev = i > 0 ? smoothed[i - 1] : -1;
    const sNext = i < smoothed.length - 1 ? smoothed[i + 1] : -1;
    const isStrictMax = sCur > sPrev && sCur >= sNext && (i === 0 || sCur >= sPrev) && (i === smoothed.length - 1 || sCur > sNext || sCur > sPrev);
    if (!isStrictMax) continue;
    if (cur.startMs === 0 && cur.intensity < 0.99) continue;
    if (cur.startMs > 0 && cur.startMs < 15_000) continue;
    if (cur.startMs > 0 && localProminence(smoothed, i, 'max') < 0.08) continue;
    peakCandidates.push(cur);
  }
  peakCandidates.sort((a, b) => b.intensity - a.intensity);
  const chosenPeaks = selectSpacedExtrema(peakCandidates, 5, minSpacingMs);

  // Strict local minima in interior with prominence >= 0.08, excluding peak neighborhoods
  const valleyCandidates: RawHeatMarker[] = [];
  for (let i = 1; i < sortedMarkers.length - 1; i++) {
    const cur = sortedMarkers[i];
    if (cur.startMs < 15_000 || cur.startMs > totalEndMs - 20_000) continue;
    const sCur = smoothed[i];
    if (!(sCur < smoothed[i - 1] && sCur <= smoothed[i + 1])) continue;
    if (localProminence(smoothed, i, 'min') < 0.08) continue;
    valleyCandidates.push(cur);
  }
  valleyCandidates.sort((a, b) => a.intensity - b.intensity);
  const chosenValleys = selectSpacedExtrema(valleyCandidates, 3, minSpacingMs, chosenPeaks);

  const formatPeak = (m: RawHeatMarker): HeatPeak => {
    const sec = Math.floor(m.startMs / 1000);
    return {
      timestampSec: sec,
      url: `https://www.youtube.com/watch?v=${videoId}&t=${sec}s`,
      intensity: Number(m.intensity.toFixed(3)),
      chapterTitle: findChapterForMs(m.startMs, sortedChapters),
      transcriptQuote: extractTranscriptQuote(m.startMs, m.durationMs, transcriptEvents),
    };
  };

  return {
    videoId,
    durationSeconds,
    hasHeatmap: true,
    overallMeanHeat: Number(overallMean.toFixed(3)),
    hookHoldScore,
    peaks: chosenPeaks.map(formatPeak),
    valleys: chosenValleys.map(formatPeak),
    chapters: chapterSummaries,
    markerCount: sortedMarkers.length,
  };
}

export async function getVideoHeatmapAnalysis(videoIdOrUrl: string): Promise<VideoHeatmapAnalysis> {
  const raw = await fetchVideoHeatmapAndChapters(videoIdOrUrl);
  let transcriptEvents: TranscriptEvent[] = [];
  try {
    const tr = await fetchVideoTranscript(raw.videoId);
    transcriptEvents = tr.events;
  } catch {
    // Heatmap + chapters still return without transcript
  }

  const analysis = analyzeVideoHeatmap(
    raw.videoId,
    raw.heatMarkers,
    raw.chapters,
    transcriptEvents,
    raw.durationSeconds,
  );
  return { ...analysis, title: raw.title };
}
