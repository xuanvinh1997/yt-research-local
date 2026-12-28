import type { FormulaStats, OutlierHit } from '../types.js';
import { matchesGlob, mean } from './stats.js';
import { normalizeText } from './text.js';

const CURRENCY_LEADING_RE = /(?:R\$|US\$|CA\$|AU\$|[$€£¥₫₹₩₱])\s*\d[\d,.]*(?:\s*(?:k|m|b|mil|million|billion|thousand)\b)?(?:\s*\/\s*(?:hr|hour|day|week|mo|month|yr|year)\b)?/gi;
const CURRENCY_TRAILING_RE = /\b\d[\d,.]*(?:\s*(?:k|m|b|mil)\b)?\s*(?:€|£|\$|₫|vnd|usd|eur|reais|pesos)\b/gi;

export function extractTitleFormula(title: string): string {
  let f = normalizeText(title).trim();

  // Remove Unicode-aware hashtags without corrupting `#español` -> `ñol`
  f = f.replace(/(?:^|\s+)#[\p{L}\p{M}\p{N}_]+/gu, '');

  // Replace currency amounts (leading R$, $, €, £, ¥, ₫, ₹, ₩, ₱ and trailing €, $, VND, etc.)
  f = f.replace(CURRENCY_LEADING_RE, '[Amount]');
  f = f.replace(CURRENCY_TRAILING_RE, '[Amount]');

  // Replace percentages (supporting comma decimals like 12,5%)
  f = f.replace(/\b\d+(?:[.,]\d+)?%/g, '[Percent]');

  // Replace timeframes ("in 30 days", "7 minutes", "2026")
  f = f.replace(/\b\d+\s*(?:sec(?:ond)?s?|min(?:ute)?s?|hrs?|hours?|days?|weeks?|months?|yrs?|years?|d[ií]as|semanas|meses|a[ñn]os|horas|minutos|dias|anos|ng[àa]y|th[áa]ng|n[ăa]m|ph[úu]t|gi[ờo])\b/gi, '[Timeframe]');
  f = f.replace(/\b(19|20)\d{2}\b/g, '[Year]');

  // Replace remaining standalone numbers without eating trailing whitespace
  f = f.replace(/\b\d[\d,.]*(?:k|m|b|mil)?\b/gi, '[Number]');

  // Replace quoted strings
  f = f.replace(/"[^"]{2,40}"/g, '"[Quote]"');

  // Collapse repeated whitespace
  f = f.replace(/\s+/g, ' ').trim();

  // Normalize common opening archetypes into clean reusable patterns
  const archetypes: Array<[RegExp, string]> = [
    [/^\[Number\]\s+(?:[A-Za-z-]+\s+){0,3}Ways to (.+)/i, '[Number] Ways to [Action]'],
    [/^\[Number\]\s+(.+?)\s+That (?:Will |Actually )?(.+)/i, '[Number] [Items] That [Outcome]'],
    [/^(.+?)\s+Just Changed\s+(.+)/i, '[Entity] Just Changed [Topic]'],
    [/^Master \[Percent\] of (.+?) in \[Timeframe\]/i, 'Master [Percent] of [Topic] in [Timeframe]'],
    [/^Give Me \[Timeframe\] and I'?ll (.+)/i, "Give Me [Timeframe] and I'll [Outcome]"],
    [/^Can I (.+?) in \[Timeframe\]\??/i, 'Can I [Challenge] in [Timeframe]?'],
    [/^If You (.+?),\s*(.+)/i, 'If You [Condition], [Action]'],
    [/^The (.+?) I'?d Start in \[Year\]/i, "The [Topic] I'd Start in [Year]"],
    [/^How I Would Build (.+)/i, 'How I Would Build [Topic]'],
    [/\b(?:Full Course|Full Guide|Tutorial for Beginners)\b/i, '[Topic] Full Course / Tutorial'],
    [/^How I (.+?) in \[Timeframe\]/i, 'How I [Result] in [Timeframe]'],
    [/^How I (.+?) \(.+?\)/i, 'How I [Result] ([Condition])'],
    [/^How I (.+)/i, 'How I [Action/Result]'],
    [/^How to (.+?) in \[Timeframe\]/i, 'How to [Action] in [Timeframe]'],
    [/^How to (.+?) without (.+)/i, 'How to [Action] Without [Pain]'],
    [/^How to (.+)/i, 'How to [Action]'],
    [/^Why (.+?) is (.+)/i, 'Why [Topic] Is [State]'],
    [/^Why (.+?) (?:fail|failed|fails|failing)/i, 'Why [Topic] Failed'],
    [/^Why (.+)/i, 'Why [Claim/Reason]'],
    [/^I tried (.+?) for \[Timeframe\]/i, 'I Tried [Thing] for [Timeframe]'],
    [/^I (?:spent|tested|built|made|quit) (.+)/i, 'I [Action] [Subject]'],
    [/^\[Number\] (.+)/i, '[Number] [Items/Tips]'],
    [/^Every (.+?) explained/i, 'Every [Thing] Explained'],
    [/^The truth about (.+)/i, 'The Truth About [Topic]'],
    [/^Stop (.+)/i, 'Stop [Common Mistake]'],
    [/^Don'?t (.+)/i, "Don't [Mistake]"],
    [/^(.+?) vs\.? (.+)/i, '[Option A] vs [Option B]'],
    [/^What happens when (.+)/i, 'What Happens When [Scenario]'],
    [/^The (.+?) guide to (.+)/i, 'The [Adjective] Guide to [Topic]'],
    [/^This (.+?) will (.+)/i, 'This [Thing] Will [Outcome]'],
  ];

  for (const [regex, template] of archetypes) {
    if (regex.test(f)) return template;
  }

  return f;
}

export function formulaToWildcardPattern(framework: string): string {
  return framework
    .replace(/\[[^\]]+\]/g, '*')
    .replace(/\s+/g, ' ')
    .trim();
}

export function detectClickTriggers(title: string): string[] {
  const triggers: string[] = [];
  const normalized = normalizeText(title);
  const lower = normalized.toLowerCase();

  if (/\b(how|why|what|secret|truth|nobody|hidden|real reason)\b|[?？؟]/i.test(lower)) {
    triggers.push('curiosity_gap');
  }
  if (/\b\d+\b/.test(normalized)) {
    triggers.push('numbers_list');
  }
  if (CURRENCY_LEADING_RE.test(normalized) || CURRENCY_TRAILING_RE.test(normalized)) {
    triggers.push('dollar_amount');
  }
  CURRENCY_LEADING_RE.lastIndex = 0;
  CURRENCY_TRAILING_RE.lastIndex = 0;

  if (/\b\d+\s*(sec|min|hr|hour|day|week|month|yr|year)s?\b/i.test(normalized) || /\b(202\d|overnight|fast|minutes)\b/i.test(lower)) {
    triggers.push('timeframe');
  }
  if (/\b(stop|don't|dont|never|worst|mistake|mistakes|fail|failed|dead|dying|broke|ruin|trap|warning|avoid|scam)\b/i.test(lower)) {
    triggers.push('negativity_warning');
  }
  if (/\b(vs\.?|actually|wrong|lie|lied|myth|overrated|underrated|unpopular|nobody tells|forget)\b/i.test(lower)) {
    triggers.push('contrarian');
  }
  // Strict Unicode-safe personal pronoun check (avoids triggering on Vietnamese "đi", "chỉ", or French "me" / Spanish "me")
  if (/(?<![\p{L}\p{M}])(?:I|my|I'm|I've|I'd|we|our)(?![\p{L}\p{M}])/u.test(normalized) && !/[ăđơưĂĐƠƯ¿¡ñÑãõÃÕ]/.test(normalized)) {
    triggers.push('personal_story');
  }
  if (/\b(from .* to|zero to|beginner to|changed my life|replaced|went from|in \d+ days)\b/i.test(lower)) {
    triggers.push('transformation');
  }
  if (/\b(google|apple|openai|claude|chatgpt|amazon|tesla|elon|buffett|hormozi|mrbeast|netflix|harvard|stanford|billionaire|ceo|expert)\b/i.test(lower)) {
    triggers.push('authority_anchor');
  }

  return triggers;
}

export function matchesWildcardPattern(title: string, pattern: string): boolean {
  if (!pattern || !pattern.includes('*')) {
    return title.toLowerCase().includes(pattern.toLowerCase());
  }
  return matchesGlob(title, pattern);
}

export function aggregateTitleFormulas(
  videos: OutlierHit[],
  options: { minCount?: number; minAvgRatio?: number; size?: number } = {},
): FormulaStats[] {
  const minCount = options.minCount ?? 2;
  const minAvgRatio = options.minAvgRatio ?? 0;
  const size = options.size ?? 15;

  const groups = new Map<string, OutlierHit[]>();
  for (const v of videos) {
    const formula = v.titleFormula || extractTitleFormula(v.title);
    const list = groups.get(formula) ?? [];
    list.push(v);
    groups.set(formula, list);
  }

  const results: FormulaStats[] = [];
  for (const [framework, list] of groups.entries()) {
    if (list.length < minCount) continue;
    const ratios = list
      .map((v) => v.averageViewsRatio)
      .filter((r): r is number => typeof r === 'number' && Number.isFinite(r));
    const avgRatio = ratios.length > 0 ? Number(mean(ratios).toFixed(2)) : 0;
    const maxRatio = ratios.length > 0 ? Number(Math.max(...ratios).toFixed(2)) : 0;

    if (avgRatio < minAvgRatio) continue;

    const triggerCounts = new Map<string, number>();
    for (const v of list) {
      for (const t of detectClickTriggers(v.title)) {
        triggerCounts.set(t, (triggerCounts.get(t) ?? 0) + 1);
      }
    }
    const clickTriggers = [...triggerCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4)
      .map(([t]) => t);

    const sortedExamples = [...list]
      .sort((a, b) => (b.averageViewsRatio ?? 0) - (a.averageViewsRatio ?? 0))
      .slice(0, 5)
      .map((v) => ({
        videoId: v.videoId,
        title: v.title,
        channelHandle: v.channelHandle,
        channelTitle: v.channelTitle,
        views: v.views,
        averageViewsRatio: v.averageViewsRatio,
        publishedAt: v.publishedAt,
        videoUrl: v.videoUrl,
      }));

    results.push({
      framework,
      pattern: formulaToWildcardPattern(framework),
      docCount: list.length,
      avgRatio,
      maxRatio,
      clickTriggers,
      examples: sortedExamples,
    });
  }

  return results
    .sort((a, b) => {
      if (b.avgRatio !== a.avgRatio) return b.avgRatio - a.avgRatio;
      return b.docCount - a.docCount;
    })
    .slice(0, size);
}
