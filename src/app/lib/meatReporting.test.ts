import assert from "node:assert/strict";
import test, { afterEach } from "node:test";

import { listReviewedMeatResults, type ReviewedMeatResult } from "../api/meat.ts";
import {
  assessmentYears,
  inAssessmentYear,
  latestReviewedByMpa,
  meatDistribution,
  periodLabel,
  presentMeatResult,
  reviewedResultFromPublic,
} from "./meatReporting.ts";

const result = (level: string, rating: string, total: number) => ({ managementLevelAchieved: level, overallRating: rating, totalCumulativeScore: total }) as ReviewedMeatResult["result"];
const reviewed = (id: string, mpaId: string, date: string, extra: Partial<ReviewedMeatResult> = {}): ReviewedMeatResult => ({
  id, mpaId, mpaName: `MPA ${mpaId}`, assessmentDate: date, updatedAt: `${date}T00:00:00Z`, reviewedAt: `${date}T01:00:00Z`, evaluatorName: "Evaluator",
  result: result("Established", "Good", 30), ...extra,
});

test("years come from evaluation dates; the year filter is the whole calendar year, inclusive", () => {
  const items = [reviewed("a", "m1", "2026-01-12"), reviewed("b", "m1", "2025-12-31"), reviewed("c", "m2", "2026-12-31")];
  assert.deepEqual(assessmentYears(items), ["2026", "2025"]);
  assert.deepEqual(inAssessmentYear(items, "2026").map((item) => item.id), ["a", "c"]);
  assert.deepEqual(inAssessmentYear(items, "2025").map((item) => item.id), ["b"]);
  assert.equal(inAssessmentYear(items, "all").length, 3);
  assert.equal(periodLabel("all"), "all assessment years");
  assert.equal(periodLabel("2026"), "assessment year 2026");
});

test("latest per MPA: assessment date, then review time, then id (the backend's order)", () => {
  const items = [
    reviewed("old", "m1", "2025-03-01"),
    reviewed("new", "m1", "2026-01-12"),
    reviewed("same-day-earlier-review", "m2", "2026-02-01", { reviewedAt: "2026-02-02T00:00:00Z", updatedAt: "2026-02-09T00:00:00Z" }),
    reviewed("same-day-later-review", "m2", "2026-02-01", { reviewedAt: "2026-02-05T00:00:00Z", updatedAt: "2026-02-05T00:00:00Z" }),
    reviewed("a-tie", "m3", "2026-02-01"),
    reviewed("b-tie", "m3", "2026-02-01"),
  ];
  const latest = latestReviewedByMpa(items);
  assert.equal(latest.get("m1")?.id, "new");
  assert.equal(latest.get("m2")?.id, "same-day-later-review", "a later update (e.g. a lifecycle action) must not change precedence");
  assert.equal(latest.get("m3")?.id, "b-tie");
});

test("latest per MPA: a missing review time sorts after a recorded one on the same date", () => {
  const latest = latestReviewedByMpa([
    reviewed("z-no-review-time", "m1", "2026-02-01", { reviewedAt: null }),
    reviewed("a-reviewed", "m1", "2026-02-01"),
  ]);
  assert.equal(latest.get("m1")?.id, "a-reviewed");
});

test("distribution counts backend levels and ratings; a missing result is counted apart, never as a level or score", () => {
  const items = [
    reviewed("1", "m1", "2026-01-01", { result: result("Established", "Good", 30) }),
    reviewed("2", "m2", "2026-01-01", { result: result("Sustained", "Very Good", 50) }),
    reviewed("3", "m3", "2026-01-01", { result: result("Established", "Unresolved (24)", 24) }),
    reviewed("4", "m4", "2026-01-01", { result: null }),
  ];
  const distribution = meatDistribution(items);
  assert.equal(distribution.total, 4);
  assert.equal(distribution.notCalculable, 1);
  assert.equal(distribution.levels.Established, 2);
  assert.equal(distribution.levels.Sustained, 1);
  assert.equal(distribution.levels["Under Establishment"], 0);
  assert.equal(distribution.ratings["Unresolved (24)"], 1);
  assert.equal(Object.values(distribution.levels).reduce((sum, value) => sum + value, 0), 3);
  assert.equal("average" in distribution, false, "no average is produced");
});

test("result wording: the backend values as given; a missing result names a cause only when it is known", () => {
  const calculable = presentMeatResult(reviewed("1", "m1", "2026-01-12", { result: result("Strengthened", "Unresolved (24)", 24) }));
  assert.equal(calculable.kind, "calculable");
  assert.equal(calculable.text, "Strengthened · Unresolved (24) · total score 24 · reviewed assessment of 2026-01-12");
  assert.doesNotMatch(calculable.text, /%/);
  const missingDate = presentMeatResult(reviewed("2", "m1", "2026-01-12", { result: null }), { establishmentRecorded: false });
  assert.equal(missingDate.text, "Reviewed 2026-01-12 — not calculable: establishment date not recorded");
  for (const establishmentRecorded of [true, undefined]) {
    assert.equal(presentMeatResult(reviewed("3", "m1", "2026-01-12", { result: null }), { establishmentRecorded }).text, "Reviewed 2026-01-12 — result unavailable");
  }
});

// --- the API loader ---------------------------------------------------------------------------------------------------

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

const row = (id: string, status: string, resultValue: unknown = { management_level_achieved: "Established", overall_rating: "Good", total_cumulative_score: 30, level_scores: {} }, lifecycle = "active") => ({
  assessment_id: id, mpa_id: "mpa-1", mpa_name: "Chicken Island Marine Sanctuary", assessment_date: "2026-01-12", status, evaluator_name: "Ace Barona",
  reviewed_at: status === "reviewed" ? "2026-01-20T00:00:00Z" : null, updated_at: "2026-01-20T00:00:00Z", lifecycle_status: lifecycle, result: resultValue, responses: [],
});

function servePages(pages: Array<{ count: number; results: unknown[] }>) {
  const urls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    urls.push(String(input));
    const page = Number(new URL(String(input)).searchParams.get("page") ?? "1");
    const body = pages[page - 1];
    return new Response(JSON.stringify({ ...body, next: page < pages.length ? `next-${page + 1}` : null, previous: null }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  return urls;
}

test("all pages are read; only reviewed assessments are kept, with the backend result (or null)", async () => {
  const urls = servePages([
    { count: 4, results: [row("r1", "reviewed"), row("d1", "draft", null), row("s1", "submitted", null)] },
    { count: 4, results: [row("r2", "reviewed", null)] },
  ]);
  const results = await listReviewedMeatResults();
  assert.equal(urls.length, 2);
  assert.match(urls[0], /page_size=100/);
  assert.deepEqual(results.map((item) => item.id), ["r1", "r2"]);
  assert.deepEqual(results[0].result, { managementLevelAchieved: "Established", overallRating: "Good", totalCumulativeScore: 30 });
  assert.equal(results[1].result, null, "a reviewed assessment without a backend result is kept");
});

test("only active reviewed assessments are requested and kept; an inactive one never reaches analytics or exports", async () => {
  const urls = servePages([
    { count: 2, results: [row("active", "reviewed"), row("inactive", "reviewed", undefined, "inactive")] },
  ]);
  const results = await listReviewedMeatResults();
  const query = new URL(urls[0]).searchParams;
  assert.equal(query.get("status"), "reviewed");
  assert.equal(query.get("lifecycle"), "active");
  assert.deepEqual(results.map((item) => item.id), ["active"], "a mismatched backend row is dropped defensively");
});

test("a row without a lifecycle status is rejected as invalid", async () => {
  const { lifecycle_status: _omitted, ...withoutLifecycle } = row("r1", "reviewed");
  servePages([{ count: 1, results: [withoutLifecycle] }]);
  await assert.rejects(listReviewedMeatResults(), /invalid MEAT assessment/);
});

test("an incomplete or changing collection is an error, never a partial dataset", async () => {
  servePages([{ count: 3, results: [row("r1", "reviewed")] }]);
  await assert.rejects(listReviewedMeatResults(), /incomplete/i);
  servePages([{ count: 2, results: [row("r1", "reviewed")] }, { count: 3, results: [row("r2", "reviewed")] }]);
  await assert.rejects(listReviewedMeatResults(), /changed while/i);
});

test("an invalid backend result is rejected rather than shown", async () => {
  servePages([{ count: 1, results: [row("r1", "reviewed", { management_level_achieved: "Excellent", overall_rating: "Good", total_cumulative_score: 30 })] }]);
  await assert.rejects(listReviewedMeatResults(), /invalid MEAT result/);
});

test("a later page that fails rejects the whole load (no partial dataset)", async () => {
  let calls = 0;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    calls += 1;
    const page = Number(new URL(String(input)).searchParams.get("page") ?? "1");
    if (page === 2) return new Response(JSON.stringify({ detail: "Service unavailable" }), { status: 503, headers: { "Content-Type": "application/json" } });
    return new Response(JSON.stringify({ count: 2, next: "next-2", previous: null, results: [row("r1", "reviewed")] }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  await assert.rejects(listReviewedMeatResults());
  assert.equal(calls, 2, "page 1 succeeded, page 2 failed");
});

test("a missing result field or an invalid total is rejected; a valid zero total is a real, calculable result", async () => {
  const { result: _omitted, ...withoutResult } = row("r1", "reviewed");
  servePages([{ count: 1, results: [withoutResult] }]);
  await assert.rejects(listReviewedMeatResults(), /invalid MEAT assessment/);
  for (const total of [null, 1.5, -1, "30"]) {
    servePages([{ count: 1, results: [row("r1", "reviewed", { management_level_achieved: "Established", overall_rating: "Good", total_cumulative_score: total })] }]);
    await assert.rejects(listReviewedMeatResults(), /invalid MEAT result/, `total ${String(total)}`);
  }
  servePages([{ count: 1, results: [row("r0", "reviewed", { management_level_achieved: "Under Establishment", overall_rating: "Fair", total_cumulative_score: 0 })] }]);
  const [zero] = await listReviewedMeatResults();
  assert.deepEqual(zero.result, { managementLevelAchieved: "Under Establishment", overallRating: "Fair", totalCumulativeScore: 0 });
  const presented = presentMeatResult(zero);
  assert.equal(presented.kind, "calculable");
  assert.match(presented.text, /^Under Establishment · Fair · total score 0 · /);
});

test("a missing result never reads as a score or a level", () => {
  for (const establishmentRecorded of [true, false, undefined]) {
    const text = presentMeatResult(reviewed("n", "m1", "2026-01-12", { result: null }), { establishmentRecorded }).text;
    assert.doesNotMatch(text, /total score|Under Establishment|Established|Level/);
  }
  assert.equal(meatDistribution([reviewed("n", "m1", "2026-01-12", { result: null })]).levels["Under Establishment"], 0, "not counted as the lowest level");
});

test("the public latest-reviewed projection maps onto the same presentation; a null result stays not calculable", () => {
  const calculable = reviewedResultFromPublic({ mpa_id: "m1", assessment_date: "2026-02-01", result: { management_level_achieved: "Sustained", overall_rating: "Very Good", total_cumulative_score: 52, management_focus_scores: {} } }, "Reef");
  assert.deepEqual(calculable.result, { managementLevelAchieved: "Sustained", overallRating: "Very Good", totalCumulativeScore: 52 });
  assert.equal(presentMeatResult(calculable).text, "Sustained · Very Good · total score 52 · reviewed assessment of 2026-02-01");
  const missing = reviewedResultFromPublic({ mpa_id: "m1", assessment_date: "2026-01-12", result: null });
  assert.equal(missing.result, null);
  assert.equal(presentMeatResult(missing, { establishmentRecorded: false }).text, "Reviewed 2026-01-12 — not calculable: establishment date not recorded");
});

test("a withheld public assessment date (showAssessmentDates off) is omitted, never shown as null or an invalid date", () => {
  const calculable = reviewedResultFromPublic({ mpa_id: "m1", assessment_date: null, result: { management_level_achieved: "Sustained", overall_rating: "Very Good", total_cumulative_score: 52, management_focus_scores: {} } });
  assert.equal(presentMeatResult(calculable).text, "Sustained · Very Good · total score 52");
  const missing = reviewedResultFromPublic({ mpa_id: "m1", assessment_date: null, result: null });
  assert.equal(presentMeatResult(missing, { establishmentRecorded: false }).text, "Reviewed — not calculable: establishment date not recorded");
  for (const text of [presentMeatResult(calculable).text, presentMeatResult(missing).text]) assert.doesNotMatch(text, /null|undefined|Invalid/);
});
