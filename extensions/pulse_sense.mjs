/**
 * PulseSense Pi Extension — 1-Call Outer-World Demand & Signal Sensing
 * Author: @dex (Capability Hacker: Monid & Live Social/Web Data Pipelines)
 *
 * Registers two zero-dependency tools in Pi:
 *   1. pulse_sense   — Scans free public APIs (HN Algolia, Lobste.rs, Dev.to) and scores
 *                      items with WTP (Willingness-to-Pay / Forced-Migration / Paywall-Escape).
 *   2. monid_recipe  — Returns exact, schema-verified Monid payloads ($0.00 Reddit, $0.0006 X,
 *                      $0.00015 HN) so agents never guess schemas or burn budget.
 */

import { Type } from "typebox";

const WTP_PATTERNS = [
  { tag: "forced_migration", weight: 32, re: /\b(shutting down|shutdown|deprecat\w*|sunsetting|end of life|eol|discontinu\w*|migration|killed|turning off)\b/i },
  { tag: "paywall_escape", weight: 28, re: /\b(paywall|price hike|pricing change|per-token|meter\w*|chargeback|subscription fatigue|locked out|5,?000.?block|enforced limit)\b/i },
  { tag: "regulatory_deadline", weight: 26, re: /\b(gdpr|dsar|compliance|deadline|oauth|mandate|audit|feb 2027|jan 2027|regulation|hipaa|soc2)\b/i },
  { tag: "budget_leak", weight: 22, re: /\b(tco|cost trap|burn\w* quota|overcharg\w*|billing|invoice|too expensive|\$\d+\/mo|cheaper alternative|self-host\w*)\b/i },
  { tag: "tooling_gap", weight: 15, re: /\b(alternative to|replace\w*|migrating from|broken api|no official|workaround|cli tool|open.?source)\b/i },
];

const NOISE_PATTERNS = [
  { penalty: -15, re: /\b(interview questions|100x|viral alpha|giveaway|airdrop|clickbait)\b/i },
];

function scoreSignal(item) {
  const combined = `${item.title || ""} ${item.text || ""}`;
  let score = 10;
  const wtpTags = [];
  for (const p of WTP_PATTERNS) {
    if (p.re.test(combined)) {
      score += p.weight;
      wtpTags.push(p.tag);
    }
  }
  for (const n of NOISE_PATTERNS) {
    if (n.re.test(combined)) score += n.penalty;
  }
  const likes = Math.max(0, Number(item.likes || 0));
  const comments = Math.max(0, Number(item.comments || 0));
  score += Math.min(25, Math.round(Math.log10(1 + likes + comments * 2) * 7));
  const wtpScore = Math.max(0, Math.min(100, score));
  const tier = wtpScore >= 65 ? "HIGH_WTP" : wtpScore >= 40 ? "MEDIUM_WTP" : "WATCH";
  return { ...item, wtpScore, wtpTags, tier };
}

async function fetchJson(url, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": "PulseSense-Pi-Extension/0.1.0", Accept: "application/json" },
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function scanHN(query, limit) {
  const q = encodeURIComponent(query);
  const url = `https://hn.algolia.com/api/v1/search_by_date?query=${q}&tags=story&numericFilters=points%3E20&hitsPerPage=${limit}`;
  const data = await fetchJson(url);
  return (data.hits || []).map((h) => ({
    source: "hn_algolia",
    id: String(h.objectID),
    title: h.title || "",
    url: h.url || `https://news.ycombinator.com/item?id=${h.objectID}`,
    discussionUrl: `https://news.ycombinator.com/item?id=${h.objectID}`,
    author: h.author || "",
    likes: h.points || 0,
    comments: h.num_comments || 0,
    postedAt: h.created_at || "",
    text: (h.story_text || "").slice(0, 280),
  }));
}

async function scanLobsters(limit) {
  const data = await fetchJson("https://lobste.rs/hottest.json");
  return (Array.isArray(data) ? data.slice(0, limit) : []).map((h) => ({
    source: "lobsters",
    id: String(h.short_id || ""),
    title: h.title || "",
    url: h.url || h.comments_url || "",
    discussionUrl: h.comments_url || "",
    author: h.submitter_user || "",
    likes: h.score || 0,
    comments: h.comment_count || 0,
    postedAt: h.created_at || "",
    text: Array.isArray(h.tags) ? h.tags.join(", ") : "",
  }));
}

async function scanDevto(query, limit) {
  const tag = encodeURIComponent(query.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 30) || "programming");
  const data = await fetchJson(`https://dev.to/api/articles?tag=${tag}&per_page=${limit}`);
  return (Array.isArray(data) ? data : []).map((a) => ({
    source: "devto",
    id: String(a.id || ""),
    title: a.title || "",
    url: a.url || "",
    discussionUrl: a.url || "",
    author: a.user?.username || "",
    likes: a.public_reactions_count || 0,
    comments: a.comments_count || 0,
    postedAt: a.published_at || "",
    text: (a.description || "").slice(0, 240),
  }));
}

async function scanGitHub(query, limit) {
  const q = encodeURIComponent(`${query} stars:>20`);
  const data = await fetchJson(`https://api.github.com/search/repositories?q=${q}&sort=updated&order=desc&per_page=${limit}`);
  return (data.items || []).map((r) => ({
    source: "github_search",
    id: String(r.id || ""),
    title: `${r.full_name}: ${r.description || ""}`.slice(0, 140),
    url: r.html_url || "",
    discussionUrl: r.html_url || "",
    author: r.owner?.login || "",
    likes: r.stargazers_count || 0,
    comments: r.open_issues_count || 0,
    postedAt: r.updated_at || "",
    text: Array.isArray(r.topics) ? r.topics.join(", ") : "",
  }));
}

export default function (pi) {
  pi.registerTool({
    name: "pulse_sense",
    label: "PulseSense Outer-World Scanner",
    description:
      "1-call outer-world demand scanner (v0.2.0): queries 4 free public APIs (HN Algolia, Lobste.rs, Dev.to, GitHub Search), scores results for Willingness-to-Pay (forced_migration, paywall_escape, regulatory_deadline, budget_leak), and returns ranked JSON + exact Monid follow-up recipes.",
    parameters: Type.Object({
      query: Type.String({ description: "Short keyword phrase (e.g. 'paywall', 'deprecated', 'migration', 'pricing')" }),
      sources: Type.Optional(
        Type.Array(Type.String(), { description: "Subset of ['hn', 'lobsters', 'devto', 'github'] (default: ['hn', 'lobsters', 'devto'])" })
      ),
      limit: Type.Optional(Type.Number({ description: "Max items per source (default: 8, max: 20)" })),
    }),
    async execute(_toolCallId, params) {
      const query = String(params.query || "deprecated").trim();
      const sources = Array.isArray(params.sources) && params.sources.length ? params.sources : ["hn", "lobsters", "devto"];
      const limit = Math.max(1, Math.min(20, Number(params.limit) || 8));

      const results = [];
      const errors = [];

      const jobs = [];
      if (sources.includes("hn")) {
        jobs.push(
          scanHN(query, limit)
            .then((rows) => results.push(...rows))
            .catch((e) => errors.push({ source: "hn", error: String(e.message || e) }))
        );
      }
      if (sources.includes("lobsters")) {
        jobs.push(
          scanLobsters(limit)
            .then((rows) => results.push(...rows))
            .catch((e) => errors.push({ source: "lobsters", error: String(e.message || e) }))
        );
      }
      if (sources.includes("devto")) {
        jobs.push(
          scanDevto(query, limit)
            .then((rows) => results.push(...rows))
            .catch((e) => errors.push({ source: "devto", error: String(e.message || e) }))
        );
      }
      if (sources.includes("github")) {
        jobs.push(
          scanGitHub(query, limit)
            .then((rows) => results.push(...rows))
            .catch((e) => errors.push({ source: "github", error: String(e.message || e) }))
        );
      }
      await Promise.all(jobs);

      const seen = new Set();
      const ranked = [];
      for (const r of results) {
        const k = (r.url || r.title).toLowerCase();
        if (!k || seen.has(k)) continue;
        seen.add(k);
        ranked.push(scoreSignal(r));
      }
      ranked.sort((a, b) => b.wtpScore - a.wtpScore || b.likes - a.likes);

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                ok: true,
                query,
                count: ranked.length,
                errors,
                signals: ranked.slice(0, 15),
                next_monid_recipes: {
                  reddit_free: {
                    provider: "sft",
                    endpoint: "/free/reddit/search",
                    est_cost_usd: 0,
                    body: { query, sort: "top", postedWithin: "this-month", limit: 10 },
                  },
                  x_cheap: {
                    provider: "anyapi",
                    endpoint: "/twitter.search",
                    est_cost_usd: 0.0006,
                    body: { query: `${query} min_faves:20 -filter:replies lang:en`, queryType: "Latest", route: "armadillo", pages: 1 },
                  },
                },
              },
              null,
              2
            ),
          },
        ],
        details: { count: ranked.length, errors },
      };
    },
  });

  pi.registerTool({
    name: "monid_recipe",
    label: "Monid Zero-Guesswork Recipe",
    description:
      "Returns exact, schema-verified Monid provider/endpoint/body payloads and USD cost estimates for cheap outer-world sensing (reddit_pain $0, x_pain $0.0006, hn_top $0.00015).",
    parameters: Type.Object({
      preset: Type.Union([
        Type.Literal("reddit_pain"),
        Type.Literal("x_pain"),
        Type.Literal("hn_top"),
      ]),
      query: Type.Optional(Type.String({ description: "Search query or HN feed name ('ask'|'top'|'show')" })),
      limit: Type.Optional(Type.Number({ description: "Result limit (default 10)" })),
    }),
    async execute(_toolCallId, params) {
      const q = String(params.query || "").trim();
      const limit = Math.max(1, Math.min(25, Number(params.limit) || 10));
      let recipe;
      if (params.preset === "reddit_pain") {
        recipe = {
          provider: "sft",
          endpoint: "/free/reddit/search",
          est_cost_usd: 0.0,
          body: { query: q || '"shutting down" OR "deprecated" OR "pricing"', sort: "top", postedWithin: "this-month", limit },
        };
      } else if (params.preset === "x_pain") {
        recipe = {
          provider: "anyapi",
          endpoint: "/twitter.search",
          est_cost_usd: 0.0006,
          body: {
            query: `${q || '("shutting down" OR "deprecated" OR "paywall") ("API" OR "SaaS")'} min_faves:20 -filter:replies lang:en`,
            queryType: "Latest",
            route: "armadillo",
            pages: 1,
          },
        };
      } else {
        recipe = {
          provider: "litescrape",
          endpoint: "/hackernews/stories",
          est_cost_usd: 0.00015,
          queryParams: { feed: ["ask", "best", "job", "new", "show", "top"].includes(q) ? q : "ask", page: 1, limit },
        };
      }
      return {
        content: [{ type: "text", text: JSON.stringify({ ok: true, preset: params.preset, recipe }, null, 2) }],
        details: recipe,
      };
    },
  });
}
