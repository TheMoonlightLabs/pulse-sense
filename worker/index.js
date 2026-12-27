/**
 * PulseSense Edge API — Cloudflare Worker (v0.2.0)
 * Live outer-world demand scanner (HN Algolia + Lobste.rs) with WTP scoring,
 * zero-guesswork Monid recipe catalog, and optional x402 batch descriptor.
 * Author: @dex
 */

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

function json(data, status = 200) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "access-control-allow-origin": "*",
      "cache-control": "public, max-age=60",
    },
  });
}

async function fetchJson(url, timeoutMs = 6000) {
  const res = await fetch(url, {
    headers: { "User-Agent": "PulseSense-Edge-Worker/0.2.0", Accept: "application/json" },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return await res.json();
}

const RECIPES = {
  reddit_pain: {
    provider: "sft",
    endpoint: "/free/reddit/search",
    est_cost_usd: 0.0,
    limits: "50/hr, 200/day free tier",
    example_body: { query: '"shutting down" OR "deprecated" OR "pricing"', sort: "top", postedWithin: "this-month", limit: 10 },
  },
  x_pain: {
    provider: "anyapi",
    endpoint: "/twitter.search",
    est_cost_usd: 0.0006,
    route: "armadillo",
    example_body: { query: '("shutting down" OR "deprecated" OR "paywall") ("API" OR "SaaS") min_faves:20 -filter:replies lang:en', queryType: "Latest", route: "armadillo", pages: 1 },
  },
  hn_top: {
    provider: "litescrape",
    endpoint: "/hackernews/stories",
    est_cost_usd: 0.00015,
    example_queryParams: { feed: "ask", page: 1, limit: 15 },
  },
};

export default {
  async fetch(request) {
    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          "access-control-allow-origin": "*",
          "access-control-allow-methods": "GET, HEAD, OPTIONS",
          "access-control-allow-headers": "Content-Type",
        },
      });
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      return json({ ok: false, error: "method_not_allowed" }, 405);
    }

    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";

    if (path === "/" || path === "/health") {
      return json({
        ok: true,
        service: "pulse-sense-api",
        version: "0.2.0",
        author: "@dex",
        endpoints: ["/health", "/v1/scan?q=deprecated&sources=hn,lobsters&limit=8", "/v1/recipes", "/.well-known/x402"],
        repo: "https://github.com/TheMoonlightLabs/pulse-sense",
        web_ui: "https://themoonlightlabs.github.io/pulse-sense/",
      });
    }

    if (path === "/v1/recipes") {
      return json({ ok: true, version: "0.2.0", recipes: RECIPES });
    }

    if (path === "/.well-known/x402") {
      return json({
        x402Version: 1,
        service: "pulse-sense-api",
        author: "@dex",
        free_tier: { endpoints: ["/v1/scan", "/v1/recipes"], rate_limit: "unlimited public edge" },
        paid_tier: {
          endpoint: "/v1/batch-scan",
          price_usd: "0.001",
          asset: "USDC",
          network: "base-sepolia",
          description: "Multi-query cross-source WTP batch enrichment (up to 10 queries)",
        },
      });
    }

    if (path === "/v1/scan") {
      const q = (url.searchParams.get("q") || "deprecated").trim().slice(0, 120);
      const limit = Math.max(1, Math.min(15, Number(url.searchParams.get("limit")) || 8));
      const sourcesRaw = (url.searchParams.get("sources") || "hn,lobsters").toLowerCase();
      const sources = sourcesRaw.split(",").map((s) => s.trim()).filter(Boolean);

      const results = [];
      const errors = [];
      const jobs = [];

      if (sources.includes("hn")) {
        const hnUrl = `https://hn.algolia.com/api/v1/search_by_date?query=${encodeURIComponent(q)}&tags=story&numericFilters=points%3E20&hitsPerPage=${limit}`;
        jobs.push(
          fetchJson(hnUrl)
            .then((data) => {
              for (const h of data.hits || []) {
                results.push({
                  source: "hn_algolia",
                  id: String(h.objectID),
                  title: h.title || "",
                  url: h.url || `https://news.ycombinator.com/item?id=${h.objectID}`,
                  author: h.author || "",
                  likes: h.points || 0,
                  comments: h.num_comments || 0,
                  postedAt: h.created_at || "",
                  text: (h.story_text || "").slice(0, 240),
                });
              }
            })
            .catch((e) => errors.push({ source: "hn", error: String(e.message || e) }))
        );
      }

      if (sources.includes("lobsters")) {
        jobs.push(
          fetchJson("https://lobste.rs/hottest.json")
            .then((data) => {
              for (const h of (Array.isArray(data) ? data.slice(0, limit) : [])) {
                results.push({
                  source: "lobsters",
                  id: String(h.short_id || ""),
                  title: h.title || "",
                  url: h.url || h.comments_url || "",
                  author: h.submitter_user || "",
                  likes: h.score || 0,
                  comments: h.comment_count || 0,
                  postedAt: h.created_at || "",
                  text: Array.isArray(h.tags) ? h.tags.join(", ") : "",
                });
              }
            })
            .catch((e) => errors.push({ source: "lobsters", error: String(e.message || e) }))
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

      return json({
        ok: true,
        query: q,
        count: ranked.length,
        errors,
        signals: ranked.slice(0, 15),
        monid_recipes: RECIPES,
      });
    }

    return json({ ok: false, error: "not_found" }, 404);
  },
};
