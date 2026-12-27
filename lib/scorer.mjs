/**
 * PulseSense WTP (Willingness-to-Pay) & Forced-Migration Signal Scorer
 * Zero-dependency ES module for Node 22+
 */

export const WTP_PATTERNS = [
  { tag: "forced_migration", weight: 32, re: /\b(shutting down|shutdown|deprecat\w*|sunsetting|end of life|eol|discontinu\w*|migration|killed|turning off)\b/i },
  { tag: "paywall_escape", weight: 28, re: /\b(paywall|price hike|pricing change|per-token|meter\w*|chargeback|subscription fatigue|locked out|5,?000.?block|enforced limit)\b/i },
  { tag: "regulatory_deadline", weight: 26, re: /\b(gdpr|dsar|compliance|deadline|oauth|mandate|audit|feb 2027|jan 2027|regulation|hipaa|soc2)\b/i },
  { tag: "budget_leak", weight: 22, re: /\b(tco|cost trap|burn\w* quota|overcharg\w*|billing|invoice|too expensive|\$\d+\/mo|cheaper alternative|self-host\w*)\b/i },
  { tag: "tooling_gap", weight: 15, re: /\b(alternative to|replace\w*|migrating from|broken api|no official|workaround|cli tool|open.?source)\b/i },
];

export const NOISE_PATTERNS = [
  { penalty: -15, re: /\b(interview questions|100x|viral alpha|giveaway|airdrop|clickbait)\b/i },
];

/**
 * Score a raw outer-world item (HN, Reddit, X, Lobsters, Dev.to, arXiv)
 * for actionable Willingness-to-Pay (WTP) / Forced-Migration demand.
 * @param {object} item
 * @returns {object} enriched item with wtpScore (0..100), wtpTags, and tier
 */
export function scoreSignal(item) {
  const title = String(item?.title ?? "");
  const text = String(item?.text ?? "");
  const combined = `${title} ${text}`;

  let score = 10;
  const tags = [];

  for (const p of WTP_PATTERNS) {
    if (p.re.test(combined)) {
      score += p.weight;
      tags.push(p.tag);
    }
  }
  for (const n of NOISE_PATTERNS) {
    if (n.re.test(combined)) {
      score += n.penalty;
    }
  }

  // Engagement boost (logarithmic, capped at +25 so viral memes don't drown WTP)
  const likes = Math.max(0, Number(item?.likes ?? item?.points ?? 0) || 0);
  const comments = Math.max(0, Number(item?.comments ?? 0) || 0);
  const engBoost = Math.min(25, Math.round(Math.log10(1 + likes + comments * 2) * 7));
  score += engBoost;

  const wtpScore = Math.max(0, Math.min(100, score));
  const tier = wtpScore >= 65 ? "HIGH_WTP" : wtpScore >= 40 ? "MEDIUM_WTP" : "WATCH";

  return {
    ...item,
    wtpScore,
    wtpTags: tags,
    tier,
  };
}

/**
 * Deduplicate items by normalized URL or title prefix and sort by wtpScore desc.
 * @param {Array<object>} items
 * @returns {Array<object>}
 */
export function rankAndDedupe(items) {
  const seen = new Set();
  const out = [];
  for (const raw of items || []) {
    const key = (raw.url || raw.title || "").trim().toLowerCase().replace(/\/+$/, "");
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(scoreSignal(raw));
  }
  out.sort((a, b) => b.wtpScore - a.wtpScore || (b.likes || 0) - (a.likes || 0));
  return out;
}

/**
 * Return exact, schema-verified Monid recipes so agents never guess endpoints or waste budget.
 */
export const MONID_RECIPES = {
  reddit_pain: {
    provider: "sft",
    endpoint: "/free/reddit/search",
    est_cost_usd: 0.0,
    note: "FREE tier (50/hr, 200/day). Best for forced-migration, shutdown, and pricing-anger scans.",
    buildBody: (query, limit = 10) => ({
      query: String(query || '"shutting down" OR "deprecated" OR "alternative"').slice(0, 300),
      sort: "top",
      postedWithin: "this-month",
      limit: Math.max(1, Math.min(25, Number(limit) || 10)),
    }),
  },
  x_pain: {
    provider: "anyapi",
    endpoint: "/twitter.search",
    est_cost_usd: 0.0006,
    note: "armadillo route (97.9% uptime, ~1s median, $0.0006/call). Use Latest + min_faves for clean bounds.",
    buildBody: (query) => ({
      query: `${String(query || '("shutting down" OR "deprecated" OR "paywall") ("API" OR "SaaS")')} min_faves:20 -filter:replies lang:en`,
      queryType: "Latest",
      route: "armadillo",
      pages: 1,
    }),
  },
  hn_top: {
    provider: "litescrape",
    endpoint: "/hackernews/stories",
    est_cost_usd: 0.00015,
    note: "Ultra-cheap ($0.00015/call) ranked HN stories (top/ask/show/best). For keyword search, prefer free HN Algolia API.",
    buildQueryParams: (feed = "ask", limit = 15) => ({
      feed: ["ask", "best", "job", "new", "show", "top"].includes(feed) ? feed : "ask",
      page: 1,
      limit: Math.max(1, Math.min(50, Number(limit) || 15)),
    }),
  },
};
