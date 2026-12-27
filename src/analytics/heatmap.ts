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
): RawHeatMarker[] {
  const picked: RawHeatMarker[] = [];
  for (const item of candidates) {
    if (picked.length >= limit) break;
    const tooClose = picked.some((p) => Math.abs(p.startMs - item.startMs) < minSpacingMs);
    if (!tooClose) picked.push(item);
  }
  return picked.sort((a, b) => a.startMs - b.startMs);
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

  // Detect local maxima (keep t=0 if intensity === 1.0, plus interior peaks >= 15s)
  const peakCandidates: RawHeatMarker[] = [];
  for (let i = 0; i < sortedMarkers.length; i++) {
    const cur = sortedMarkers[i];
    const prev = sortedMarkers[i - 1]?.intensity ?? -1;
    const next = sortedMarkers[i + 1]?.intensity ?? -1;
    const isLocalMax = cur.intensity >= prev && cur.intensity >= next;
    if (!isLocalMax) continue;
    if (cur.startMs === 0 && cur.intensity < 0.99) continue;
    if (cur.startMs > 0 && cur.startMs < 15_000) continue;
    peakCandidates.push(cur);
  }
  peakCandidates.sort((a, b) => b.intensity - a.intensity);
  const chosenPeaks = selectSpacedExtrema(peakCandidates, 5, 20_000);

  // Detect local minima in interior (15s .. duration - 20s)
  const totalEndMs =
    durationSeconds !== null
      ? durationSeconds * 1000
      : (sortedMarkers[sortedMarkers.length - 1]?.startMs ?? 0) +
        (sortedMarkers[sortedMarkers.length - 1]?.durationMs ?? 0);

  const valleyCandidates: RawHeatMarker[] = [];
  for (let i = 1; i < sortedMarkers.length - 1; i++) {
    const cur = sortedMarkers[i];
    if (cur.startMs < 15_000 || cur.startMs > totalEndMs - 20_000) continue;
    const prev = sortedMarkers[i - 1].intensity;
    const next = sortedMarkers[i + 1].intensity;
    if (cur.intensity <= prev && cur.intensity <= next) {
      valleyCandidates.push(cur);
    }
  }
  valleyCandidates.sort((a, b) => a.intensity - b.intensity);
  const chosenValleys = selectSpacedExtrema(valleyCandidates, 3, 20_000);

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
