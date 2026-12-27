import type {
  ChannelDetections,
  SponsorDetection,
  SponsorType,
  TranscriptEvent,
} from '../types.js';
import { emptyDetections } from '../types.js';

const NOISE_DOMAINS = new Set([
  'youtube.com', 'youtu.be', 'm.youtube.com', 'studio.youtube.com', 'music.youtube.com',
  'instagram.com', 'twitter.com', 'x.com', 'tiktok.com', 'facebook.com', 'fb.com',
  'linkedin.com', 'threads.net', 'reddit.com', 'pinterest.com', 'snapchat.com',
  'twitch.tv', 'wikipedia.org', 'google.com', 'docs.google.com', 'drive.google.com',
  'forms.gle', 'maps.google.com', 'play.google.com', 'apple.com', 'podcasts.apple.com',
  'spotify.com', 'open.spotify.com', 'soundcloud.com', 'medium.com', 'github.com',
  'bit.ly', 'tinyurl.com', 't.co', 'ow.ly', 'buff.ly', 'linktr.ee', 'beacons.ai',
  'bio.link', 'campsite.bio', 'allmylinks.com', 'lnk.to', 'shorturl.at', 'cutt.ly',
  'unsplash.com', 'pexels.com', 'giphy.com', 'imdb.com', 'nytimes.com', 'bbc.com',
  'cnn.com', 'forbes.com', 'bloomberg.com', 'techcrunch.com', 'arxiv.org',
  'doi.org', 'gov.uk', 'who.int', 'cdc.gov', 'nasa.gov', 'paypal.me', 'buymeacoffee.com',
  'ko-fi.com', 'venmo.com', 'cash.app',
]);

const COMMUNITY_DOMAINS = ['skool.com', 'discord.gg', 'discord.com', 'circle.so', 'patreon.com', 'mighty.co'];
const NEWSLETTER_DOMAINS = ['beehiiv.com', 'substack.com', 'kit.com', 'convertkit.com', 'mailchimp.com', 'mailerlite.com', 'flodesk.com', 'buttondown.email'];
const COURSE_PRODUCT_DOMAINS = ['gumroad.com', 'stan.store', 'whop.com', 'teachable.com', 'kajabi.com', 'thinkific.com', 'podia.com', 'udemy.com', 'coursera.org', 'shopify.com', 'myshopify.com', 'lemonsqueezy.com', 'spring.com', 'fourthwall.com', 'teespring.com', 'etsy.com'];
const AFFILIATE_DOMAINS = ['amzn.to', 'amazon.com', 'amazon.co.uk', 'amazon.ca', 'amazon.de', 'imp.i', 'partnerstack', 'shareasale.com', 'rstyle.me', 'geni.us', 'howl.me', 'shopmy.us', 'mavely.app.link', 'cj.com', 'tkqlhce.com', 'anrdoezrs.net', 'jdoqocy.com', 'awin1.com', 'bhphotovideo.com'];
const SERVICE_DOMAINS = ['calendly.com', 'cal.com', 'typeform.com', 'tally.so', 'airtable.com', 'acuityscheduling.com'];

const URL_REGEX = /https?:\/\/[^\s<>"{}|\\^`[\]()]+/gi;

function cleanUrl(raw: string): string {
  return raw.replace(/[.,;:!?'"”’]+$/, '');
}

function getHostname(urlStr: string): string | null {
  try {
    const parsed = new URL(urlStr);
    return parsed.hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return null;
  }
}

function isNoiseDomain(domain: string): boolean {
  if (NOISE_DOMAINS.has(domain)) return true;
  for (const noise of NOISE_DOMAINS) {
    if (domain.endsWith(`.${noise}`)) return true;
  }
  return false;
}

function matchesDomainList(domain: string, list: string[]): boolean {
  return list.some((item) => domain === item || domain.endsWith(`.${item}`) || domain.includes(item));
}

function domainToBrandName(domain: string): string {
  const parts = domain.split('.');
  const core = parts.length >= 2 ? parts[parts.length - 2] : parts[0];
  return core
    .replace(/[-_]+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function classifyUrl(urlStr: string, domain: string, contextLine: string): SponsorType | null {
  const ctx = contextLine.toLowerCase();
  const urlLower = urlStr.toLowerCase();

  if (matchesDomainList(domain, COMMUNITY_DOMAINS)) return 'community';
  if (matchesDomainList(domain, NEWSLETTER_DOMAINS)) return 'newsletter';
  if (matchesDomainList(domain, COURSE_PRODUCT_DOMAINS)) {
    if (ctx.includes('course') || ctx.includes('masterclass') || ctx.includes('bootcamp') || ctx.includes('cohort')) {
      return 'course';
    }
    return 'product';
  }
  if (matchesDomainList(domain, AFFILIATE_DOMAINS)) return 'affiliate';
  if (matchesDomainList(domain, SERVICE_DOMAINS)) return 'services';

  // Query string affiliate indicators
  if (/[?&](ref|via|aff|affiliate|tag|partner|fpr|irclickid)=/i.test(urlLower)) {
    return 'affiliate';
  }

  // Contextual classification
  if (/\b(newsletter|weekly email|free digest|email list|free guide|free download|free pdf|cheat sheet)\b/.test(ctx)) {
    return 'newsletter';
  }
  if (/\b(book a call|consulting|coaching|work with (me|us)|my agency|our agency|hire us|discovery call)\b/.test(ctx)) {
    return 'services';
  }
  if (/\b(my course|our course|academy|bootcamp|masterclass|cohort|curriculum)\b/.test(ctx)) {
    return 'course';
  }
  if (/\b(my book|my template|my store|merch|shop my|our software|our tool|my product|templates?)\b/.test(ctx)) {
    return 'product';
  }
  if (/\b(affiliate|commission|my gear|equipment i use|tools i use)\b/.test(ctx)) {
    return 'affiliate';
  }
  if (
    /\b(sponsor|sponsored|brought to you|thanks to|promo code|use code|discount|% off|free trial|sign up at|try |get started|utm_source=youtube|partner)\b/.test(ctx)
  ) {
    return 'sponsored';
  }

  return null;
}

export interface SponsorExtractOptions {
  ownDomains?: string[];
  channelHandle?: string | null;
  channelTitle?: string | null;
}

function normalizeSlug(input: string): string {
  return input.toLowerCase().replace(/^@/, '').replace(/[^a-z0-9]/g, '');
}

function isOwnDomain(domain: string, ownDomainSet: Set<string>, ownSlugs: Set<string>): boolean {
  for (const own of ownDomainSet) {
    if (domain === own || domain.endsWith(`.${own}`)) return true;
  }
  const parts = domain.split('.');
  const core = parts.length >= 2 ? parts[parts.length - 2] : parts[0];
  const coreSlug = normalizeSlug(core);
  if (coreSlug.length >= 5) {
    for (const slug of ownSlugs) {
      if (slug.length >= 5 && (coreSlug === slug || slug.includes(coreSlug) || coreSlug.includes(slug))) {
        return true;
      }
    }
  }
  return false;
}

export function extractSponsorsFromText(
  text: string,
  _channelId: string,
  videoId?: string,
  options: SponsorExtractOptions = {},
): SponsorDetection[] {
  if (!text) return [];

  const ownDomainSet = new Set(
    (options.ownDomains ?? [])
      .map((d) => {
        if (d.startsWith('http')) return getHostname(d);
        return d.toLowerCase().replace(/^www\./, '');
      })
      .filter((d): d is string => typeof d === 'string' && d.length > 0 && !isNoiseDomain(d)),
  );
  const ownSlugs = new Set<string>();
  if (options.channelHandle) ownSlugs.add(normalizeSlug(options.channelHandle));
  if (options.channelTitle) ownSlugs.add(normalizeSlug(options.channelTitle));

  const detections: SponsorDetection[] = [];
  const seen = new Set<string>();
  const lines = text.split(/\r?\n/);

  for (const line of lines) {
    const matches = line.match(URL_REGEX);
    if (!matches) continue;

    for (const raw of matches) {
      const urlStr = cleanUrl(raw);
      const domain = getHostname(urlStr);
      if (!domain || isNoiseDomain(domain)) continue;

      let type = classifyUrl(urlStr, domain, line);
      if (!type) continue;

      // Never mislabel a creator's own website/link as a third-party sponsor
      if (type === 'sponsored' && isOwnDomain(domain, ownDomainSet, ownSlugs)) {
        type = 'product';
      }

      const key = `${domain}::${type}`;
      if (seen.has(key)) continue;
      seen.add(key);

      detections.push({
        brandName: domainToBrandName(domain),
        domain,
        website: `https://${domain}`,
        type,
        evidenceUrl: videoId ? `https://www.youtube.com/watch?v=${videoId}` : urlStr,
        videoId,
      });
    }
  }

  return detections;
}

const SPOKEN_SPONSOR_PATTERNS = [
  /(?:[Tt]his video is )?(?:[Ss]ponsored by|[Bb]rought to you by)\s+([A-Z][A-Za-z0-9&'-]*(?:\.[A-Za-z0-9]+)*(?:\s+[A-Z][A-Za-z0-9&'-]*(?:\.[A-Za-z0-9]+)*){0,2})/,
  /[Tt]hanks? (?:again )?to\s+([A-Z][A-Za-z0-9&'-]*(?:\.[A-Za-z0-9]+)*(?:\s+[A-Z][A-Za-z0-9&'-]*(?:\.[A-Za-z0-9]+)*){0,2})\s+for sponsoring/,
  /[Bb]ig thank you to\s+([A-Z][A-Za-z0-9&'-]*(?:\.[A-Za-z0-9]+)*(?:\s+[A-Z][A-Za-z0-9&'-]*(?:\.[A-Za-z0-9]+)*){0,2})\s+for sponsoring/,
];

const INVALID_SPOKEN_NAMES = new Set([
  'The', 'This', 'That', 'Our', 'My', 'You', 'Your', 'A', 'An', 'Today', 'Video', 'Channel',
]);

export function extractSpokenSponsorsFromTranscript(
  events: TranscriptEvent[],
  _channelId: string,
  videoId: string,
): SponsorDetection[] {
  const detections: SponsorDetection[] = [];
  const seen = new Set<string>();

  for (let i = 0; i < events.length; i++) {
    // Combine sliding 2-event window so brand names split across captions still match
    const firstPart = events[i].text.replace(/\s+/g, ' ').trim();
    const secondPart = (events[i + 1]?.text ?? '').replace(/\s+/g, ' ').trim();
    const windowText = `${firstPart} ${secondPart}`.trim();
    for (const pattern of SPOKEN_SPONSOR_PATTERNS) {
      const match = windowText.match(pattern);
      if (!match) continue;
      const rawBrand = match[1].replace(/[.,;:!?]+$/, '').trim();
      if (!rawBrand || rawBrand.length < 2 || INVALID_SPOKEN_NAMES.has(rawBrand)) continue;

      const domainKey = `spoken:${rawBrand.toLowerCase().replace(/[^a-z0-9]+/g, '')}`;
      if (seen.has(domainKey)) continue;
      seen.add(domainKey);

      const matchIndex = match.index ?? 0;
      const sourceEvent = matchIndex >= firstPart.length && events[i + 1] ? events[i + 1] : events[i];
      const timestampSec = Math.floor(sourceEvent.startMs / 1000);
      detections.push({
        brandName: rawBrand,
        domain: domainKey,
        website: `https://www.youtube.com/watch?v=${videoId}&t=${timestampSec}s`,
        type: 'sponsored',
        evidenceUrl: `https://www.youtube.com/watch?v=${videoId}&t=${timestampSec}s`,
        timestampSec,
        videoId,
      });
    }
  }

  return detections;
}

export function groupDetections(list: SponsorDetection[]): ChannelDetections {
  const grouped = emptyDetections();
  const seen = new Set<string>();

  for (const item of list) {
    const key = `${item.domain}::${item.type}`;
    if (seen.has(key)) continue;
    seen.add(key);
    grouped[item.type].push(item);
  }

  return grouped;
}
