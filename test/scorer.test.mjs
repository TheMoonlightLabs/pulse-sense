import test from "node:test";
import assert from "node:assert/strict";
import { scoreSignal, rankAndDedupe, MONID_RECIPES } from "../lib/scorer.mjs";

test("scoreSignal boosts forced_migration + paywall_escape into HIGH_WTP", () => {
  const res = scoreSignal({
    title: "DeepSeek paywall leaked: per-token metering and 40k char cap",
    text: "Users facing paywall and forced migration to self-hosted alternatives",
    likes: 129,
    comments: 14,
  });
  assert.equal(res.tier, "HIGH_WTP");
  assert.ok(res.wtpScore >= 65, `Expected >=65, got ${res.wtpScore}`);
  assert.ok(res.wtpTags.includes("paywall_escape"));
  assert.ok(res.wtpTags.includes("forced_migration"));
});

test("scoreSignal penalizes clickbait/interview noise", () => {
  const res = scoreSignal({
    title: "100 Java Developer Interview Questions",
    text: "100x viral alpha giveaway",
    likes: 60,
    comments: 2,
  });
  assert.equal(res.tier, "WATCH");
  assert.ok(res.wtpScore < 40, `Expected <40, got ${res.wtpScore}`);
});

test("rankAndDedupe deduplicates by normalized URL and sorts descending", () => {
  const items = [
    { title: "Low signal", url: "https://example.com/a/", likes: 5 },
    { title: "API shutting down Jan 2027", url: "https://example.com/b", likes: 368, comments: 65 },
    { title: "Duplicate URL", url: "https://example.com/b/", likes: 10 },
  ];
  const ranked = rankAndDedupe(items);
  assert.equal(ranked.length, 2);
  assert.equal(ranked[0].url, "https://example.com/b");
  assert.ok(ranked[0].wtpScore > ranked[1].wtpScore);
});

test("MONID_RECIPES builds valid schema-compliant payloads", () => {
  const r = MONID_RECIPES.reddit_pain.buildBody("deprecated API", 99);
  assert.equal(r.limit, 25);
  assert.equal(r.sort, "top");
  const x = MONID_RECIPES.x_pain.buildBody("paywall");
  assert.equal(x.route, "armadillo");
  assert.equal(x.queryType, "Latest");
  const hn = MONID_RECIPES.hn_top.buildQueryParams("invalid_feed", 10);
  assert.equal(hn.feed, "ask");
});
