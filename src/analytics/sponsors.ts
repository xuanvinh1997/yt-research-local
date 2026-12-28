import type {
  ChannelDetections,
  SponsorDetection,
  SponsorType,
  TranscriptEvent,
} from '../types.js';
import { emptyDetections } from '../types.js';
import { normalizeText } from './text.js';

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

// Commonly linked SaaS/reference tools that should NOT be auto-tagged as paid sponsors without explicit promo wording
const REFERENCE_TOOL_DOMAINS = new Set([
  'notion.so', 'notion.site', 'figma.com', 'canva.com', 'linear.app', 'vercel.com',
  'netlify.com', 'supabase.com', 'gitlab.com', 'stackoverflow.com', 'huggingface.co',
  'colab.research.google.com', 'npmjs.com', 'pypi.org', 'docs.python.org', 'developer.mozilla.org',
  'slack.com', 'zoom.us', 'loom.com', 'miro.com', 'obsidian.md', 'trello.com',
]);

const COMMUNITY_DOMAINS = ['skool.com', 'discord.gg', 'discord.com', 'circle.so', 'patreon.com', 'mighty.co'];
const NEWSLETTER_DOMAINS = ['beehiiv.com', 'substack.com', 'kit.com', 'convertkit.com', 'mailchimp.com', 'mailerlite.com', 'flodesk.com', 'buttondown.email'];
const COURSE_PRODUCT_DOMAINS = ['gumroad.com', 'stan.store', 'whop.com', 'teachable.com', 'kajabi.com', 'thinkific.com', 'podia.com', 'udemy.com', 'coursera.org', 'shopify.com', 'myshopify.com', 'lemonsqueezy.com', 'spring.com', 'fourthwall.com', 'teespring.com', 'etsy.com'];
const AFFILIATE_DOMAINS = ['amzn.to', 'amazon.com', 'amazon.co.uk', 'amazon.ca', 'amazon.de', 'amazon.es', 'amazon.com.mx', 'amazon.com.br', 'partnerstack.com', 'shareasale.com', 'rstyle.me', 'geni.us', 'howl.me', 'shopmy.us', 'mavely.app.link', 'cj.com', 'tkqlhce.com', 'anrdoezrs.net', 'jdoqocy.com', 'awin1.com', 'bhphotovideo.com', 'mercadolibre.com', 'mercadolivre.com.br', 'shopee.vn', 'shope.ee'];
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

// Strict exact or subdomain suffix match (never `.includes()`, preventing `cal.com` matching `medical.com` or `kit.com` matching `toolkit.com`)
function matchesDomainList(domain: string, list: string[] | Set<string>): boolean {
  for (const item of list) {
    if (domain === item || domain.endsWith(`.${item}`)) return true;
  }
  return false;
}

function isImpactRedirect(domain: string): boolean {
  return /^imp\.i\d+\.net$/i.test(domain) || domain.endsWith('.pxf.io') || domain.endsWith('.sjv.io');
}

function domainToBrandName(domain: string): string {
  const parts = domain.split('.');
  const core = parts.length >= 2 ? parts[parts.length - 2] : parts[0];
  return core
    .replace(/[-_]+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function classifyUrl(urlStr: string, domain: string, contextLine: string): SponsorType | null {
  const ctx = normalizeText(contextLine).toLowerCase();
  const urlLower = urlStr.toLowerCase();

  if (matchesDomainList(domain, COMMUNITY_DOMAINS)) return 'community';
  if (matchesDomainList(domain, NEWSLETTER_DOMAINS)) return 'newsletter';
  if (matchesDomainList(domain, COURSE_PRODUCT_DOMAINS)) {
    if (/\b(course|masterclass|bootcamp|cohort|curso|khóa học|khoa hoc)\b/.test(ctx)) {
      return 'course';
    }
    return 'product';
  }
  if (matchesDomainList(domain, AFFILIATE_DOMAINS) || isImpactRedirect(domain)) return 'affiliate';
  if (matchesDomainList(domain, SERVICE_DOMAINS)) return 'services';

  // Query string affiliate indicators
  if (/[?&](ref|via|aff|affiliate|tag|partner|fpr|irclickid)=/i.test(urlLower)) {
    return 'affiliate';
  }

  // Contextual classification (explicitly guard reference SaaS tools unless direct sponsor language appears)
  const isRefTool = matchesDomainList(domain, REFERENCE_TOOL_DOMAINS);

  if (/\b(newsletter|weekly email|free digest|email list|free guide|free download|free pdf|cheat sheet|boletín|bản tin)\b/.test(ctx)) {
    return 'newsletter';
  }
  if (/\b(book a call|consulting|coaching|work with (me|us)|my agency|our agency|hire us|discovery call|agendar|consultoría|consultoria)\b/.test(ctx)) {
    return 'services';
  }
  if (/\b(my course|our course|academy|bootcamp|masterclass|cohort|curriculum|mi curso|meu curso)\b/.test(ctx)) {
    return 'course';
  }
  if (/\b(my book|my template|my store|merch|shop my|our software|our tool|my product|templates?)\b/.test(ctx)) {
    return 'product';
  }
  if (/\b(affiliate|commission|my gear|equipment i use|tools i use|afiliado)\b/.test(ctx)) {
    return 'affiliate';
  }

  const strongSponsorCtx = /\b(sponsored by|brought to you by|thanks to|promo code|use code|discount code|código de descuento|cupom|mã giảm giá)\b/.test(ctx);
  if (isRefTool) {
    return strongSponsorCtx ? 'sponsored' : null;
  }

  if (
    strongSponsorCtx ||
    /\b(sponsor|sponsored|brought to you|% off|free trial|sign up at|try |get started|utm_source=youtube|patrocinado|tài trợ)\b/.test(ctx)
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

// Exact domain or exact slug equality (no bidirectional substring collision)
function isOwnDomain(domain: string, ownDomainSet: Set<string>, ownSlugs: Set<string>): boolean {
  for (const own of ownDomainSet) {
    if (domain === own || domain.endsWith(`.${own}`)) return true;
  }
  const parts = domain.split('.');
  const core = parts.length >= 2 ? parts[parts.length - 2] : parts[0];
  const coreSlug = normalizeSlug(core);
  if (coreSlug.length >= 5 && ownSlugs.has(coreSlug)) {
    return true;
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

const BRAND_CAPTURE = `([\\p{L}\\p{N}][\\p{L}\\p{N}&'-]*(?:\\.[A-Za-z0-9]+)*(?:\\s+[\\p{L}\\p{N}][\\p{L}\\p{N}&'-]*(?:\\.[A-Za-z0-9]+)*){0,2})`;

// Supports English (including lowercase ASR), Spanish, Portuguese, Vietnamese, French, German
const SPOKEN_SPONSOR_PATTERNS = [
  new RegExp(`(?:this video is )?(?:sponsored by|brought to you by)\\s+${BRAND_CAPTURE}`, 'iu'),
  new RegExp(`thanks? (?:again )?to\\s+${BRAND_CAPTURE}\\s+for sponsoring`, 'iu'),
  new RegExp(`big thank you to\\s+${BRAND_CAPTURE}\\s+for sponsoring`, 'iu'),
  new RegExp(`(?:este v[ií]deo (?:est[áa]|es|é) )?(?:patrocinado por|gracias a|ofrecido por)\\s+${BRAND_CAPTURE}`, 'iu'),
  new RegExp(`video n[àa]y (?:được |duoc )?t[àa]i tr[ợo] b[ởo]i\\s+${BRAND_CAPTURE}`, 'iu'),
  new RegExp(`(?:cette vid[ée]o est )?(?:sponsoris[ée]e? par)\\s+${BRAND_CAPTURE}`, 'iu'),
  new RegExp(`(?:dieses video wird )?(?:gesponsert von|unterst[üu]tzt von)\\s+${BRAND_CAPTURE}`, 'iu'),
];

const NEGATION_BEFORE_RE = /\b(not|never|no|isn't|isnt|wasn't|wasnt|aren't|não|nao|nunca|không|khong|pas|nicht)\s+(?:this video is\s+|este v[ií]deo\s+|é\s+|es\s+|được\s+|duoc\s+)?$/iu;

const INVALID_SPOKEN_NAMES = new Set([
  'the', 'this', 'that', 'our', 'my', 'you', 'your', 'a', 'an', 'today', 'video',
  'channel', 'me', 'us', 'him', 'her', 'them', 'it', 'anyone', 'nobody', 'someone',
  'el', 'la', 'los', 'las', 'un', 'una', 'este', 'esta', 'meu', 'minha', 'seu',
  'um', 'uma', 'o', 'de', 'một', 'này', 'le', 'les', 'des', 'ein', 'eine', 'der', 'die', 'das',
]);

function normalizeSpokenBrand(raw: string): string {
  // Trim trailing filler words that ASR often attaches
  const cleaned = raw
    .replace(/[.,;:!?]+$/, '')
    .replace(/\s+(?:for|to|and|today|use|go|click|check|link|para|por|que|cho|của|pour|für)$/i, '')
    .trim();
  return cleaned;
}

export function extractSpokenSponsorsFromTranscript(
  events: TranscriptEvent[],
  _channelId: string,
  videoId: string,
): SponsorDetection[] {
  const detections: SponsorDetection[] = [];
  const seen = new Set<string>();

  for (let i = 0; i < events.length; i++) {
    const firstPart = normalizeText(events[i].text).replace(/\s+/g, ' ').trim();
    const secondPart = normalizeText(events[i + 1]?.text ?? '').replace(/\s+/g, ' ').trim();
    const windowText = `${firstPart} ${secondPart}`.trim();

    for (const pattern of SPOKEN_SPONSOR_PATTERNS) {
      const match = windowText.match(pattern);
      if (!match) continue;

      const matchIndex = match.index ?? 0;
      const before = windowText.slice(Math.max(0, matchIndex - 24), matchIndex);
      if (NEGATION_BEFORE_RE.test(before)) continue;

      const rawBrand = normalizeSpokenBrand(match[1]);
      if (!rawBrand || rawBrand.length < 2) continue;
      const firstWord = rawBrand.split(/\s+/)[0].toLowerCase();
      if (INVALID_SPOKEN_NAMES.has(rawBrand.toLowerCase()) || INVALID_SPOKEN_NAMES.has(firstWord)) {
        continue;
      }

      const domainKey = `spoken:${rawBrand.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')}`;
      if (!domainKey || domainKey === 'spoken:' || seen.has(domainKey)) continue;
      seen.add(domainKey);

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
