import type { CommentItem } from '../types.js';
import type { ResearchRepository } from '../db/repository.js';
import { fetchChannelWithVideos, fetchVideoComments } from '../youtube/fetchers.js';

export type CommentCategory = 'question' | 'objection' | 'request';

export interface MinedComment {
  text: string;
  author: string;
  likes: number;
  videoId: string;
  videoTitle: string;
  videoUrl: string;
  category: CommentCategory;
}

export interface NgramPhrase {
  phrase: string;
  count: number;
  totalLikes: number;
  score: number;
}

export interface BatchCommentsReport {
  videosAnalyzed: number;
  videosFailedOrDisabled: number;
  totalCommentsScanned: number;
  keptComments: number;
  creatorRepliesRemoved: number;
  questions: MinedComment[];
  objections: MinedComment[];
  requests: MinedComment[];
  topPhrases: NgramPhrase[];
}

const NGRAM_STOP = new Set([
  'the', 'a', 'an', 'and', 'or', 'but', 'in', 'on', 'at', 'to', 'for', 'of', 'with', 'by',
  'from', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'have', 'has', 'had', 'do',
  'does', 'did', 'will', 'would', 'could', 'should', 'can', 'may', 'might', 'this', 'that',
  'these', 'those', 'it', 'its', 'you', 'your', 'we', 'our', 'they', 'their', 'my', 'me',
  'i', 'he', 'she', 'him', 'her', 'so', 'very', 'just', 'only', 'also', 'than', 'then',
  'now', 'here', 'there', 'about', 'into', 'over', 'after', 'before', 'out', 'up', 'down',
  'not', 'no', 'yes', 'all', 'any', 'more', 'most', 'like', 'know', 'really', 'video',
  'great', 'good', 'thanks', 'thank', 'love', 'awesome', 'amazing', 'bro', 'man', 'guys',
  'don', 'didn', 'doesn', 'isn', 'aren', 'wasn', 'won', 've', 'll', 're', 'im', 'its',
  'và', 'của', 'cho', 'với', 'là', 'các', 'những', 'một', 'này', 'để', 'trong', 'không',
  'có', 'được', 'từ', 'khi', 'rất', 'quá', 'hay', 'cảm', 'ơn', 'anh', 'em', 'bạn', 'mình',
]);

function isSpam(text: string): boolean {
  const lower = text.toLowerCase();
  if (lower.length < 12) return true;
  if (/whatsapp|telegram|crypto\s+mentor|dm\s+me\s+on|earn\s+\$\d+.*daily|click\s+my\s+profile/.test(lower)) {
    return true;
  }
  const urlCount = (text.match(/https?:\/\//gi) ?? []).length;
  if (urlCount >= 2) return true;
  return false;
}

function classifyComment(text: string): CommentCategory | null {
  const lower = text.toLowerCase().trim();
  const padded = ` ${lower} `;

  if (
    /\b(please make|can you make|can you do|could you make|would love a video|part 2|tutorial on|video about|next video|do a video on|make a video)\b|\s(làm video về|hướng dẫn thêm|ra phần|làm thêm về)(?=[\s?!.,]|$)/.test(
      padded,
    )
  ) {
    return 'request';
  }
  if (
    /\b(problem|issue|doesn'?t work|doesnt work|too expensive|scam|hard to|confusing|hate|disagree|wrong|frustrating|struggling|stuck|broke|failed|overrated|wish it)\b|\s(nhưng|quá khó|lỗi|chưa được|tốn tiền|không hiệu quả|vấn đề)(?=[\s?!.,]|$)/.test(
      padded,
    )
  ) {
    return 'objection';
  }
  if (
    /\?/.test(text) ||
    /^(how|why|what|can |does |is |where|which|should |could |would )|\s(làm sao|tại sao|cách nào|cho hỏi)(?=[\s?!.,]|$)/.test(
      padded,
    )
  ) {
    return 'question';
  }
  return null;
}

function extractNgramsFromComments(items: Array<{ text: string; likes: number }>): NgramPhrase[] {
  const map = new Map<string, { count: number; totalLikes: number }>();

  for (const item of items) {
    const words = item.text
      .toLowerCase()
      .replace(/https?:\/\/\S+/g, ' ')
      .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 2);

    const seenInComment = new Set<string>();
    for (let n = 2; n <= 3; n++) {
      for (let i = 0; i <= words.length - n; i++) {
        const slice = words.slice(i, i + n);
        if (slice.every((w) => NGRAM_STOP.has(w))) continue;
        if (NGRAM_STOP.has(slice[0]) || NGRAM_STOP.has(slice[slice.length - 1])) continue;
        const phrase = slice.join(' ');
        if (seenInComment.has(phrase)) continue;
        seenInComment.add(phrase);

        const prev = map.get(phrase) ?? { count: 0, totalLikes: 0 };
        prev.count++;
        prev.totalLikes += item.likes;
        map.set(phrase, prev);
      }
    }
  }

  return [...map.entries()]
    .filter(([, v]) => v.count >= 2)
    .map(([phrase, v]) => ({
      phrase,
      count: v.count,
      totalLikes: v.totalLikes,
      score: Number((v.count * (1 + Math.log10(v.totalLikes + 1))).toFixed(2)),
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 20);
}

export function classifyCommentsAndExtractNgrams(
  entries: Array<{ videoId: string; videoTitle: string; comments: CommentItem[] }>,
): Omit<BatchCommentsReport, 'videosAnalyzed' | 'videosFailedOrDisabled'> {
  let totalCommentsScanned = 0;
  let creatorRepliesRemoved = 0;
  const dedupe = new Set<string>();
  const cleanPool: Array<{ text: string; likes: number }> = [];

  const questions: MinedComment[] = [];
  const objections: MinedComment[] = [];
  const requests: MinedComment[] = [];

  for (const entry of entries) {
    const videoUrl = `https://www.youtube.com/watch?v=${entry.videoId}`;
    for (const c of entry.comments) {
      totalCommentsScanned++;
      if (c.authorIsChannelOwner) {
        creatorRepliesRemoved++;
        continue;
      }
      const normalizedText = c.text.replace(/\s+/g, ' ').trim();
      if (isSpam(normalizedText)) continue;

      const key = `${c.author}::${normalizedText.toLowerCase()}`;
      if (dedupe.has(key)) continue;
      dedupe.add(key);

      cleanPool.push({ text: normalizedText, likes: c.likes });
      const category = classifyComment(normalizedText);
      if (!category) continue;

      const item: MinedComment = {
        text: normalizedText.length > 320 ? `${normalizedText.slice(0, 320)}...` : normalizedText,
        author: c.author,
        likes: c.likes,
        videoId: entry.videoId,
        videoTitle: entry.videoTitle,
        videoUrl,
        category,
      };

      if (category === 'question') questions.push(item);
      else if (category === 'objection') objections.push(item);
      else requests.push(item);
    }
  }

  const byLikes = (a: MinedComment, b: MinedComment) => b.likes - a.likes;
  return {
    totalCommentsScanned,
    keptComments: cleanPool.length,
    creatorRepliesRemoved,
    questions: questions.sort(byLikes).slice(0, 15),
    objections: objections.sort(byLikes).slice(0, 15),
    requests: requests.sort(byLikes).slice(0, 15),
    topPhrases: extractNgramsFromComments(cleanPool),
  };
}

export async function mineCommentsBatch(
  repo: ResearchRepository,
  input: {
    videoIds?: string[];
    channel?: string;
    query?: string;
    maxVideos?: number;
    commentsPerVideo?: number;
  },
): Promise<BatchCommentsReport> {
  const maxVideos = Math.min(Math.max(input.maxVideos ?? 8, 1), 15);
  const perVideo = Math.min(Math.max(input.commentsPerVideo ?? 60, 10), 100);

  const targets: Array<{ videoId: string; videoTitle: string }> = [];
  const seen = new Set<string>();
  const addTarget = (videoId: string, videoTitle: string) => {
    if (!videoId || seen.has(videoId) || targets.length >= maxVideos) return;
    seen.add(videoId);
    targets.push({ videoId, videoTitle });
  };

  if (input.videoIds && input.videoIds.length > 0) {
    for (const id of input.videoIds) {
      const existing = repo.getVideoById(id);
      addTarget(id, existing?.title ?? id);
    }
  } else if (input.channel) {
    const res = await fetchChannelWithVideos(repo, input.channel, { maxVideos: 40 });
    const newest = res.videos.slice(0, Math.ceil(maxVideos / 2));
    const bestByRatio = [...res.videos]
      .sort((a, b) => (b.averageViewsRatio ?? 0) - (a.averageViewsRatio ?? 0))
      .slice(0, maxVideos);
    for (const v of [...bestByRatio, ...newest]) addTarget(v.videoId, v.title);
  } else if (input.query) {
    const hits = repo.queryOutliers({ query: input.query, size: maxVideos * 2 });
    const perChannel = new Map<string, number>();
    for (const h of hits) {
      const count = perChannel.get(h.channelId) ?? 0;
      if (count >= 2) continue;
      perChannel.set(h.channelId, count + 1);
      addTarget(h.videoId, h.title);
    }
  }

  let videosFailedOrDisabled = 0;
  const entries: Array<{ videoId: string; videoTitle: string; comments: CommentItem[] }> = [];

  // Fetch sequentially for polite Innertube pacing
  for (const t of targets) {
    try {
      const res = await fetchVideoComments(t.videoId, perVideo);
      if (res.disabled || res.comments.length === 0) {
        videosFailedOrDisabled++;
        continue;
      }
      entries.push({ videoId: t.videoId, videoTitle: t.videoTitle, comments: res.comments });
    } catch {
      videosFailedOrDisabled++;
    }
  }

  const classified = classifyCommentsAndExtractNgrams(entries);
  return {
    videosAnalyzed: entries.length,
    videosFailedOrDisabled,
    ...classified,
  };
}
