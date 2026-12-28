export type RecencyToken = 'month' | 'trimester' | 'semester' | 'year';

export type SponsorType =
  | 'sponsored'
  | 'affiliate'
  | 'product'
  | 'services'
  | 'newsletter'
  | 'community'
  | 'course';

export interface ExternalLink {
  title: string;
  url: string;
}

export interface SponsorDetection {
  brandName: string;
  domain: string;
  website: string;
  type: SponsorType;
  evidenceUrl?: string;
  timestampSec?: number;
  videoId?: string;
}

export interface ChannelDetections {
  sponsored: SponsorDetection[];
  affiliate: SponsorDetection[];
  product: SponsorDetection[];
  services: SponsorDetection[];
  newsletter: SponsorDetection[];
  community: SponsorDetection[];
  course: SponsorDetection[];
}

export interface ChannelRecord {
  channelId: string;
  handle: string | null;
  title: string;
  description: string | null;
  avatarUrl: string | null;
  subscribers: number | null;
  totalViews: number | null;
  videoCount: number | null;
  joinedDate: string | null;
  country: string | null;
  primaryLanguage: string | null;
  links: ExternalLink[];
  averageViews: number | null;
  medianViews: number | null;
  recentMedianViews: number | null;
  viewsToSubsRatio: number | null;
  variationCoefficient: number | null;
  positiveOutliersCount: number;
  adsenseDetected: boolean | null;
  monetizationChangedAt: string | null;
  isTerminated: boolean;
  isStub?: boolean;
  isFaceless?: boolean | null;
  madeWithAi?: boolean | null;
  detections: ChannelDetections;
  estimatedRpmLow: number | null;
  estimatedRpmHigh: number | null;
  estimatedMonthlyRevenueLow: number | null;
  estimatedMonthlyRevenueHigh: number | null;
  tags: string[];
  firstSeenAt: string;
  lastFetchedAt: string;
}

export interface VideoRecord {
  videoId: string;
  channelId: string;
  title: string;
  description: string | null;
  publishedAt: string | null;
  publishedText: string | null;
  durationSeconds: number | null;
  isShort: boolean;
  views: number | null;
  likes: number | null;
  commentCount: number | null;
  thumbnailUrl: string;
  defaultAudioLanguage: string | null;
  tags: string[];
  averageViewsRatio: number | null;
  medianViewsRatio: number | null;
  zScore: number | null;
  isOutlier: boolean;
  titleFormula: string | null;
  lastFetchedAt: string;
}

export interface SponsorRecord {
  id?: number;
  channelId: string;
  videoId: string | null;
  brandName: string;
  domain: string;
  website: string;
  type: SponsorType;
  evidenceUrl: string | null;
  timestampSec: number | null;
  detectedAt: string;
}

export interface ChannelSnapshot {
  id?: number;
  channelId: string;
  snapshotDate: string;
  subscribers: number | null;
  medianViews: number | null;
  averageViews: number | null;
  adsenseDetected: boolean | null;
  isTerminated: boolean;
}

export interface WatchlistConfig {
  name: string;
  search: {
    query: string;
    language?: string[];
    publishedAtFrom?: RecencyToken;
    maxChannels?: number;
    videosPerChannel?: number;
    excludeNiche?: string[];
  };
  lastRunAt?: string | null;
}

export interface TranscriptEvent {
  startMs: number;
  durationMs: number;
  text: string;
}

export interface CommentItem {
  id: string;
  author: string;
  authorHandle: string | null;
  authorIsChannelOwner: boolean;
  text: string;
  likes: number;
  publishedText: string | null;
  replyCount: number;
}

export interface CommentsFetchResult {
  videoId: string;
  comments: CommentItem[];
  disabled: boolean;
  error?: string;
}

export interface ChannelQueryFilters {
  query?: string;
  language?: string;
  publishedAtFrom?: string;
  joinedDateFrom?: string;
  subscribersFrom?: number;
  subscribersTo?: number;
  averageViewsFrom?: number;
  averageViewsTo?: number;
  medianViewsFrom?: number;
  medianViewsTo?: number;
  avgViewsToSubscribersRatioFrom?: number;
  avgViewsToSubscribersRatioTo?: number;
  revenueMonthlyEstimationFrom?: number;
  monetizationAdsense?: boolean;
  monetizationChanged?: boolean;
  terminated?: boolean;
  faceless?: boolean;
  madeWithAi?: boolean;
  excludeNiche?: string[];
  sortBy?: 'foundAt' | 'subscribers' | 'medianViews' | 'averageViews' | 'viewsToSubs';
  sortOrder?: 'asc' | 'desc';
  size?: number;
  from?: number;
  allowRelaxedFallback?: boolean;
}

export interface OutlierQueryFilters {
  query?: string;
  language?: string;
  channelIds?: string[];
  publishedAtFrom?: string;
  averageViewsRatioFrom?: number;
  averageViewsRatioTo?: number;
  viewCountFrom?: number;
  viewCountTo?: number;
  subscribersFrom?: number;
  subscribersTo?: number;
  durationFrom?: number;
  durationTo?: number;
  isShort?: boolean;
  titlePattern?: string;
  excludeKeyword?: string[];
  sortBy?: 'averageViewsRatio' | 'views' | 'publishedAt' | 'zScore';
  sortOrder?: 'asc' | 'desc';
  size?: number;
  from?: number;
  allowRelaxedFallback?: boolean;
}

export interface SponsorQueryFilters {
  query?: string;
  type?: SponsorType;
  subscribersFrom?: number;
  subscribersTo?: number;
  size?: number;
}

export interface OutlierHit extends VideoRecord {
  channelHandle: string | null;
  channelTitle: string;
  channelSubscribers: number | null;
  channelAverageViews: number | null;
  channelMedianViews: number | null;
  channelAdsenseDetected: boolean | null;
  channelUrl: string;
  videoUrl: string;
}

export interface AggregatedSponsor {
  brandName: string;
  domain: string;
  website: string;
  type: SponsorType;
  channelsCount: number;
  examples: Array<{
    channelId: string;
    handle: string | null;
    title: string;
    subscribers: number | null;
    evidenceUrl: string | null;
    timestampSec: number | null;
  }>;
}

export interface NicheScoreBand {
  score: number;
  band: 'weak' | 'fair' | 'strong';
}

export interface NicheAnalyzerScores {
  marketSize: NicheScoreBand;
  unsaturated: NicheScoreBand;
  profitable: NicheScoreBand;
  scoredCount: number;
  excludedChannels: Array<{
    channelId: string;
    handle: string | null;
    title: string;
    reason: string;
  }>;
}

export interface FormulaStats {
  framework: string;
  pattern: string;
  docCount: number;
  avgRatio: number;
  maxRatio: number;
  clickTriggers: string[];
  examples: Array<{
    videoId: string;
    title: string;
    channelHandle: string | null;
    channelTitle: string;
    views: number | null;
    averageViewsRatio: number | null;
    publishedAt: string | null;
    videoUrl: string;
  }>;
}

export interface IndexStats {
  dbPath: string;
  channelsCount: number;
  videosCount: number;
  shortsCount: number;
  outliersCount: number;
  sponsorsCount: number;
  snapshotsCount: number;
  watchlistCount: number;
  oldestSnapshot: string | null;
  newestFetch: string | null;
}

export function emptyDetections(): ChannelDetections {
  return {
    sponsored: [],
    affiliate: [],
    product: [],
    services: [],
    newsletter: [],
    community: [],
    course: [],
  };
}
